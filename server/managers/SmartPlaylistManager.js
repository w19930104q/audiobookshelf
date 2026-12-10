const { Op, QueryTypes } = require('sequelize')

const Database = require('../Database')
const Logger = require('../Logger')
const SocketAuthority = require('../SocketAuthority')
const ruleEngine = require('../utils/smartPlaylists/ruleEngine')

/**
 * Recomputes user-owned smart playlists from compact library projections.
 *
 * The manager only reconciles playlist membership rows. It never touches playback
 * sessions, player queues, or active streams, so recomputation cannot interrupt
 * a book that is currently playing.
 */
class SmartPlaylistManager {
  constructor() {
    /** @type {Map<string, Promise<unknown>>} */
    this.libraryQueues = new Map()
    /** @type {Map<string, NodeJS.Timeout>} */
    this.libraryTimers = new Map()
    /** @type {NodeJS.Timeout|null} */
    this.allTimer = null
    this.lastRecompute = null
    this.lastDurationMs = 0
    this.lastBookCount = 0
    this.lastPlaylistCount = 0
  }

  normalizeConfig(config) {
    return ruleEngine.normalizeSmartConfig(config)
  }

  /**
   * Serialize recomputation for one library. Callers may await the returned
   * promise; queued tasks run in call order without overlapping transactions.
   *
   * @template T
   * @param {string} libraryId
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  enqueueLibraryTask(libraryId, task) {
    const previousQueue = this.libraryQueues.get(libraryId) || Promise.resolve()
    const result = previousQueue.then(task)

    // The queue itself must survive a failed task so later refreshes can run.
    const queueTail = result.catch(() => {})
    this.libraryQueues.set(libraryId, queueTail)
    queueTail.finally(() => {
      if (this.libraryQueues.get(libraryId) === queueTail) this.libraryQueues.delete(libraryId)
    })

    return result
  }

  /**
   * Debounce library changes caused by progress saves or metadata edits.
   * Full scans call {@link recomputeLibrary} directly after all writes finish.
   *
   * @param {string} libraryId
   * @param {{delay?: number, emit?: boolean}} [options]
   */
  scheduleLibraryRecompute(libraryId, options = {}) {
    if (!libraryId) return
    const delay = Number.isFinite(options.delay) ? options.delay : 750
    const existingTimer = this.libraryTimers.get(libraryId)
    if (existingTimer) clearTimeout(existingTimer)

    const timer = setTimeout(() => {
      this.libraryTimers.delete(libraryId)
      this.recomputeLibrary(libraryId, { emit: options.emit !== false }).catch((error) => {
        Logger.error(`[SmartPlaylist] Scheduled recompute failed for library ${libraryId}`, error)
      })
    }, delay)
    timer.unref?.()
    this.libraryTimers.set(libraryId, timer)
  }

  scheduleAllRecompute(delay = 500) {
    if (this.allTimer) clearTimeout(this.allTimer)
    this.allTimer = setTimeout(() => {
      this.allTimer = null
      this.recomputeAll({ emit: true }).catch((error) => {
        Logger.error('[SmartPlaylist] Scheduled full recompute failed', error)
      })
    }, delay)
    this.allTimer.unref?.()
  }

  /**
   * Progress saves happen frequently during playback. Resolve the library from
   * the book's media id and coalesce the follow-up recomputation.
   *
   * @param {import('../models/MediaProgress')} mediaProgress
   */
  scheduleProgressUpdate(mediaProgress) {
    if (!mediaProgress || mediaProgress.mediaItemType !== 'book' || !mediaProgress.mediaItemId) return

    Database.libraryItemModel
      .findOne({
        attributes: ['libraryId'],
        where: {
          mediaId: mediaProgress.mediaItemId,
          mediaType: 'book'
        }
      })
      .then((libraryItem) => {
        if (libraryItem?.libraryId) this.scheduleLibraryRecompute(libraryItem.libraryId, { delay: 1200 })
      })
      .catch((error) => Logger.debug('[SmartPlaylist] Failed to resolve library for progress update', error))
  }

  async recomputeAll(options = {}) {
    const playlists = await Database.playlistModel.findAll({
      attributes: ['id', 'libraryId'],
      where: {
        smartConfig: { [Op.ne]: null }
      }
    })
    const libraryIds = [...new Set(playlists.map((playlist) => playlist.libraryId).filter(Boolean))]
    const results = []
    for (const libraryId of libraryIds) {
      results.push(await this.recomputeLibrary(libraryId, options))
    }
    return { libraries: libraryIds.length, playlists: playlists.length, results }
  }

  recomputeLibrary(libraryId, options = {}) {
    return this.enqueueLibraryTask(libraryId, () => this._recomputeLibrary(libraryId, options))
  }

  recomputePlaylist(playlistId, options = {}) {
    return Database.playlistModel.findByPk(playlistId).then((playlist) => {
      if (!playlist) throw new Error(`Playlist ${playlistId} not found`)
      if (!playlist.smartConfig) return null
      return this.enqueueLibraryTask(playlist.libraryId, () => this._recomputePlaylists([playlist], options))
    })
  }

  async _recomputeLibrary(libraryId, options = {}) {
    const startedAt = process.hrtime.bigint()
    const playlists = await Database.playlistModel.findAll({
      where: {
        libraryId,
        smartConfig: { [Op.ne]: null }
      },
      order: [['createdAt', 'ASC']]
    })

    if (!playlists.length) {
      return { libraryId, playlistCount: 0, bookCount: 0, changedPlaylistCount: 0, durationMs: 0, results: [] }
    }

    const candidates = await this.loadLibraryCandidates(libraryId)
    const userIds = [...new Set(playlists.map((playlist) => playlist.userId).filter(Boolean))]
    const progressMaps = await this.loadProgressMaps(userIds)
    const results = []
    let changedPlaylistCount = 0

    for (const playlist of playlists) {
      try {
        const result = await this.reconcilePlaylist(playlist, candidates, progressMaps.get(playlist.userId) || new Map(), options)
        results.push(result)
        if (result.changed) changedPlaylistCount++
      } catch (error) {
        Logger.error(`[SmartPlaylist] Failed to recompute playlist ${playlist.id} ("${playlist.name}")`, error)
        await Database.playlistModel
          .update(
            {
              smartStatus: 'error',
              smartError: error?.message ? String(error.message).slice(0, 1000) : 'Unknown recompute error'
            },
            { where: { id: playlist.id } }
          )
          .catch((updateError) => Logger.error('[SmartPlaylist] Failed to persist playlist error state', updateError))
        results.push({ playlistId: playlist.id, error: error?.message || 'Unknown error' })
      }
    }

    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000
    this.lastRecompute = new Date()
    this.lastDurationMs = durationMs
    this.lastBookCount = candidates.length
    this.lastPlaylistCount = playlists.length

    Logger.info(
      `[SmartPlaylist] Recomputed ${playlists.length} smart playlist(s) from ${candidates.length} book(s) for library ${libraryId} in ${durationMs.toFixed(1)}ms (${changedPlaylistCount} changed)`
    )

    return {
      libraryId,
      playlistCount: playlists.length,
      bookCount: candidates.length,
      changedPlaylistCount,
      durationMs: Number(durationMs.toFixed(2)),
      results
    }
  }

  async _recomputePlaylists(playlists, options = {}) {
    const results = []
    const libraryIds = [...new Set(playlists.map((playlist) => playlist.libraryId))]

    for (const libraryId of libraryIds) {
      const libraryPlaylists = playlists.filter((playlist) => playlist.libraryId === libraryId)
      const candidates = await this.loadLibraryCandidates(libraryId)
      const userIds = [...new Set(libraryPlaylists.map((playlist) => playlist.userId).filter(Boolean))]
      const progressMaps = await this.loadProgressMaps(userIds)

      for (const playlist of libraryPlaylists) {
        results.push(await this.reconcilePlaylist(playlist, candidates, progressMaps.get(playlist.userId) || new Map(), options))
      }
    }

    return results.length === 1 ? results[0] : results
  }

  /**
   * Load a compact, plain-object projection. Avoiding full Sequelize
   * expanded instances keeps a 5,000-book library well below the memory target.
   *
   * @param {string} libraryId
   * @returns {Promise<Array<object>>}
   */
  async loadLibraryCandidates(libraryId) {
    const sequelize = Database.sequelize
    const bookRows = await sequelize.query(
      `
       SELECT
         li.id AS "libraryItemId",
         li."mediaId" AS "bookId",
         li."createdAt" AS "addedAt",
         b.title AS title,
         b.duration AS duration,
         b.tags AS "tagsJson",
         b.genres AS "genresJson"
       FROM "libraryItems" li
       INNER JOIN "books" b ON b.id = li."mediaId"
       WHERE li."libraryId" = :libraryId
         AND li."mediaType" = 'book'
      `,
      { replacements: { libraryId }, type: QueryTypes.SELECT }
    )

    const authorRows = await sequelize.query(
      `
       SELECT ba."bookId" AS "bookId", a.id AS "id", a.name AS "name"
       FROM "bookAuthors" ba
       INNER JOIN "authors" a ON a.id = ba."authorId"
       INNER JOIN "books" b ON b.id = ba."bookId"
       INNER JOIN "libraryItems" li ON li."mediaId" = b.id AND li."mediaType" = 'book'
       WHERE li."libraryId" = :libraryId
      `,
      { replacements: { libraryId }, type: QueryTypes.SELECT }
    )

    const seriesRows = await sequelize.query(
      `
       SELECT bs."bookId" AS "bookId", s.id AS "id", s.name AS "name", bs.sequence AS "sequence"
       FROM "bookSeries" bs
       INNER JOIN "series" s ON s.id = bs."seriesId"
       INNER JOIN "books" b ON b.id = bs."bookId"
       INNER JOIN "libraryItems" li ON li."mediaId" = b.id AND li."mediaType" = 'book'
       WHERE li."libraryId" = :libraryId
      `,
      { replacements: { libraryId }, type: QueryTypes.SELECT }
    )

    const authorsByBook = new Map()
    for (const row of authorRows) {
      if (!authorsByBook.has(row.bookId)) authorsByBook.set(row.bookId, [])
      const authors = authorsByBook.get(row.bookId)
      if (!authors.some((author) => author.id === row.id)) authors.push({ id: row.id, name: row.name || '' })
    }

    const seriesByBook = new Map()
    for (const row of seriesRows) {
      if (!seriesByBook.has(row.bookId)) seriesByBook.set(row.bookId, [])
      const series = seriesByBook.get(row.bookId)
      if (!series.some((item) => item.id === row.id)) {
        series.push({ id: row.id, name: row.name || '', sequence: row.sequence || null })
      }
    }

    return bookRows.map((row) => ({
      libraryItemId: row.libraryItemId,
      bookId: row.bookId,
      title: row.title || '',
      duration: Number(row.duration) || 0,
      addedAt: ruleEngine.toTimeMs(row.addedAt) || 0,
      tags: ruleEngine.parseJsonArray(row.tagsJson).map((tag) => String(tag)),
      genres: ruleEngine.parseJsonArray(row.genresJson).map((genre) => String(genre)),
      authors: authorsByBook.get(row.bookId) || [],
      series: seriesByBook.get(row.bookId) || []
    }))
  }

  async loadProgressMaps(userIds) {
    const progressMaps = new Map()
    const normalizedUserIds = [...new Set((userIds || []).filter(Boolean))]
    if (!normalizedUserIds.length) return progressMaps

    const replacements = {}
    const placeholders = normalizedUserIds.map((userId, index) => {
      const key = `userId${index}`
      replacements[key] = userId
      return `:${key}`
    })

    const rows = await Database.sequelize.query(
      `
       SELECT
         mp."userId" AS "userId",
         mp."mediaItemId" AS "bookId",
         mp.duration AS duration,
         mp."currentTime" AS "currentTime",
         mp."isFinished" AS "isFinished",
         mp."finishedAt" AS "finishedAt",
         mp."updatedAt" AS "updatedAt",
         mp."ebookProgress" AS "ebookProgress"
       FROM "mediaProgresses" mp
       WHERE mp."mediaItemType" = 'book'
         AND mp."userId" IN (${placeholders.join(', ')})
      `,
      { replacements, type: QueryTypes.SELECT }
    )

    for (const row of rows) {
      if (!progressMaps.has(row.userId)) progressMaps.set(row.userId, new Map())
      const userProgress = progressMaps.get(row.userId)
      const existing = userProgress.get(row.bookId)
      const progress = {
        duration: Number(row.duration) || 0,
        currentTime: Number(row.currentTime) || 0,
        isFinished: row.isFinished === true || Number(row.isFinished) === 1,
        finishedAt: row.finishedAt,
        updatedAt: row.updatedAt,
        ebookProgress: Number(row.ebookProgress) || 0
      }
      if (!existing || (ruleEngine.toTimeMs(progress.updatedAt) || 0) >= (ruleEngine.toTimeMs(existing.updatedAt) || 0)) {
        userProgress.set(row.bookId, progress)
      }
    }

    return progressMaps
  }

  /**
   * Reconcile one playlist's rows with the rule result. Membership and order are
   * diffed so unchanged rows are not rewritten.
   *
   * @param {import('../models/Playlist')} playlist
   * @param {Array<object>} candidates
   * @param {Map<string, object>} progressMap
   * @param {{emit?: boolean}} [options]
   */
  async reconcilePlaylist(playlist, candidates, progressMap, options = {}) {
    const config = ruleEngine.normalizeSmartConfig(playlist.smartConfig)
    const matching = ruleEngine.evaluateSmartConfig(config, candidates, progressMap)
    const desiredMediaItemIds = matching.map((candidate) => candidate.bookId)
    const desiredOrderById = new Map(desiredMediaItemIds.map((mediaItemId, index) => [mediaItemId, index + 1]))
    const desiredSet = new Set(desiredMediaItemIds)

    const existingItems = await Database.playlistMediaItemModel.findAll({
      attributes: ['id', 'mediaItemId', 'order'],
      where: { playlistId: playlist.id }
    })
    const existingByMediaItemId = new Map(existingItems.map((item) => [item.mediaItemId, item]))
    const removedItems = existingItems.filter((item) => !desiredSet.has(item.mediaItemId))
    const addedMediaItemIds = desiredMediaItemIds.filter((mediaItemId) => !existingByMediaItemId.has(mediaItemId))
    const orderUpdates = []

    for (const mediaItemId of desiredMediaItemIds) {
      const existingItem = existingByMediaItemId.get(mediaItemId)
      const expectedOrder = desiredOrderById.get(mediaItemId)
      if (existingItem && existingItem.order !== expectedOrder) {
        orderUpdates.push({ item: existingItem, order: expectedOrder })
      }
    }

    await Database.sequelize.transaction(async (transaction) => {
      if (removedItems.length) {
        await Database.playlistMediaItemModel.destroy({
          where: { id: removedItems.map((item) => item.id) },
          transaction
        })
      }

      if (addedMediaItemIds.length) {
        await Database.playlistMediaItemModel.bulkCreate(
          addedMediaItemIds.map((mediaItemId) => ({
            playlistId: playlist.id,
            mediaItemId,
            mediaItemType: 'book',
            order: desiredOrderById.get(mediaItemId)
          })),
          { transaction }
        )
      }

      for (const update of orderUpdates) {
        await update.item.update({ order: update.order }, { transaction })
      }
    })

    await playlist.update({
      smartRecomputedAt: new Date(),
      smartStatus: 'ready',
      smartError: null
    })

    const changed = removedItems.length > 0 || addedMediaItemIds.length > 0 || orderUpdates.length > 0
    if (changed && options.emit) {
      await this.emitPlaylistUpdated(playlist.id)
    }

    return {
      playlistId: playlist.id,
      desiredCount: desiredMediaItemIds.length,
      previousCount: existingItems.length,
      added: addedMediaItemIds.length,
      removed: removedItems.length,
      reordered: orderUpdates.length,
      changed
    }
  }

  async emitPlaylistUpdated(playlistId) {
    const playlist = await Database.playlistModel.findByPk(playlistId)
    if (!playlist) return
    playlist.playlistMediaItems = await playlist.getMediaItemsExpandedWithLibraryItem()
    const jsonExpanded = playlist.toOldJSONExpanded()
    SocketAuthority.clientEmitter(playlist.userId, 'playlist_updated', jsonExpanded)
  }
}

module.exports = new SmartPlaylistManager()
