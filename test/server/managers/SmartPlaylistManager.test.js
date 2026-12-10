const { expect } = require('chai')
const { Sequelize } = require('sequelize')
const sinon = require('sinon')

const Database = require('../../../server/Database')
const Logger = require('../../../server/Logger')
const SmartPlaylistManager = require('../../../server/managers/SmartPlaylistManager')
const PlaylistController = require('../../../server/controllers/PlaylistController')
const ruleEngine = require('../../../server/utils/smartPlaylists/ruleEngine')

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date('2026-12-10T12:00:00+08:00').getTime()

describe('SmartPlaylist rule engine', () => {
  it('normalizes the requested recent mystery unfinished-books rule', () => {
    const config = ruleEngine.normalizeSmartConfig({
      match: 'all',
      conditions: [
        { field: 'genre', values: ['悬疑'] },
        { field: 'addedAt', operator: 'withinLastDays', value: 30 },
        { field: 'progress', operator: 'unfinished' }
      ],
      sort: 'addedAt:desc'
    })

    expect(config.version).to.equal(1)
    expect(config.conditions).to.have.lengthOf(3)
    expect(config.conditions[0]).to.deep.equal({
      id: 'condition_1',
      field: 'genre',
      operator: 'containsAny',
      values: ['悬疑']
    })
    expect(config.conditions[2]).to.deep.equal({
      id: 'condition_3',
      field: 'progress',
      operator: 'status',
      value: 'unfinished'
    })
    expect(config.sort).to.deep.equal({ field: 'addedAt', direction: 'desc' })
  })

  it('evaluates authors, series, tags, dates, duration and progress together', () => {
    const candidates = [
      {
        bookId: 'book-match',
        title: 'Mystery One',
        duration: 3600,
        addedAt: NOW - 5 * DAY_MS,
        tags: ['hidden-gem'],
        genres: ['Mystery'],
        authors: [{ id: 'author-1', name: 'Agatha Christie' }],
        series: [{ id: 'series-1', name: 'Poirot', sequence: '1' }]
      },
      {
        bookId: 'book-wrong-genre',
        title: 'SciFi Two',
        duration: 7200,
        addedAt: NOW - 5 * DAY_MS,
        tags: [],
        genres: ['Science Fiction'],
        authors: [{ id: 'author-2', name: 'Isaac Asimov' }],
        series: []
      },
      {
        bookId: 'book-finished',
        title: 'Mystery Three',
        duration: 1800,
        addedAt: NOW - 2 * DAY_MS,
        tags: ['favorite'],
        genres: ['mystery'],
        authors: [{ id: 'author-1', name: 'Agatha Christie' }],
        series: [{ id: 'series-1', name: 'Poirot', sequence: '2' }]
      }
    ]
    const progressMap = new Map([
      ['book-match', { currentTime: 100, duration: 3600, isFinished: false, updatedAt: NOW - 60000 }],
      ['book-wrong-genre', { currentTime: 0, duration: 7200, isFinished: false }],
      ['book-finished', { currentTime: 1800, duration: 1800, isFinished: true, updatedAt: NOW - 1000 }]
    ])
    const config = {
      match: 'all',
      conditions: [
        { field: 'genre', values: ['mystery'] },
        { field: 'author', values: ['Agatha Christie'] },
        { field: 'series', values: ['Poirot'] },
        { field: 'tag', values: ['hidden-gem'] },
        { field: 'addedAt', operator: 'withinLastDays', value: 30 },
        { field: 'duration', operator: 'between', min: 1800, max: 5400 },
        { field: 'progress', operator: 'status', value: 'unfinished' }
      ],
      sort: { field: 'duration', direction: 'asc' }
    }

    const result = ruleEngine.evaluateSmartConfig(config, candidates, progressMap, NOW)
    expect(result.map((book) => book.bookId)).to.deep.equal(['book-match'])
  })

  it('rejects empty and unsupported rules', () => {
    expect(() => ruleEngine.normalizeSmartConfig({ conditions: [] })).to.throw(/at least one condition/)
    expect(() => ruleEngine.normalizeSmartConfig({ conditions: [{ field: 'unknown' }] })).to.throw(/Unsupported/)
    expect(() =>
      ruleEngine.normalizeSmartConfig({ conditions: [{ field: 'duration', operator: 'between', min: 10, max: 1 }] })
    ).to.throw(/min cannot be greater/)
  })
})

describe('SmartPlaylistManager database reconciliation', () => {
  /** @type {import('../../../server/models/Library')} */
  let library
  /** @type {import('../../../server/models/User')} */
  let user
  let progressHookStub

  beforeEach(async () => {
    global.ServerSettings = {}
    Database.sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    Database.sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
    await Database.buildModels()

    sinon.stub(Logger, 'info').callsFake(() => {})
    sinon.stub(Logger, 'debug').callsFake(() => {})
    sinon.stub(Logger, 'warn').callsFake(() => {})
    sinon.stub(Logger, 'error').callsFake(() => {})
    progressHookStub = sinon.stub(SmartPlaylistManager, 'scheduleProgressUpdate').callsFake(() => {})

    library = await Database.libraryModel.create({ name: 'Test Books', mediaType: 'book' })
    await Database.libraryFolderModel.create({ path: '/test-books', libraryId: library.id })
    user = await Database.userModel.create({
      username: 'alice',
      pash: 'test-pash',
      type: 'user',
      isActive: true,
      permissions: { accessAllLibraries: true, librariesAccessible: [library.id] }
    })
  })

  afterEach(async () => {
    progressHookStub.restore()
    sinon.restore()
    await Database.sequelize.sync({ force: true })
  })

  async function createBook(overrides = {}) {
    const {
      title = 'Test Book',
      addedAt = NOW - 10 * DAY_MS,
      duration = 3600,
      tags = [],
      genres = [],
      authors = [],
      series = [],
      progress = null
    } = overrides

    const book = await Database.bookModel.create({
      title,
      duration,
      tags,
      genres,
      narrators: [],
      audioFiles: [],
      chapters: []
    })
    const libraryItem = await Database.libraryItemModel.create({
      path: `/${book.id}`,
      isFile: true,
      libraryFiles: [],
      mediaId: book.id,
      mediaType: 'book',
      libraryId: library.id
    })
    await Database.libraryItemModel.update({ createdAt: new Date(addedAt) }, { where: { id: libraryItem.id } })

    for (const authorName of authors) {
      const [author] = await Database.authorModel.findOrCreate({
        where: { name: authorName, libraryId: library.id },
        defaults: { name: authorName, libraryId: library.id }
      })
      await Database.bookAuthorModel.create({ bookId: book.id, authorId: author.id })
    }
    for (const [seriesName, sequence] of series) {
      const [seriesRecord] = await Database.seriesModel.findOrCreate({
        where: { name: seriesName, libraryId: library.id },
        defaults: { name: seriesName, libraryId: library.id }
      })
      await Database.bookSeriesModel.create({ bookId: book.id, seriesId: seriesRecord.id, sequence: String(sequence) })
    }
    if (progress) {
      await Database.mediaProgressModel.create({
        userId: user.id,
        mediaItemId: book.id,
        mediaItemType: 'book',
        duration: progress.duration ?? duration,
        currentTime: progress.currentTime ?? 0,
        isFinished: !!progress.isFinished,
        ebookProgress: progress.ebookProgress || 0,
        updatedAt: new Date(progress.updatedAt || NOW)
      })
    }

    return { book, libraryItem }
  }

  async function createSmartPlaylist(config, name = 'Smart list') {
    return Database.playlistModel.create({
      name,
      libraryId: library.id,
      userId: user.id,
      smartConfig: config,
      smartStatus: 'pending'
    })
  }

  async function getPlaylistBookIds(playlistId) {
    const items = await Database.playlistMediaItemModel.findAll({
      where: { playlistId },
      order: [['order', 'ASC']],
      attributes: ['mediaItemId', 'order']
    })
    return items.map((item) => item.mediaItemId)
  }

  it('automatically adds and removes books as rule results change', async () => {
    const recentUnfinishedMystery = await createBook({
      title: 'Recent Unfinished Mystery',
      addedAt: NOW - 10 * DAY_MS,
      genres: ['Mystery'],
      authors: ['Mystery Author'],
      series: [['Mystery Series', 1]],
      tags: ['series-read'],
      progress: { currentTime: 120, duration: 3600 }
    })
    await createBook({
      title: 'Old Finished Mystery',
      addedAt: NOW - 40 * DAY_MS,
      genres: ['Mystery'],
      progress: { currentTime: 3600, duration: 3600, isFinished: true }
    })
    await createBook({
      title: 'Recent Unfinished SciFi',
      addedAt: NOW - 5 * DAY_MS,
      genres: ['Science Fiction'],
      progress: { currentTime: 30, duration: 7200 }
    })
    const recentFinishedMystery = await createBook({
      title: 'Recent Finished Mystery',
      addedAt: NOW - 2 * DAY_MS,
      genres: ['mystery'],
      progress: { currentTime: 1800, duration: 1800, isFinished: true }
    })

    const playlist = await createSmartPlaylist({
      match: 'all',
      conditions: [
        { field: 'genre', values: ['Mystery'] },
        { field: 'addedAt', operator: 'withinLastDays', value: 30 },
        { field: 'progress', operator: 'status', value: 'unfinished' }
      ],
      sort: { field: 'addedAt', direction: 'desc' }
    }, 'Last 30 days unfinished mysteries')

    const firstResult = await SmartPlaylistManager.recomputePlaylist(playlist.id)
    expect(firstResult.changed).to.equal(true)
    expect(firstResult.desiredCount).to.equal(1)
    expect(await getPlaylistBookIds(playlist.id)).to.deep.equal([recentUnfinishedMystery.book.id])

    // Listening to the matching book to completion removes it from an unfinished list.
    await Database.mediaProgressModel.update(
      { isFinished: true, currentTime: 3600 },
      { where: { mediaItemId: recentUnfinishedMystery.book.id, userId: user.id } }
    )
    const libraryResult = await SmartPlaylistManager.recomputeLibrary(library.id)
    expect(libraryResult.changedPlaylistCount).to.equal(1)
    expect(await getPlaylistBookIds(playlist.id)).to.deep.equal([])
    const persistedPlaylist = await Database.playlistModel.findByPk(playlist.id)
    expect(persistedPlaylist).to.not.equal(null)
    expect(persistedPlaylist.smartStatus).to.equal('ready')

    // Removing the progress condition lets both recent mysteries enter, newest first.
    playlist.smartConfig = ruleEngine.normalizeSmartConfig({
      conditions: [
        { field: 'genre', values: ['Mystery'] },
        { field: 'addedAt', operator: 'withinLastDays', value: 30 }
      ],
      sort: { field: 'addedAt', direction: 'desc' }
    })
    await playlist.save()
    const updatedResult = await SmartPlaylistManager.recomputePlaylist(playlist.id)
    expect(updatedResult.added).to.equal(2)
    expect(await getPlaylistBookIds(playlist.id)).to.deep.equal([
      recentFinishedMystery.book.id,
      recentUnfinishedMystery.book.id
    ])

    // A newly scanned matching book enters without manual playlist edits.
    const newBook = await createBook({
      title: 'Brand New Mystery',
      addedAt: NOW - 1 * 60 * 60 * 1000,
      genres: ['Mystery']
    })
    await SmartPlaylistManager.recomputeLibrary(library.id)
    expect(await getPlaylistBookIds(playlist.id)).to.deep.equal([
      newBook.book.id,
      recentFinishedMystery.book.id,
      recentUnfinishedMystery.book.id
    ])
  })

  it('supports author, series, tag and duration rules with deterministic ordering', async () => {
    const bookA = await createBook({
      title: 'A Long Series Book',
      duration: 5400,
      tags: ['keep'],
      authors: ['Jane Author'],
      series: [['Series Name', 2]]
    })
    const bookB = await createBook({
      title: 'B Short Series Book',
      duration: 900,
      tags: ['keep'],
      authors: ['Jane Author'],
      series: [['Series Name', 1]]
    })
    await createBook({
      title: 'C Other Author',
      duration: 1200,
      tags: ['discard'],
      authors: ['Other Author'],
      series: [['Other Series', 1]]
    })

    const playlist = await createSmartPlaylist({
      conditions: [
        { field: 'author', values: ['Jane Author'] },
        { field: 'series', values: ['Series Name'] },
        { field: 'tag', values: ['keep'] },
        { field: 'duration', operator: 'between', min: 600, max: 7200 }
      ],
      sort: { field: 'duration', direction: 'asc' }
    })

    await SmartPlaylistManager.recomputePlaylist(playlist.id)
    expect(await getPlaylistBookIds(playlist.id)).to.deep.equal([bookB.book.id, bookA.book.id])

    playlist.smartConfig = ruleEngine.normalizeSmartConfig({
      conditions: [{ field: 'series', values: ['Series Name'] }],
      sort: { field: 'series', direction: 'asc' }
    })
    await playlist.save()
    await SmartPlaylistManager.recomputePlaylist(playlist.id)
    expect(await getPlaylistBookIds(playlist.id)).to.deep.equal([bookB.book.id, bookA.book.id])
  })

  it('rejects manual item mutation for smart playlists', async () => {
    const playlist = await createSmartPlaylist({ conditions: [{ field: 'tag', values: ['x'] }] })
    const result = await SmartPlaylistManager.recomputePlaylist(playlist.id)
    expect(result.desiredCount).to.equal(0)
    expect(playlist.smartConfig).to.be.an('object')

    const res = {
      statusCode: null,
      body: null,
      status(code) {
        this.statusCode = code
        return this
      },
      send(body) {
        this.body = body
        return this
      },
      json(body) {
        this.body = body
        return this
      }
    }
    await PlaylistController.addBatch(
      {
        body: { items: [{ libraryItemId: 'library-item-id' }] },
        playlist: { id: playlist.id, smartConfig: playlist.smartConfig }
      },
      res
    )
    expect(res.statusCode).to.equal(400)
    expect(res.body).to.equal('Smart playlists are maintained automatically')
  })

  it('creates a smart playlist through the controller and returns generated items', async () => {
    const book = await createBook({
      title: 'API Mystery',
      addedAt: NOW - 2 * DAY_MS,
      genres: ['Mystery'],
      progress: { currentTime: 10, duration: 100 }
    })
    const config = {
      conditions: [
        { field: 'genre', values: ['Mystery'] },
        { field: 'progress', operator: 'unfinished' }
      ],
      sort: { field: 'addedAt', direction: 'desc' }
    }
    const res = {
      statusCode: null,
      body: null,
      status(code) {
        this.statusCode = code
        return this
      },
      send(body) {
        this.body = body
        return this
      },
      json(body) {
        this.body = body
        return this
      }
    }

    await PlaylistController.create(
      {
        body: { name: 'API Smart Playlist', libraryId: library.id, smartConfig: config },
        user: { id: user.id, checkCanAccessLibrary: (libraryId) => libraryId === library.id }
      },
      res
    )

    expect(res.statusCode).to.equal(null)
    expect(res.body.id).to.be.a('string')
    expect(res.body.smartConfig.conditions).to.have.lengthOf(2)
    expect(res.body.items).to.have.lengthOf(1)
    expect(res.body.items[0].libraryItemId).to.equal(book.libraryItem.id)

    const links = await Database.playlistMediaItemModel.findAll({ where: { playlistId: res.body.id } })
    expect(links).to.have.lengthOf(1)
    expect(links[0].mediaItemId).to.equal(book.book.id)
    expect(links[0].mediaItemType).to.equal('book')
  })
})
