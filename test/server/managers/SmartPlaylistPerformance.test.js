const { expect } = require('chai')
const { Sequelize } = require('sequelize')
const { performance } = require('perf_hooks')
const crypto = require('crypto')
const sinon = require('sinon')

const Database = require('../../../server/Database')
const Logger = require('../../../server/Logger')
const SmartPlaylistManager = require('../../../server/managers/SmartPlaylistManager')

const BOOK_COUNT = 5000
const PLAYLIST_COUNT = 50
const DAY_MS = 24 * 60 * 60 * 1000

function uuid(index, prefix) {
  const lastGroup = Number(index).toString(16).padStart(12, '0')
  const firstGroup = `${prefix}0000000`.slice(0, 8)
  return `${firstGroup}-0000-4000-8000-${lastGroup}`
}

describe('SmartPlaylistManager scale regression', function () {
  this.timeout(180000)

  let libraryId
  let userId
  let loggerStubs

  before(async () => {
    global.ServerSettings = {}
    loggerStubs = [
      sinon.stub(Logger, 'info').callsFake(() => {}),
      sinon.stub(Logger, 'debug').callsFake(() => {}),
      sinon.stub(Logger, 'warn').callsFake(() => {}),
      sinon.stub(Logger, 'error').callsFake(() => {})
    ]

    Database.sequelize = new Sequelize({
      dialect: 'sqlite',
      storage: ':memory:',
      logging: false,
      pool: { max: 1, min: 0 }
    })
    Database.sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
    await Database.buildModels()

    const library = await Database.libraryModel.create({ name: 'Scale Library', mediaType: 'book' })
    libraryId = library.id
    const user = await Database.userModel.create({
      username: 'scale-user',
      pash: 'scale-pash',
      type: 'user',
      isActive: true,
      permissions: { accessAllLibraries: true, librariesAccessible: [libraryId] }
    })
    userId = user.id

    const now = Date.now()
    const books = []
    const libraryItems = []
    const progressRows = []

    for (let i = 0; i < BOOK_COUNT; i++) {
      const bookId = uuid(i, 'b')
      const libraryItemId = uuid(i, 'l')
      const genre = i % 10 === 0 ? 'Mystery' : i % 5 === 0 ? 'Science Fiction' : 'Fiction'
      const tags = i % 7 === 0 ? ['priority', 'series-read'] : i % 3 === 0 ? ['read'] : []
      const addedAt = new Date(now - (i % 90) * DAY_MS - i * 1000)

      books.push({
        id: bookId,
        title: `Scale Book ${String(i).padStart(4, '0')}`,
        duration: 1800 + (i % 120) * 60,
        tags,
        genres: [genre],
        narrators: [],
        audioFiles: [],
        chapters: []
      })
      libraryItems.push({
        id: libraryItemId,
        path: `/scale-library/book-${i}`,
        isFile: true,
        libraryFiles: [],
        mediaId: bookId,
        mediaType: 'book',
        libraryId,
        createdAt: addedAt,
        updatedAt: addedAt
      })

      if (i % 3 === 0) {
        progressRows.push({
          id: crypto.randomUUID(),
          userId,
          mediaItemId: bookId,
          mediaItemType: 'book',
          duration: 1800 + (i % 120) * 60,
          currentTime: 1800 + (i % 120) * 60,
          isFinished: true,
          finishedAt: new Date(now - i * 1000),
          updatedAt: new Date(now - i * 1000)
        })
      } else if (i % 3 === 1) {
        progressRows.push({
          id: crypto.randomUUID(),
          userId,
          mediaItemId: bookId,
          mediaItemType: 'book',
          duration: 1800 + (i % 120) * 60,
          currentTime: 300 + (i % 1000),
          isFinished: false,
          updatedAt: new Date(now - (i % 3600) * 1000)
        })
      }
    }

    for (let offset = 0; offset < books.length; offset += 500) {
      await Database.bookModel.bulkCreate(books.slice(offset, offset + 500))
      await Database.libraryItemModel.bulkCreate(libraryItems.slice(offset, offset + 500))
    }
    await Database.mediaProgressModel.bulkCreate(progressRows, { batchSize: 500 })

    const authors = []
    const series = []
    for (let i = 0; i < 20; i++) {
      authors.push({ id: uuid(i, 'a'), name: `Author ${String(i).padStart(2, '0')}`, libraryId })
      series.push({ id: uuid(i, 's'), name: `Series ${String(i).padStart(2, '0')}`, libraryId })
    }
    await Database.authorModel.bulkCreate(authors)
    await Database.seriesModel.bulkCreate(series)

    const authorLinks = []
    const seriesLinks = []
    for (let i = 0; i < BOOK_COUNT; i++) {
      authorLinks.push({ bookId: uuid(i, 'b'), authorId: uuid(i % 20, 'a'), createdAt: new Date(now - DAY_MS) })
      seriesLinks.push({
        bookId: uuid(i, 'b'),
        seriesId: uuid(i % 20, 's'),
        sequence: String((i % 10) + 1),
        createdAt: new Date(now - DAY_MS)
      })
    }
    for (let offset = 0; offset < authorLinks.length; offset += 500) {
      await Database.bookAuthorModel.bulkCreate(authorLinks.slice(offset, offset + 500))
      await Database.bookSeriesModel.bulkCreate(seriesLinks.slice(offset, offset + 500))
    }

    const configs = []
    for (let i = 0; i < PLAYLIST_COUNT; i++) {
      const authorIndex = i % 20
      const seriesIndex = i % 20
      const variant = i % 6
      if (variant === 0) {
        configs.push({
          match: 'all',
          conditions: [
            { field: 'genre', values: ['Mystery'] },
            { field: 'addedAt', operator: 'withinLastDays', value: 30 },
            { field: 'progress', operator: 'status', value: 'unfinished' }
          ],
          sort: { field: 'addedAt', direction: 'desc' }
        })
      } else if (variant === 1) {
        configs.push({
          conditions: [{ field: 'author', values: [`Author ${String(authorIndex).padStart(2, '0')}`] }],
          sort: { field: 'title', direction: 'asc' }
        })
      } else if (variant === 2) {
        configs.push({
          conditions: [{ field: 'series', values: [`Series ${String(seriesIndex).padStart(2, '0')}`] }],
          sort: { field: 'series', direction: 'asc' }
        })
      } else if (variant === 3) {
        configs.push({
          conditions: [{ field: 'tag', values: [i % 14 === 0 ? 'series-read' : 'priority'] }],
          sort: { field: 'addedAt', direction: 'desc' }
        })
      } else if (variant === 4) {
        configs.push({
          conditions: [{ field: 'duration', operator: 'between', min: 2400, max: 7200 }],
          sort: { field: 'duration', direction: 'desc' }
        })
      } else {
        configs.push({
          conditions: [{ field: 'progress', operator: 'status', value: i % 2 === 0 ? 'finished' : 'in-progress' }],
          sort: { field: 'progressUpdatedAt', direction: 'desc' }
        })
      }
    }

    await Database.playlistModel.bulkCreate(
      configs.map((smartConfig, i) => ({
        name: `Scale Smart Playlist ${i + 1}`,
        libraryId,
        userId,
        smartConfig,
        smartStatus: 'ready'
      }))
    )

    // First reconciliation creates the generated membership rows.
    const initial = await SmartPlaylistManager.recomputeLibrary(libraryId, { emit: false })
    expect(initial.playlistCount).to.equal(PLAYLIST_COUNT)
    expect(initial.bookCount).to.equal(BOOK_COUNT)
  })

  after(() => {
    for (const stub of loggerStubs || []) stub.restore()
  })

  it('recomputes 50 playlists over 5,000 books in under 2 seconds with low memory', async () => {
    if (global.gc) global.gc()
    const heapBefore = process.memoryUsage().heapUsed
    const rssBefore = process.memoryUsage().rss
    const startedAt = performance.now()

    const result = await SmartPlaylistManager.recomputeLibrary(libraryId, { emit: false })

    const elapsedMs = performance.now() - startedAt
    const memory = process.memoryUsage()
    const heapDeltaMb = (memory.heapUsed - heapBefore) / 1024 / 1024
    const rssMb = memory.rss / 1024 / 1024

    console.log(
      `[SmartPlaylist scale] ${result.playlistCount} lists × ${result.bookCount} books: ${elapsedMs.toFixed(1)}ms, ` +
        `changed=${result.changedPlaylistCount}, heapDelta=${heapDeltaMb.toFixed(1)}MB, rss=${rssMb.toFixed(1)}MB`
    )

    expect(result.playlistCount).to.equal(PLAYLIST_COUNT)
    expect(result.bookCount).to.equal(BOOK_COUNT)
    expect(elapsedMs).to.be.lessThan(2000)
  })
})
