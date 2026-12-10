const { expect } = require('chai')
const { Sequelize } = require('sequelize')
const sinon = require('sinon')
const crypto = require('crypto')

const Database = require('../../../server/Database')
const Logger = require('../../../server/Logger')
const ManagerModule = require('../../../server/managers/AutoCollectionRuleManager')

const AutoCollectionRuleManager = ManagerModule.AutoCollectionRuleManager
const manager = ManagerModule

describe('AutoCollectionRuleManager', () => {
  /** @type {import('../../../server/models/Library')} */
  let library
  /** @type {import('../../../server/models/LibraryFolder')} */
  let libraryFolder
  /** @type {import('../../../server/models/Collection')} */
  let collection

  beforeEach(async () => {
    global.ServerSettings = {}
    Database.sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    Database.sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
    await Database.buildModels()

    sinon.stub(Logger, 'info')
    sinon.stub(Logger, 'debug')
    sinon.stub(Logger, 'warn')
    sinon.stub(Logger, 'error')

    library = await Database.libraryModel.create({ name: 'Rule Test Library', mediaType: 'book' })
    libraryFolder = await Database.libraryFolderModel.create({ path: '/rule-test', libraryId: library.id })
    collection = await Database.collectionModel.create({ name: 'Rule Collection', libraryId: library.id })
  })

  afterEach(async () => {
    sinon.restore()
    if (Database.sequelize) await Database.sequelize.close()
  })

  async function createBook(options = {}) {
    const {
      title = 'Test Book',
      language = 'en',
      tags = [],
      authors = [],
      series = []
    } = options

    const book = await Database.bookModel.create({
      title,
      language,
      tags,
      genres: [],
      narrators: [],
      audioFiles: [],
      chapters: []
    })
    const libraryItem = await Database.libraryItemModel.create({
      path: `/rule-test/${book.id}`,
      isFile: false,
      libraryFiles: [],
      mediaId: book.id,
      mediaType: 'book',
      libraryId: library.id,
      libraryFolderId: libraryFolder.id,
      title
    })

    for (const authorName of authors) {
      const author = await Database.authorModel.create({ name: authorName, libraryId: library.id })
      await Database.bookAuthorModel.create({ bookId: book.id, authorId: author.id })
    }
    for (const seriesName of series) {
      const [seriesRecord] = await Database.seriesModel.findOrCreate({
        where: { name: seriesName, libraryId: library.id },
        defaults: { name: seriesName, libraryId: library.id }
      })
      await Database.bookSeriesModel.create({
        bookId: book.id,
        seriesId: seriesRecord.id,
        sequence: '1'
      })
    }

    return { book, libraryItem }
  }

  function collectionBookIds() {
    return Database.collectionBookModel
      .findAll({ where: { collectionId: collection.id }, attributes: ['bookId'], raw: true })
      .then((rows) => rows.map((row) => row.bookId).sort())
  }

  it('builds parameterized queries for author, series, tag and language conditions', () => {
    const query = AutoCollectionRuleManager.buildMatchingQuery(
      {
        combinator: 'and',
        filters: [
          { field: 'author', operator: 'equals', value: 'Isaac Asimov' },
          { field: 'series', operator: 'equals', value: 'Foundation' },
          { field: 'tag', operator: 'contains', value: 'Sci-Fi' },
          { field: 'language', operator: 'startsWith', value: 'en' },
          { field: 'title', operator: 'contains', value: '"); DROP TABLE books; --' }
        ]
      },
      'library-id'
    )

    expect(query.sql).to.contain('bookAuthors')
    expect(query.sql).to.contain('bookSeries')
    expect(query.sql).to.contain('json_each')
    expect(query.sql).to.contain('LOWER(b.title) LIKE LOWER(')
    expect(query.sql).to.not.contain('DROP TABLE')
    expect(query.replacements.libraryId).to.equal('library-id')
    expect(Object.values(query.replacements)).to.include('Foundation')
  })

  it('adds matching books, keeps manual links, and recalculates after condition changes', async () => {
    const matchingEnglish = await createBook({
      title: 'Foundation',
      language: 'en-US',
      tags: ['Sci-Fi', 'Classic'],
      authors: ['Isaac Asimov'],
      series: ['Foundation']
    })
    const matchingEnglishTwo = await createBook({
      title: 'Foundation and Empire',
      language: 'en',
      tags: ['Sci-Fi'],
      series: ['Foundation']
    })
    const wrongTag = await createBook({
      title: 'Foundation Edge',
      language: 'en',
      tags: ['Fantasy'],
      series: ['Foundation']
    })
    const wrongSeries = await createBook({
      title: 'Dune',
      language: 'en',
      tags: ['Sci-Fi'],
      series: ['Dune']
    })

    // A manually added non-matching book must survive rule reconciliation.
    await Database.collectionBookModel.create({
      collectionId: collection.id,
      bookId: wrongSeries.book.id,
      order: 1,
      source: 'manual'
    })

    const created = await manager.createRule({
      name: 'Foundation English Sci-Fi',
      collectionId: collection.id,
      conditions: {
        combinator: 'and',
        filters: [
          { field: 'series', operator: 'equals', value: 'Foundation' },
          { field: 'tag', operator: 'equals', value: 'Sci-Fi' },
          { field: 'language', operator: 'startsWith', value: 'en' }
        ]
      }
    })

    expect(created.reconciliation.matched).to.equal(2)
    expect(created.reconciliation.added).to.equal(2)
    expect(await collectionBookIds()).to.deep.equal(
      [matchingEnglish.book.id, matchingEnglishTwo.book.id, wrongSeries.book.id].sort()
    )

    const autoLinks = await Database.collectionBookModel.findAll({
      where: { collectionId: collection.id, source: 'auto' },
      raw: true
    })
    expect(autoLinks).to.have.lengthOf(2)
    expect(autoLinks.every((link) => link.ruleId === created.rule.id)).to.equal(true)

    const rule = await Database.collectionRuleModel.findByPk(created.rule.id)
    const updated = await manager.updateRule(rule.id, {
      conditions: {
        filters: [{ field: 'series', operator: 'equals', value: 'Dune' }]
      }
    })

    expect(updated.rule.version).to.equal(2)
    expect(updated.reconciliation.matched).to.equal(1)
    expect(updated.reconciliation.added).to.equal(0)
    expect(updated.reconciliation.removed).to.equal(2)
    expect(await collectionBookIds()).to.deep.equal([wrongSeries.book.id])

    const preservedManualLink = await Database.collectionBookModel.findOne({
      where: { collectionId: collection.id, bookId: wrongSeries.book.id }
    })
    expect(preservedManualLink.source).to.equal('manual')
    expect(preservedManualLink.ruleId).to.equal(null)

    const snapshots = await Database.collectionRuleBookModel.findAll({
      where: { ruleId: rule.id },
      raw: true
    })
    expect(snapshots.map((snapshot) => snapshot.bookId)).to.deep.equal([wrongSeries.book.id])

    const newDuneBook = await createBook({ title: 'Dune Messiah', language: 'en', series: ['Dune'] })
    await manager.handleLibraryItemChanged(newDuneBook.libraryItem)
    expect(await collectionBookIds()).to.deep.equal([wrongSeries.book.id, newDuneBook.book.id].sort())
  })

  it('keeps addOnly rules from removing memberships after conditions change', async () => {
    const first = await createBook({ title: 'First', language: 'en', tags: ['A'] })
    const ruleResult = await manager.createRule({
      name: 'Add only tag A',
      collectionId: collection.id,
      mode: 'addOnly',
      conditions: { filters: [{ field: 'tag', operator: 'equals', value: 'A' }] }
    })
    expect(ruleResult.reconciliation.added).to.equal(1)

    await manager.updateRule(ruleResult.rule.id, {
      conditions: { filters: [{ field: 'tag', operator: 'equals', value: 'B' }] }
    })

    const links = await collectionBookIds()
    expect(links).to.deep.equal([first.book.id])
    const snapshots = await Database.collectionRuleBookModel.count({ where: { ruleId: ruleResult.rule.id } })
    expect(snapshots).to.equal(1)
  })

  it('prevents duplicate links when ingestion events and rule updates run concurrently', async () => {
    const books = []
    for (let i = 0; i < 80; i++) {
      books.push(
        await createBook({
          title: `Concurrent Book ${i}`,
          language: i % 2 ? 'fr' : 'en',
          tags: [i % 3 === 0 ? 'ConcurrencyTag' : 'Other'],
          series: ['Concurrent Series']
        })
      )
    }

    const ruleResult = await manager.createRule({
      name: 'Concurrent Rule',
      collectionId: collection.id,
      conditions: { filters: [{ field: 'series', operator: 'equals', value: 'Concurrent Series' }] }
    })
    expect(ruleResult.reconciliation.matched).to.equal(80)

    const operations = []
    for (let i = 0; i < 30; i++) {
      operations.push(manager.handleLibraryItemChanged(books[i].libraryItem))
    }
    for (let i = 0; i < 8; i++) {
      operations.push(
        manager.updateRule(ruleResult.rule.id, {
          conditions: {
            filters: [
              i % 2 === 0
                ? { field: 'series', operator: 'equals', value: 'Concurrent Series' }
                : { field: 'tag', operator: 'equals', value: 'ConcurrencyTag' }
            ]
          }
        })
      )
    }
    await Promise.all(operations)
    await manager.reconcileRule(ruleResult.rule.id)

    const duplicateGroups = await Database.sequelize.query(
      `SELECT "collectionId", "bookId", COUNT(*) AS count
       FROM collectionBooks
       GROUP BY "collectionId", "bookId"
       HAVING COUNT(*) > 1`,
      { type: Sequelize.QueryTypes.SELECT }
    )
    expect(duplicateGroups).to.have.lengthOf(0)

    const totalLinks = await Database.collectionBookModel.count({ where: { collectionId: collection.id } })
    const distinctLinks = await Database.sequelize.query(
      `SELECT COUNT(DISTINCT "bookId") AS count FROM collectionBooks WHERE "collectionId" = :collectionId`,
      { replacements: { collectionId: collection.id }, type: Sequelize.QueryTypes.SELECT }
    )
    expect(totalLinks).to.equal(Number(distinctLinks[0].count))

    // books[1] does not match the final tag rule, so its auto link was pruned.
    const sameBook = books[1].book.id
    const concurrentCreates = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        Database.collectionBookModel.create({
          collectionId: collection.id,
          bookId: sameBook,
          order: 999,
          source: 'manual'
        })
      )
    )
    const fulfilled = concurrentCreates.filter((result) => result.status === 'fulfilled').length
    expect(fulfilled).to.equal(1)

    const linksForBook = await Database.collectionBookModel.findAll({
      where: { collectionId: collection.id, bookId: sameBook }
    })
    expect(linksForBook).to.have.lengthOf(1)
  })

  it('recomputes 3000 matching books quickly with bounded SQL batches', async function benchmark3000() {
    this.timeout(15000)

    const seriesId = crypto.randomUUID()
    await Database.seriesModel.create({ id: seriesId, name: 'Performance Series', libraryId: library.id })

    const bookIds = []
    const bookChunkSize = 500
    for (let start = 0; start < 3000; start += bookChunkSize) {
      const chunk = Array.from({ length: Math.min(bookChunkSize, 3000 - start) }, (_, index) => start + index)
      const bookValues = []
      const itemValues = []
      const seriesLinkValues = []
      /** @type {Record<string, any>} */
      const replacements = {}

      chunk.forEach((i, index) => {
        const bookId = crypto.randomUUID()
        const itemId = crypto.randomUUID()
        const linkId = crypto.randomUUID()
        bookIds.push(bookId)
        replacements[`bookId${index}`] = bookId
        replacements[`itemId${index}`] = itemId
        replacements[`linkId${index}`] = linkId
        replacements[`title${index}`] = `Performance Book ${i}`
        bookValues.push(
          `(:bookId${index}, :title${index}, 'en', '[]', '[]', '[]', datetime('now'), datetime('now'))`
        )
        itemValues.push(
          `(:itemId${index}, '/perf/${bookId}', 0, '[]', :bookId${index}, 'book', :libraryId, :folderId, :title${index}, datetime('now'), datetime('now'))`
        )
        seriesLinkValues.push(`(:linkId${index}, :bookId${index}, :seriesId, '1', datetime('now'))`)
      })

      replacements.libraryId = library.id
      replacements.folderId = libraryFolder.id
      replacements.seriesId = seriesId

      await Database.sequelize.query(
        `INSERT INTO books ("id", "title", "language", "tags", "genres", "narrators", "createdAt", "updatedAt")
         VALUES ${bookValues.join(', ')}`,
        { replacements }
      )
      await Database.sequelize.query(
        `INSERT INTO libraryItems
           ("id", "path", "isFile", "libraryFiles", "mediaId", "mediaType", "libraryId", "libraryFolderId", "title", "createdAt", "updatedAt")
         VALUES ${itemValues.join(', ')}`,
        { replacements }
      )
      await Database.sequelize.query(
        `INSERT INTO bookSeries ("id", "bookId", "seriesId", "sequence", "createdAt")
         VALUES ${seriesLinkValues.join(', ')}`,
        { replacements }
      )
    }

    const rule = await Database.collectionRuleModel.create({
      name: 'Performance Series Rule',
      collectionId: collection.id,
      libraryId: library.id,
      enabled: true,
      mode: 'sync',
      conditions: {
        combinator: 'and',
        filters: [{ field: 'series', operator: 'equals', value: 'Performance Series' }]
      },
      version: 1,
      lastMatchCount: 0
    })

    const heapBefore = process.memoryUsage().heapUsed
    const started = Date.now()
    const result = await manager.reconcileRule(rule.id)
    const elapsed = Date.now() - started
    const heapAfter = process.memoryUsage().heapUsed

    expect(result.matched).to.equal(3000)
    expect(result.added).to.equal(3000)
    expect(elapsed).to.be.lessThan(3000)

    const linkCount = await Database.collectionBookModel.count({ where: { collectionId: collection.id } })
    const snapshotCount = await Database.collectionRuleBookModel.count({ where: { ruleId: rule.id } })
    const duplicateCount = await Database.sequelize.query(
      `SELECT COUNT(*) AS count FROM (
         SELECT "bookId" FROM collectionBooks WHERE "collectionId" = :collectionId
         GROUP BY "bookId" HAVING COUNT(*) > 1
       )`,
      { replacements: { collectionId: collection.id }, type: Sequelize.QueryTypes.SELECT }
    )

    expect(linkCount).to.equal(3000)
    expect(snapshotCount).to.equal(3000)
    expect(Number(duplicateCount[0].count)).to.equal(0)

    // The working set for this assertion is only id arrays and 500-row batches.
    // The benchmark process is also run with a constrained heap in CI/manual verification.
    expect(heapAfter - heapBefore).to.be.lessThan(64 * 1024 * 1024)
  })
})
