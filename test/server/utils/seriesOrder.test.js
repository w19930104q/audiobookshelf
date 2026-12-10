const { expect } = require('chai')
const { Sequelize } = require('sequelize')
const sinon = require('sinon')

const Database = require('../../../server/Database')
const Logger = require('../../../server/Logger')
const seriesOrder = require('../../../server/utils/seriesOrder')

describe('Series manual order', () => {
  /** @type {import('../../../server/models/Library')} */
  let library
  /** @type {import('../../../server/models/Series')} */
  let series
  /** @type {{ book: import('../../../server/models/Book'), item: import('../../../server/models/LibraryItem'), link: import('../../../server/models/BookSeries') }[]} */
  let books

  beforeEach(async () => {
    global.ServerSettings = {}
    Database.sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    Database.sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
    await Database.buildModels()

    sinon.stub(Logger, 'info')
    sinon.stub(Logger, 'debug')
    sinon.stub(Logger, 'warn')
    sinon.stub(Logger, 'error')

    library = await Database.libraryModel.create({ name: 'Test Library', mediaType: 'book' })
    series = await Database.seriesModel.create({ name: 'Prequel Series', libraryId: library.id })
    books = []

    const bookCount = 12
    for (let i = 0; i < bookCount; i++) {
      const suffix = String(i + 1).padStart(3, '0')
      const book = await Database.bookModel.create({
        title: `Series Book ${suffix}`,
        audioFiles: [],
        tags: [],
        narrators: [],
        genres: [],
        chapters: []
      })
      const item = await Database.libraryItemModel.create({
        libraryId: library.id,
        mediaId: book.id,
        mediaType: 'book',
        path: `/books/${suffix}`,
        isFile: false,
        libraryFiles: []
      })
      const link = await Database.bookSeriesModel.create({
        bookId: book.id,
        seriesId: series.id,
        sequence: String(i + 1)
      })
      books.push({ book, item, link })
    }
  })

  afterEach(async () => {
    sinon.restore()
    await Database.sequelize.sync({ force: true })
  })

  it('defaults to metadata sequence before a manual order is saved', async () => {
    const order = await seriesOrder.getSeriesOrder(series)

    expect(order.orderVersion).to.equal(0)
    expect(order.manualOrder).to.equal(false)
    expect(order.bookIds).to.deep.equal(books.map((entry) => entry.book.id))
    expect(order.libraryItemIds).to.deep.equal(books.map((entry) => entry.item.id))
    expect(order.books).to.have.lengthOf(books.length)
    expect(order.books[0].orderSequence).to.equal('1')
  })

  it('saves a drag order and makes it override metadata sequence', async () => {
    const draggedOrder = [
      books[2].book.id,
      books[0].book.id,
      books[11].book.id,
        ...[1, 3, 4, 5, 6, 7, 8, 9, 10].map((index) => books[index].book.id)
    ]

    const result = await seriesOrder.reorderSeriesBooks({
      series,
      body: { bookIds: draggedOrder, expectedVersion: 0 }
    })

    expect(result.orderVersion).to.equal(1)
    const savedOrder = await seriesOrder.getSeriesOrder(series)
    expect(savedOrder.bookIds).to.deep.equal(draggedOrder)

    const links = await Database.bookSeriesModel.findAll({
      where: { seriesId: series.id },
      order: [['manualOrder', 'ASC']]
    })
    expect(links.map((link) => link.bookId)).to.deep.equal(draggedOrder)
    expect(links.map((link) => link.manualOrder)).to.deep.equal(Array.from({ length: books.length }, (_, index) => index + 1))

    // Metadata sequence still exists but no longer controls the series order.
    const firstSavedLink = links[0]
    expect(firstSavedLink.sequence).to.equal('3')
  })

  it('appends newly added books to an existing manual order', async () => {
    const manualOrder = [...books.map((entry) => entry.book.id)].reverse()
    await seriesOrder.reorderSeriesBooks({ series, body: { bookIds: manualOrder, expectedVersion: 0 } })

    const newBook = await Database.bookModel.create({
      title: 'New Prequel',
      audioFiles: [],
      tags: [],
      narrators: [],
      genres: [],
      chapters: []
    })
    await Database.libraryItemModel.create({
      libraryId: library.id,
      mediaId: newBook.id,
      mediaType: 'book',
      path: '/books/new-prequel',
      isFile: false,
      libraryFiles: []
    })

    // A misleading sequence would normally place this book first.
    const newLink = await Database.bookSeriesModel.create({
      bookId: newBook.id,
      seriesId: series.id,
      sequence: '0.1'
    })

    expect(newLink.manualOrder).to.equal(books.length + 1)
    const order = await seriesOrder.getSeriesOrder(series)
    expect(order.bookIds.at(-1)).to.equal(newBook.id)
    expect(order.bookIds).to.have.lengthOf(books.length + 1)
  })

  it('rejects a stale full-order write instead of letting a concurrent drag overwrite it', async () => {
    const orderA = [...books.slice(1).map((entry) => entry.book.id), books[0].book.id]
    const orderB = [books[0].book.id, ...books.slice(2).map((entry) => entry.book.id), books[1].book.id]

    const outcomes = await Promise.allSettled([
      seriesOrder.reorderSeriesBooks({ series, body: { bookIds: orderA, expectedVersion: 0 } }),
      seriesOrder.reorderSeriesBooks({ series, body: { bookIds: orderB, expectedVersion: 0 } })
    ])

    const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled')
    const rejected = outcomes.filter((outcome) => outcome.status === 'rejected')
    expect(fulfilled).to.have.lengthOf(1)
    expect(rejected).to.have.lengthOf(1)
    expect(rejected[0].reason).to.be.instanceOf(seriesOrder.SeriesOrderConflictError)
    expect(rejected[0].reason.statusCode).to.equal(409)
    expect(rejected[0].reason.currentOrder.bookIds).to.deep.equal(orderA)

    const persisted = await seriesOrder.getSeriesOrder(series)
    expect(persisted.bookIds).to.deep.equal(orderA)
    expect(persisted.orderVersion).to.equal(1)
  })

  it('rebases a stale drag move onto the latest concurrent order', async () => {
    const orderA = [...books.slice(1).map((entry) => entry.book.id), books[0].book.id]
    await seriesOrder.reorderSeriesBooks({ series, body: { bookIds: orderA, expectedVersion: 0 } })

    // This request was built from version 0 and moved the second original book to the end.
    const staleMove = {
      movedLibraryItemId: books[1].item.id,
      oldIndex: 1,
      newIndex: books.length - 1
    }
    const result = await seriesOrder.reorderSeriesBooks({
      series,
      body: {
        libraryItemIds: [books[0].item.id, ...books.slice(2).map((entry) => entry.item.id), books[1].item.id],
        expectedVersion: 0,
        move: staleMove
      }
    })

    expect(result.orderVersion).to.equal(2)
    const order = await seriesOrder.getSeriesOrder(series)
    expect(order.bookIds).to.have.lengthOf(books.length)
    expect(order.bookIds.at(-1)).to.equal(books[1].book.id)
    expect(new Set(order.bookIds).size).to.equal(books.length)
  })

  it('saves a 100-book reorder quickly in one transaction', async function () {
    this.timeout(5000)

    const largeSeries = await Database.seriesModel.create({ name: 'Hundred Book Series', libraryId: library.id })
    const largeBooks = []
    for (let i = 0; i < 100; i++) {
      const book = await Database.bookModel.create({
        title: `Large Series Book ${String(i + 1).padStart(3, '0')}`,
        audioFiles: [],
        tags: [],
        narrators: [],
        genres: [],
        chapters: []
      })
      const item = await Database.libraryItemModel.create({
        libraryId: library.id,
        mediaId: book.id,
        mediaType: 'book',
        path: `/large/${i}`,
        isFile: false,
        libraryFiles: []
      })
      await Database.bookSeriesModel.create({ bookId: book.id, seriesId: largeSeries.id, sequence: String(i + 1) })
      largeBooks.push({ book, item })
    }

    const desired = largeBooks.map((entry) => entry.book.id).reverse()
    const startedAt = Date.now()
    const result = await seriesOrder.reorderSeriesBooks({
      series: largeSeries,
      body: { bookIds: desired, expectedVersion: 0 }
    })
    const elapsedMs = Date.now() - startedAt

    expect(result.orderVersion).to.equal(1)
    expect(elapsedMs).to.be.lessThan(1000, `100-book save took ${elapsedMs}ms`)

    const saved = await seriesOrder.getSeriesOrder(largeSeries)
    expect(saved.bookIds).to.deep.equal(desired)
  })
})
