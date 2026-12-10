const { literal } = require('sequelize')

const Database = require('../Database')
const SocketAuthority = require('../SocketAuthority')
const libraryItemsBookFilters = require('./queries/libraryItemsBookFilters')

const SERIES_ORDER_UPDATED_EVENT = 'series_order_updated'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const seriesOrderLocks = new Map()

class SeriesOrderValidationError extends Error {
  constructor(message) {
    super(message)
    this.name = 'SeriesOrderValidationError'
    this.statusCode = 400
  }
}

class SeriesOrderConflictError extends Error {
  constructor(currentOrder) {
    super('Series order was changed by another request')
    this.name = 'SeriesOrderConflictError'
    this.statusCode = 409
    this.currentOrder = currentOrder
  }
}

/**
 * Serialize writes to one series. SQLite transactions already take a write lock, but this
 * queue also keeps in-process drag requests ordered before they enter the database transaction.
 *
 * @param {string} seriesId
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 * @template T
 */
function withSeriesOrderLock(seriesId, task) {
  const previousTail = seriesOrderLocks.get(seriesId) || Promise.resolve()
  const result = previousTail.then(task, task)
  const tail = result.catch(() => {})
  seriesOrderLocks.set(seriesId, tail)
  const releaseLock = () => {
    if (seriesOrderLocks.get(seriesId) === tail) seriesOrderLocks.delete(seriesId)
  }
  result.then(releaseLock, releaseLock)
  return result
}

function normalizeVersion(value) {
  if (value === undefined || value === null || value === '') return undefined
  const version = Number(value)
  if (!Number.isInteger(version) || version < 0) {
    throw new SeriesOrderValidationError('Invalid expected order version')
  }
  return version
}

function extractRawIds(body) {
  const candidates = [body.libraryItemIds, body.bookIds, body.order, body.books]
  const array = candidates.find((value) => Array.isArray(value))
  if (!array) {
    throw new SeriesOrderValidationError('Request must include libraryItemIds or bookIds')
  }

  return array.map((entry) => {
    if (typeof entry === 'string') return entry
    if (entry && typeof entry === 'object') {
      return entry.libraryItemId || entry.bookId || entry.id
    }
    return null
  })
}

function normalizeMove(move) {
  if (!move || typeof move !== 'object') return null

  const movedId = move.movedLibraryItemId || move.movedBookId || move.movedId
  const beforeId = move.beforeLibraryItemId || move.beforeBookId || move.beforeId || null
  const oldIndex = Number(move.oldIndex)
  const newIndex = Number(move.newIndex)

  return {
    movedId: typeof movedId === 'string' ? movedId : null,
    beforeId: typeof beforeId === 'string' ? beforeId : null,
    oldIndex: Number.isInteger(oldIndex) && oldIndex >= 0 ? oldIndex : null,
    newIndex: Number.isInteger(newIndex) && newIndex >= 0 ? newIndex : null
  }
}

/**
 * Resolve client IDs to BookSeries.bookId values. Clients normally send LibraryItem IDs,
 * while the ordering relation stores Book IDs.
 *
 * @param {string[]} rawIds
 * @param {import('../models/BookSeries')[]} links
 * @param {import('sequelize').Transaction} [transaction]
 * @returns {Promise<Map<string, string>>} raw ID -> bookId
 */
async function resolveIdMap(rawIds, links, transaction) {
  const currentBookIds = links.map((link) => link.bookId)
  const idMap = new Map()

  for (const link of links) {
    idMap.set(link.bookId, link.bookId)
  }

  const libraryItems = await Database.libraryItemModel.findAll({
    attributes: ['id', 'mediaId', 'mediaType'],
    where: {
      mediaType: 'book',
      mediaId: currentBookIds
    },
    transaction
  })

  for (const libraryItem of libraryItems) {
    idMap.set(libraryItem.id, libraryItem.mediaId)
  }

  return idMap
}

function resolveRawId(rawId, idMap) {
  if (typeof rawId !== 'string' || !UUID_RE.test(rawId)) return null
  return idMap.get(rawId) || null
}

function getOrderedLinks(seriesId, transaction) {
  return Database.bookSeriesModel.findAll({
    where: { seriesId },
    transaction,
    order: [
      [literal('CASE WHEN `manualOrder` IS NULL THEN 1 ELSE 0 END'), 'ASC'],
      [literal('`manualOrder` ASC')],
      [literal('CAST(`sequence` AS FLOAT) ASC NULLS LAST')],
      [literal('`id` ASC')]
    ]
  })
}

async function buildOrderState(series, user = null, includeBooks = true) {
  const libraryItems = await libraryItemsBookFilters.getLibraryItemsForSeries(series, user)
  const state = {
    seriesId: series.id,
    libraryId: series.libraryId,
    orderVersion: series.manualOrderVersion || 0,
    manualOrder: (series.manualOrderVersion || 0) > 0,
    libraryItemIds: libraryItems.map((item) => item.id),
    bookIds: libraryItems.map((item) => item.mediaId)
  }

  if (includeBooks) {
    state.books = libraryItems.map((item) => {
      const bookJson = item.toOldJSONMinified()
      // The series-filter query attaches the selected series link for cover badges/order UI.
      bookJson.orderSequence = item.series?.sequence ?? null
      bookJson.orderManualOrder = item.series?.manualOrder ?? null
      return bookJson
    })
  }

  return state
}

/**
 * Apply one drag operation to the latest persisted order. This lets two overlapping drags
 * compose instead of letting a stale full-order payload replace the other drag.
 *
 * @param {string[]} currentBookIds
 * @param {object} move
 * @param {Map<string, string>} idMap
 * @returns {string[]}
 */
function applyMoveToCurrentOrder(currentBookIds, move, idMap) {
  const movedBookId = resolveRawId(move.movedId, idMap)
  if (!movedBookId || !currentBookIds.includes(movedBookId)) {
    throw new SeriesOrderValidationError('Invalid moved book in series order')
  }

  const nextOrder = currentBookIds.filter((bookId) => bookId !== movedBookId)
  const beforeBookId = resolveRawId(move.beforeId, idMap)

  let insertIndex = nextOrder.length
  if (beforeBookId && nextOrder.includes(beforeBookId)) {
    insertIndex = nextOrder.indexOf(beforeBookId)
  } else if (move.newIndex !== null) {
    insertIndex = Math.max(0, Math.min(move.newIndex, nextOrder.length))
  }

  nextOrder.splice(insertIndex, 0, movedBookId)
  return nextOrder
}

async function bulkUpdateManualOrder(orderedLinks, transaction) {
  if (!orderedLinks.length) return

  for (const link of orderedLinks) {
    if (!UUID_RE.test(link.id)) throw new SeriesOrderValidationError('Invalid series order link id')
  }

  const caseClauses = orderedLinks
    .map((link, index) => `WHEN '${link.id}' THEN ${index + 1}`)
    .join(' ')
  const linkIds = orderedLinks.map((link) => `'${link.id}'`).join(', ')

  await Database.sequelize.query(
    `UPDATE "bookSeries" SET "manualOrder" = CASE "id" ${caseClauses} END WHERE "id" IN (${linkIds})`,
    { transaction }
  )

  // Keep Sequelize instances in the request transaction consistent for callers/tests.
  orderedLinks.forEach((link, index) => {
    link.manualOrder = index + 1
  })
}

function emitOrderUpdated(state) {
  SocketAuthority.emitter(
    SERIES_ORDER_UPDATED_EVENT,
    {
      seriesId: state.seriesId,
      libraryId: state.libraryId,
      orderVersion: state.orderVersion,
      libraryItemIds: state.libraryItemIds
    },
    (user) => user.checkCanAccessLibrary?.(state.libraryId)
  )
}

/**
 * Get the persisted manual/default order for a series.
 *
 * @param {import('../models/Series')} series
 * @param {import('../models/User')|null} [user]
 * @returns {Promise<object>}
 */
async function getSeriesOrder(series, user = null) {
  const freshSeries = await Database.seriesModel.findByPk(series.id)
  if (!freshSeries) throw new SeriesOrderValidationError('Series not found')
  return buildOrderState(freshSeries, user, true)
}

/**
 * Replace the manual order for a series in one transaction.
 *
 * Request body supports either:
 * - `{ libraryItemIds: string[], expectedVersion?: number }`
 * - `{ bookIds: string[], expectedVersion?: number }`
 * - A stale request may additionally include `move` so its drag can be rebased onto the latest order.
 *
 * @param {{ series: import('../models/Series'), body: object, user?: import('../models/User') }} options
 * @returns {Promise<object>}
 */
async function reorderSeriesBooks({ series, body, user = null }) {
  if (!body || typeof body !== 'object') {
    throw new SeriesOrderValidationError('Invalid request body')
  }

  const expectedVersion = normalizeVersion(body.expectedVersion)
  const rawIds = extractRawIds(body)
  const move = normalizeMove(body.move)

  return withSeriesOrderLock(series.id, async () => {
    const result = await Database.sequelize.transaction(async (transaction) => {
      const currentSeries = await Database.seriesModel.findByPk(series.id, { transaction })
      if (!currentSeries) throw new SeriesOrderValidationError('Series not found')

      const currentLinks = await getOrderedLinks(series.id, transaction)
      if (!currentLinks.length) throw new SeriesOrderValidationError('Series has no books')

      const idMap = await resolveIdMap(rawIds, currentLinks, transaction)
      const currentBookIds = currentLinks.map((link) => link.bookId)
      const currentVersion = currentSeries.manualOrderVersion || 0
      const versionMatches = expectedVersion === undefined || expectedVersion === currentVersion

      let nextBookIds
      if (versionMatches) {
        const requestedBookIds = rawIds.map((rawId) => resolveRawId(rawId, idMap))
        if (requestedBookIds.some((bookId) => !bookId)) {
          throw new SeriesOrderValidationError('Order contains a book not in this series')
        }
        if (new Set(requestedBookIds).size !== requestedBookIds.length) {
          throw new SeriesOrderValidationError('Order contains duplicate books')
        }
        if (requestedBookIds.length !== currentBookIds.length || !requestedBookIds.every((bookId) => currentBookIds.includes(bookId))) {
          throw new SeriesOrderValidationError('Order must include every book in the series')
        }
        nextBookIds = requestedBookIds
      } else if (move) {
        nextBookIds = applyMoveToCurrentOrder(currentBookIds, move, idMap)
      } else {
        const currentState = await buildOrderState(currentSeries, user, true)
        throw new SeriesOrderConflictError(currentState)
      }

      const orderedLinks = nextBookIds.map((bookId) => currentLinks.find((link) => link.bookId === bookId))
      if (orderedLinks.some((link) => !link)) {
        throw new SeriesOrderValidationError('Order contains a book not in this series')
      }

      await bulkUpdateManualOrder(orderedLinks, transaction)

      const nextVersion = currentVersion + 1
      currentSeries.manualOrderVersion = nextVersion
      await currentSeries.save({ transaction })

      return { nextVersion }
    })

    const updatedSeries = await Database.seriesModel.findByPk(series.id)
    const state = await buildOrderState(updatedSeries, user, false)
    state.orderVersion = result.nextVersion
    emitOrderUpdated(state)
    return state
  })
}

module.exports = {
  SERIES_ORDER_UPDATED_EVENT,
  SeriesOrderValidationError,
  SeriesOrderConflictError,
  getSeriesOrder,
  reorderSeriesBooks
}
