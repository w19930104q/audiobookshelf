const { expect } = require('chai')
const { Sequelize } = require('sequelize')
const sinon = require('sinon')

const Database = require('../../../server/Database')
const ApiRouter = require('../../../server/routers/ApiRouter')
const LibraryItemController = require('../../../server/controllers/LibraryItemController')
const ApiCacheManager = require('../../../server/managers/ApiCacheManager')
const Auth = require('../../../server/Auth')
const Logger = require('../../../server/Logger')

describe('LibraryItemController', () => {
  /** @type {ApiRouter} */
  let apiRouter

  beforeEach(async () => {
    global.ServerSettings = {}
    Database.sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    Database.sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
    await Database.buildModels()

    apiRouter = new ApiRouter({
      auth: new Auth(),
      apiCacheManager: new ApiCacheManager()
    })

    sinon.stub(Logger, 'info')
  })

  afterEach(async () => {
    sinon.restore()

    // Clear all tables
    await Database.sequelize.sync({ force: true })
  })

  describe('checkRemoveAuthorsAndSeries', () => {
    let libraryItem1Id
    let libraryItem2Id
    let author1Id
    let author2Id
    let author3Id
    let series1Id
    let series2Id

    beforeEach(async () => {
      const newLibrary = await Database.libraryModel.create({ name: 'Test Library', mediaType: 'book' })
      const newLibraryFolder = await Database.libraryFolderModel.create({ path: '/test', libraryId: newLibrary.id })

      const newBook = await Database.bookModel.create({ title: 'Test Book', audioFiles: [], tags: [], narrators: [], genres: [], chapters: [] })
      const newLibraryItem = await Database.libraryItemModel.create({ libraryFiles: [], mediaId: newBook.id, mediaType: 'book', libraryId: newLibrary.id, libraryFolderId: newLibraryFolder.id })
      libraryItem1Id = newLibraryItem.id

      const newBook2 = await Database.bookModel.create({ title: 'Test Book 2', audioFiles: [], tags: [], narrators: [], genres: [], chapters: [] })
      const newLibraryItem2 = await Database.libraryItemModel.create({ libraryFiles: [], mediaId: newBook2.id, mediaType: 'book', libraryId: newLibrary.id, libraryFolderId: newLibraryFolder.id })
      libraryItem2Id = newLibraryItem2.id

      const newAuthor = await Database.authorModel.create({ name: 'Test Author', libraryId: newLibrary.id })
      author1Id = newAuthor.id
      const newAuthor2 = await Database.authorModel.create({ name: 'Test Author 2', libraryId: newLibrary.id })
      author2Id = newAuthor2.id
      const newAuthor3 = await Database.authorModel.create({ name: 'Test Author 3', imagePath: '/fake/path/author.png', libraryId: newLibrary.id })
      author3Id = newAuthor3.id

      // Book 1 has Author 1, Author 2 and Author 3
      await Database.bookAuthorModel.create({ bookId: newBook.id, authorId: newAuthor.id })
      await Database.bookAuthorModel.create({ bookId: newBook.id, authorId: newAuthor2.id })
      await Database.bookAuthorModel.create({ bookId: newBook.id, authorId: newAuthor3.id })

      // Book 2 has Author 2
      await Database.bookAuthorModel.create({ bookId: newBook2.id, authorId: newAuthor2.id })

      const newSeries = await Database.seriesModel.create({ name: 'Test Series', libraryId: newLibrary.id })
      series1Id = newSeries.id
      const newSeries2 = await Database.seriesModel.create({ name: 'Test Series 2', libraryId: newLibrary.id })
      series2Id = newSeries2.id

      // Book 1 is in Series 1 and Series 2
      await Database.bookSeriesModel.create({ bookId: newBook.id, seriesId: newSeries.id })
      await Database.bookSeriesModel.create({ bookId: newBook.id, seriesId: newSeries2.id })

      // Book 2 is in Series 2
      await Database.bookSeriesModel.create({ bookId: newBook2.id, seriesId: newSeries2.id })
    })

    it('should remove authors and series with no books on library item delete', async () => {
      const libraryItem = await Database.libraryItemModel.getExpandedById(libraryItem1Id)

      const fakeReq = {
        query: {},
        libraryItem
      }
      const fakeRes = {
        sendStatus: sinon.spy()
      }
      await LibraryItemController.delete.bind(apiRouter)(fakeReq, fakeRes)

      expect(fakeRes.sendStatus.calledWith(200)).to.be.true

      // Author 1 should be removed because it has no books
      const author1Exists = await Database.authorModel.checkExistsById(author1Id)
      expect(author1Exists).to.be.false

      // Author 2 should not be removed because it still has Book 2
      const author2Exists = await Database.authorModel.checkExistsById(author2Id)
      expect(author2Exists).to.be.true

      // Author 3 should not be removed because it has an image
      const author3Exists = await Database.authorModel.checkExistsById(author3Id)
      expect(author3Exists).to.be.true

      // Series 1 should be removed because it has no books
      const series1Exists = await Database.seriesModel.checkExistsById(series1Id)
      expect(series1Exists).to.be.false

      // Series 2 should not be removed because it still has Book 2
      const series2Exists = await Database.seriesModel.checkExistsById(series2Id)
      expect(series2Exists).to.be.true
    })

    it('should remove authors and series with no books on library item batch delete', async () => {
      // Batch delete library item 1
      const fakeReq = {
        query: {},
        user: {
          username: 'test',
          canDelete: true,
          checkCanAccessLibraryItem: () => true
        },
        body: {
          libraryItemIds: [libraryItem1Id]
        }
      }
      const fakeRes = {
        sendStatus: sinon.spy()
      }
      await LibraryItemController.batchDelete.bind(apiRouter)(fakeReq, fakeRes)

      expect(fakeRes.sendStatus.calledWith(200)).to.be.true

      // Author 1 should be removed because it has no books
      const author1Exists = await Database.authorModel.checkExistsById(author1Id)
      expect(author1Exists).to.be.false

      // Author 2 should not be removed because it still has Book 2
      const author2Exists = await Database.authorModel.checkExistsById(author2Id)
      expect(author2Exists).to.be.true

      // Author 3 should not be removed because it has an image
      const author3Exists = await Database.authorModel.checkExistsById(author3Id)
      expect(author3Exists).to.be.true

      // Series 1 should be removed because it has no books
      const series1Exists = await Database.seriesModel.checkExistsById(series1Id)
      expect(series1Exists).to.be.false

      // Series 2 should not be removed because it still has Book 2
      const series2Exists = await Database.seriesModel.checkExistsById(series2Id)
      expect(series2Exists).to.be.true
    })

    it('should remove authors and series with no books on library item update media', async () => {
      const libraryItem = await Database.libraryItemModel.getExpandedById(libraryItem1Id)
      libraryItem.saveMetadataFile = sinon.stub()
      // Update library item 1 remove all authors and series
      const fakeReq = {
        query: {},
        body: {
          metadata: {
            authors: [],
            series: []
          }
        },
        libraryItem
      }
      const fakeRes = {
        json: sinon.spy()
      }
      await LibraryItemController.updateMedia.bind(apiRouter)(fakeReq, fakeRes)

      expect(fakeRes.json.calledOnce).to.be.true

      // Author 1 should be removed because it has no books
      const author1Exists = await Database.authorModel.checkExistsById(author1Id)
      expect(author1Exists).to.be.false

      // Author 2 should not be removed because it still has Book 2
      const author2Exists = await Database.authorModel.checkExistsById(author2Id)
      expect(author2Exists).to.be.true

      // Author 3 should not be removed because it has an image
      const author3Exists = await Database.authorModel.checkExistsById(author3Id)
      expect(author3Exists).to.be.true

      // Series 1 should be removed because it has no books
      const series1Exists = await Database.seriesModel.checkExistsById(series1Id)
      expect(series1Exists).to.be.false

      // Series 2 should not be removed because it still has Book 2
      const series2Exists = await Database.seriesModel.checkExistsById(series2Id)
      expect(series2Exists).to.be.true
    })
  })

  describe('batch item access control', () => {
    let lib1Id
    let itemLib1Id
    let itemLib2Id

    beforeEach(async () => {
      const lib1 = await Database.libraryModel.create({ name: 'Lib 1', mediaType: 'book' })
      const folder1 = await Database.libraryFolderModel.create({ path: '/l1', libraryId: lib1.id })
      const book1 = await Database.bookModel.create({ title: 'B1', audioFiles: [], tags: [], narrators: [], genres: [], chapters: [] })
      const li1 = await Database.libraryItemModel.create({
        libraryFiles: [],
        mediaId: book1.id,
        mediaType: 'book',
        libraryId: lib1.id,
        libraryFolderId: folder1.id
      })
      lib1Id = lib1.id
      itemLib1Id = li1.id

      const lib2 = await Database.libraryModel.create({ name: 'Lib 2', mediaType: 'book' })
      const folder2 = await Database.libraryFolderModel.create({ path: '/l2', libraryId: lib2.id })
      const book2 = await Database.bookModel.create({ title: 'B2', audioFiles: [], tags: [], narrators: [], genres: [], chapters: [] })
      const li2 = await Database.libraryItemModel.create({
        libraryFiles: [],
        mediaId: book2.id,
        mediaType: 'book',
        libraryId: lib2.id,
        libraryFolderId: folder2.id
      })
      itemLib2Id = li2.id
    })

    const userLimitedToLib1 = () => ({
      username: 'limited',
      canDelete: true,
      canUpdate: true,
      checkCanAccessLibraryItem(li) {
        return li.libraryId === lib1Id
      }
    })

    it('batchGet returns 403 for a library item the user cannot access', async () => {
      const fakeRes = { sendStatus: sinon.spy(), json: sinon.spy() }
      const fakeReq = {
        body: { libraryItemIds: [itemLib2Id] },
        user: userLimitedToLib1()
      }
      await LibraryItemController.batchGet.bind(apiRouter)(fakeReq, fakeRes)
      expect(fakeRes.sendStatus.calledWith(403)).to.be.true
    })

    it('batchGet returns items when the user can access them', async () => {
      const fakeRes = { sendStatus: sinon.spy(), json: sinon.spy() }
      const fakeReq = {
        body: { libraryItemIds: [itemLib1Id] },
        user: userLimitedToLib1()
      }
      await LibraryItemController.batchGet.bind(apiRouter)(fakeReq, fakeRes)
      expect(fakeRes.json.calledOnce).to.be.true
      const payload = fakeRes.json.firstCall.args[0]
      expect(payload.libraryItems).to.have.length(1)
      expect(payload.libraryItems[0].id).to.equal(itemLib1Id)
    })

    it('batchUpdate returns 403 for a library item the user cannot access', async () => {
      const fakeRes = { sendStatus: sinon.spy(), json: sinon.spy() }
      const fakeReq = {
        user: userLimitedToLib1(),
        body: [{ id: itemLib2Id, mediaPayload: {} }]
      }
      await LibraryItemController.batchUpdate.bind(apiRouter)(fakeReq, fakeRes)
      expect(fakeRes.sendStatus.calledWith(403)).to.be.true
    })

    it('batchUpdate returns 403 when the user lacks canUpdate', async () => {
      const u = userLimitedToLib1()
      u.canUpdate = false
      const fakeRes = { sendStatus: sinon.spy(), json: sinon.spy() }
      const fakeReq = {
        user: u,
        body: [{ id: itemLib1Id, mediaPayload: {} }]
      }
      await LibraryItemController.batchUpdate.bind(apiRouter)(fakeReq, fakeRes)
      expect(fakeRes.sendStatus.calledWith(403)).to.be.true
    })

    it('batchUpdate rejects malformed payloads before starting a transaction', async () => {
      const transactionSpy = sinon.spy(Database.sequelize, 'transaction')
      const fakeRes = { status: sinon.stub().returnsThis(), json: sinon.spy(), sendStatus: sinon.spy() }
      const fakeReq = {
        user: {
          username: 'validation-user',
          canUpdate: true,
          checkCanAccessLibraryItem: () => true
        },
        body: [{ id: itemLib1Id, mediaPayload: null }]
      }

      await LibraryItemController.batchUpdate.bind(apiRouter)(fakeReq, fakeRes)

      expect(fakeRes.status.calledWith(400)).to.be.true
      expect(fakeRes.json.firstCall.args[0].failures).to.deep.equal([
        {
          id: itemLib1Id,
          reason: 'mediaPayload must be an object'
        }
      ])
      expect(transactionSpy.notCalled).to.be.true
    })

    it('batchUpdate returns the invalid podcast schedule item without applying part of the batch', async () => {
      const podcastLibrary = await Database.libraryModel.create({ name: 'Podcast Library', mediaType: 'podcast' })
      const podcastFolder = await Database.libraryFolderModel.create({ path: '/podcast-batch', libraryId: podcastLibrary.id })
      const podcast = await Database.podcastModel.create({ title: 'Podcast', tags: [], genres: [], autoDownloadSchedule: '0 * * * *' })
      const podcastItem = await Database.libraryItemModel.create({
        libraryFiles: [],
        mediaId: podcast.id,
        mediaType: 'podcast',
        libraryId: podcastLibrary.id,
        libraryFolderId: podcastFolder.id
      })
      const expandedPodcastItem = await Database.libraryItemModel.getExpandedById(podcastItem.id)
      expandedPodcastItem.saveMetadataFile = sinon.stub().resolves()
      sinon.stub(Database.libraryItemModel, 'findAllExpandedWhere').resolves([expandedPodcastItem])

      const fakeRes = { status: sinon.stub().returnsThis(), json: sinon.spy(), sendStatus: sinon.spy() }
      const fakeReq = {
        user: {
          username: 'schedule-user',
          canUpdate: true,
          checkCanAccessLibraryItem: () => true
        },
        body: [
          {
            id: podcastItem.id,
            mediaPayload: {
              autoDownloadSchedule: 'invalid-cron'
            }
          }
        ]
      }

      await LibraryItemController.batchUpdate.bind(apiRouter)(fakeReq, fakeRes)

      expect(fakeRes.status.calledWith(400)).to.be.true
      expect(fakeRes.json.firstCall.args[0].failures).to.have.lengthOf(1)
      expect(fakeRes.json.firstCall.args[0].failures[0]).to.include({ id: podcastItem.id, title: 'Podcast' })
      const unchangedPodcast = await Database.podcastModel.findByPk(podcast.id)
      expect(unchangedPodcast.autoDownloadSchedule).to.equal('0 * * * *')
      expect(expandedPodcastItem.saveMetadataFile.notCalled).to.be.true
    })

    it('batchUpdate applies selected metadata fields and preserves other fields in one transaction', async () => {
      const library = await Database.libraryModel.create({ name: 'Batch Library', mediaType: 'book' })
      const folder = await Database.libraryFolderModel.create({ path: '/batch', libraryId: library.id })
      const book = await Database.bookModel.create({
        title: 'Original Title',
        subtitle: 'Original Subtitle',
        language: 'en',
        publisher: 'Original Publisher',
        tags: ['existing-tag'],
        narrators: ['Original Narrator'],
        genres: ['Original Genre'],
        audioFiles: [],
        chapters: []
      })
      const libraryItem = await Database.libraryItemModel.create({
        libraryFiles: [],
        mediaId: book.id,
        mediaType: 'book',
        libraryId: library.id,
        libraryFolderId: folder.id
      })
      const expandedItem = await Database.libraryItemModel.getExpandedById(libraryItem.id)
      expandedItem.saveMetadataFile = sinon.stub().resolves()
      sinon.stub(Database.libraryItemModel, 'findAllExpandedWhere').resolves([expandedItem])

      const fakeRes = { status: sinon.stub().returnsThis(), json: sinon.spy(), sendStatus: sinon.spy() }
      const fakeReq = {
        user: {
          username: 'batch-user',
          canUpdate: true,
          checkCanAccessLibraryItem: () => true
        },
        body: [
          {
            id: libraryItem.id,
            mediaPayload: {
              metadata: {
                authors: [{ name: 'Correct Author' }],
                language: 'zh'
              },
              tags: ['existing-tag', 'corrected-tag']
            }
          }
        ]
      }

      await LibraryItemController.batchUpdate.bind(apiRouter)(fakeReq, fakeRes)

      expect(fakeRes.json.calledOnce).to.be.true
      expect(fakeRes.json.firstCall.args[0]).to.include({ success: true, updates: 1 })

      const updatedBook = await Database.bookModel.findByPk(book.id, {
        include: [
          { model: Database.authorModel },
          { model: Database.seriesModel }
        ]
      })
      expect(updatedBook.title).to.equal('Original Title')
      expect(updatedBook.subtitle).to.equal('Original Subtitle')
      expect(updatedBook.publisher).to.equal('Original Publisher')
      expect(updatedBook.language).to.equal('zh')
      expect(updatedBook.tags).to.deep.equal(['existing-tag', 'corrected-tag'])
      expect(updatedBook.narrators).to.deep.equal(['Original Narrator'])
      expect(updatedBook.genres).to.deep.equal(['Original Genre'])
      expect(updatedBook.authors.map((author) => author.name)).to.deep.equal(['Correct Author'])
      expect(expandedItem.saveMetadataFile.calledOnceWith({ throwOnError: true })).to.be.true
    })

    it('batchUpdate changes authors for 50 books and reuses one author record', async () => {
      const library = await Database.libraryModel.create({ name: 'Fifty Book Library', mediaType: 'book' })
      const folder = await Database.libraryFolderModel.create({ path: '/fifty-books', libraryId: library.id })
      const requestBody = []
      const expandedItems = []

      for (let index = 0; index < 50; index++) {
        const book = await Database.bookModel.create({
          title: `Wrong Author Book ${index}`,
          language: 'en',
          tags: [],
          narrators: [],
          genres: [],
          audioFiles: [],
          chapters: []
        })
        const wrongAuthor = await Database.authorModel.create({ name: `Wrong Author ${index}`, libraryId: library.id })
        await Database.bookAuthorModel.create({ bookId: book.id, authorId: wrongAuthor.id })
        const libraryItem = await Database.libraryItemModel.create({
          libraryFiles: [],
          mediaId: book.id,
          mediaType: 'book',
          libraryId: library.id,
          libraryFolderId: folder.id
        })
        requestBody.push({
          id: libraryItem.id,
          mediaPayload: {
            metadata: {
              authors: [{ name: 'Corrected Author' }]
            }
          }
        })
      }

      const loadedItems = await Database.libraryItemModel.findAllExpandedWhere({ id: requestBody.map((entry) => entry.id) })
      for (const item of loadedItems) {
        item.saveMetadataFile = sinon.stub().resolves()
        expandedItems.push(item)
      }
      sinon.stub(Database.libraryItemModel, 'findAllExpandedWhere').resolves(expandedItems)

      const fakeRes = { status: sinon.stub().returnsThis(), json: sinon.spy(), sendStatus: sinon.spy() }
      const fakeReq = {
        user: {
          username: 'fifty-book-user',
          canUpdate: true,
          checkCanAccessLibraryItem: () => true
        },
        body: requestBody
      }

      await LibraryItemController.batchUpdate.bind(apiRouter)(fakeReq, fakeRes)

      expect(fakeRes.json.firstCall.args[0]).to.include({ success: true, updates: 50 })
      const correctedAuthors = await Database.authorModel.findAll({ where: { libraryId: library.id, name: 'Corrected Author' } })
      expect(correctedAuthors).to.have.lengthOf(1)
      const links = await Database.bookAuthorModel.findAll({ where: { authorId: correctedAuthors[0].id } })
      expect(links).to.have.lengthOf(50)
      expect(await Database.authorModel.count({ where: { libraryId: library.id } })).to.equal(1)
    })

    it('batchUpdate rolls back every database change when one item update fails', async () => {
      const library = await Database.libraryModel.create({ name: 'Rollback Library', mediaType: 'book' })
      const folder = await Database.libraryFolderModel.create({ path: '/rollback', libraryId: library.id })
      const books = []
      const libraryItems = []
      for (let index = 0; index < 2; index++) {
        const currentBook = await Database.bookModel.create({
          title: `Original Title ${index}`,
          language: 'en',
          tags: [],
          narrators: [],
          genres: [],
          audioFiles: [],
          chapters: []
        })
        const currentItem = await Database.libraryItemModel.create({
          libraryFiles: [],
          mediaId: currentBook.id,
          mediaType: 'book',
          libraryId: library.id,
          libraryFolderId: folder.id
        })
        books.push(currentBook)
        libraryItems.push(currentItem)
      }
      const expandedItems = await Database.libraryItemModel.findAllExpandedWhere({ id: libraryItems.map((item) => item.id) })
      for (const item of expandedItems) {
        item.saveMetadataFile = sinon.stub().resolves()
      }
      sinon.stub(expandedItems[1].media, 'updateFromRequest').rejects(new Error('forced update failure'))
      sinon.stub(Database.libraryItemModel, 'findAllExpandedWhere').resolves(expandedItems)

      const fakeRes = { status: sinon.stub().returnsThis(), json: sinon.spy(), sendStatus: sinon.spy() }
      const fakeReq = {
        user: {
          username: 'rollback-user',
          canUpdate: true,
          checkCanAccessLibraryItem: () => true
        },
        body: libraryItems.map((item) => ({
          id: item.id,
          mediaPayload: {
            metadata: {
              authors: [{ name: 'Should Not Persist' }],
              language: 'fr'
            }
          }
        }))
      }

      await LibraryItemController.batchUpdate.bind(apiRouter)(fakeReq, fakeRes)

      expect(fakeRes.status.calledWith(500)).to.be.true
      expect(fakeRes.json.firstCall.args[0]).to.include({ success: false })
      expect(fakeRes.json.firstCall.args[0].failures).to.have.lengthOf(2)
      expect(fakeRes.json.firstCall.args[0].failures.map((failure) => failure.id).sort()).to.deep.equal([...libraryItems.map((item) => item.id)].sort())
      const reloadedBooks = await Database.bookModel.findAll({ where: { id: books.map((currentBook) => currentBook.id) }, include: [Database.authorModel] })
      expect(reloadedBooks.map((currentBook) => currentBook.language).sort()).to.deep.equal(['en', 'en'])
      expect(reloadedBooks.every((currentBook) => currentBook.authors.length === 0)).to.be.true
      expect(await Database.authorModel.count()).to.equal(0)
      expect(expandedItems.every((item) => item.saveMetadataFile.notCalled)).to.be.true
    })

    it('batchUpdate rolls back author and series link changes when a later item fails', async () => {
      const library = await Database.libraryModel.create({ name: 'Link Rollback Library', mediaType: 'book' })
      const folder = await Database.libraryFolderModel.create({ path: '/link-rollback', libraryId: library.id })
      const firstBook = await Database.bookModel.create({
        title: 'First Link Book',
        tags: [],
        narrators: [],
        genres: [],
        audioFiles: [],
        chapters: []
      })
      const secondBook = await Database.bookModel.create({
        title: 'Second Link Book',
        tags: [],
        narrators: [],
        genres: [],
        audioFiles: [],
        chapters: []
      })
      const firstItem = await Database.libraryItemModel.create({
        libraryFiles: [],
        mediaId: firstBook.id,
        mediaType: 'book',
        libraryId: library.id,
        libraryFolderId: folder.id
      })
      const secondItem = await Database.libraryItemModel.create({
        libraryFiles: [],
        mediaId: secondBook.id,
        mediaType: 'book',
        libraryId: library.id,
        libraryFolderId: folder.id
      })
      const originalAuthor = await Database.authorModel.create({ name: 'Original Author', libraryId: library.id })
      const originalSeries = await Database.seriesModel.create({ name: 'Original Series', libraryId: library.id })
      await Database.bookAuthorModel.create({ bookId: firstBook.id, authorId: originalAuthor.id })
      await Database.bookSeriesModel.create({ bookId: firstBook.id, seriesId: originalSeries.id })

      const expandedItems = await Database.libraryItemModel.findAllExpandedWhere({ id: [firstItem.id, secondItem.id] })
      for (const item of expandedItems) {
        item.saveMetadataFile = sinon.stub().resolves()
      }
      sinon.stub(expandedItems[1].media, 'updateFromRequest').rejects(new Error('second item failure'))
      sinon.stub(Database.libraryItemModel, 'findAllExpandedWhere').resolves(expandedItems)

      const fakeRes = { status: sinon.stub().returnsThis(), json: sinon.spy(), sendStatus: sinon.spy() }
      const fakeReq = {
        user: {
          username: 'link-rollback-user',
          canUpdate: true,
          checkCanAccessLibraryItem: () => true
        },
        body: [
          {
            id: firstItem.id,
            mediaPayload: {
              metadata: {
                authors: [{ name: 'Replacement Author' }],
                series: [{ name: 'Replacement Series' }]
              }
            }
          },
          {
            id: secondItem.id,
            mediaPayload: {
              metadata: {
                language: 'fr'
              }
            }
          }
        ]
      }

      await LibraryItemController.batchUpdate.bind(apiRouter)(fakeReq, fakeRes)

      expect(fakeRes.status.calledWith(500)).to.be.true
      const firstBookLinks = await Database.bookAuthorModel.findAll({ where: { bookId: firstBook.id } })
      const firstSeriesLinks = await Database.bookSeriesModel.findAll({ where: { bookId: firstBook.id } })
      expect(firstBookLinks.map((link) => link.authorId)).to.deep.equal([originalAuthor.id])
      expect(firstSeriesLinks.map((link) => link.seriesId)).to.deep.equal([originalSeries.id])
      expect(await Database.authorModel.count({ where: { name: 'Replacement Author' } })).to.equal(0)
      expect(await Database.seriesModel.count({ where: { name: 'Replacement Series' } })).to.equal(0)
      expect(await Database.authorModel.count({ where: { name: 'Original Author' } })).to.equal(1)
      expect(await Database.seriesModel.count({ where: { name: 'Original Series' } })).to.equal(1)
    })

    it('batchUpdate clears authors without keeping removed author events or records', async () => {
      const library = await Database.libraryModel.create({ name: 'Clear Author Library', mediaType: 'book' })
      const folder = await Database.libraryFolderModel.create({ path: '/clear-author', libraryId: library.id })
      const book = await Database.bookModel.create({
        title: 'Clear Author Book',
        tags: [],
        narrators: [],
        genres: [],
        audioFiles: [],
        chapters: []
      })
      const item = await Database.libraryItemModel.create({
        libraryFiles: [],
        mediaId: book.id,
        mediaType: 'book',
        libraryId: library.id,
        libraryFolderId: folder.id
      })
      const removableAuthor = await Database.authorModel.create({ name: 'Removable Author', libraryId: library.id })
      await Database.bookAuthorModel.create({ bookId: book.id, authorId: removableAuthor.id })

      const expandedItem = await Database.libraryItemModel.getExpandedById(item.id)
      expandedItem.saveMetadataFile = sinon.stub().resolves()
      sinon.stub(Database.libraryItemModel, 'findAllExpandedWhere').resolves([expandedItem])

      const fakeRes = { status: sinon.stub().returnsThis(), json: sinon.spy(), sendStatus: sinon.spy() }
      const fakeReq = {
        user: {
          username: 'clear-author-user',
          canUpdate: true,
          checkCanAccessLibraryItem: () => true
        },
        body: [
          {
            id: item.id,
            mediaPayload: {
              metadata: {
                authors: []
              }
            }
          }
        ]
      }

      await LibraryItemController.batchUpdate.bind(apiRouter)(fakeReq, fakeRes)

      expect(fakeRes.json.firstCall.args[0]).to.include({ success: true, updates: 1 })
      expect(await Database.bookAuthorModel.count({ where: { bookId: book.id } })).to.equal(0)
      expect(await Database.authorModel.count({ where: { id: removableAuthor.id } })).to.equal(0)
    })

    it('batchUpdate reports metadata file failures without losing committed database changes', async () => {
      const library = await Database.libraryModel.create({ name: 'Metadata Failure Library', mediaType: 'book' })
      const folder = await Database.libraryFolderModel.create({ path: '/metadata-failure', libraryId: library.id })
      const book = await Database.bookModel.create({
        title: 'Metadata Failure Book',
        language: 'en',
        tags: [],
        narrators: [],
        genres: [],
        audioFiles: [],
        chapters: []
      })
      const libraryItem = await Database.libraryItemModel.create({
        libraryFiles: [],
        mediaId: book.id,
        mediaType: 'book',
        libraryId: library.id,
        libraryFolderId: folder.id
      })
      const expandedItem = await Database.libraryItemModel.getExpandedById(libraryItem.id)
      expandedItem.saveMetadataFile = sinon.stub().rejects(new Error('disk unavailable'))
      sinon.stub(Database.libraryItemModel, 'findAllExpandedWhere').resolves([expandedItem])

      const fakeRes = { status: sinon.stub().returnsThis(), json: sinon.spy(), sendStatus: sinon.spy() }
      const fakeReq = {
        user: {
          username: 'metadata-user',
          canUpdate: true,
          checkCanAccessLibraryItem: () => true
        },
        body: [
          {
            id: libraryItem.id,
            mediaPayload: {
              metadata: { language: 'de' }
            }
          }
        ]
      }

      await LibraryItemController.batchUpdate.bind(apiRouter)(fakeReq, fakeRes)

      expect(fakeRes.status.calledWith(207)).to.be.true
      const payload = fakeRes.json.firstCall.args[0]
      expect(payload).to.include({ success: false, updates: 1, failedCount: 1 })
      expect(payload.failures).to.deep.equal([
        {
          id: libraryItem.id,
          title: 'Metadata Failure Book',
          reason: 'Failed to save metadata file: disk unavailable'
        }
      ])
      const updatedBook = await Database.bookModel.findByPk(book.id)
      expect(updatedBook.language).to.equal('de')
    })

    it('batchUpdate completes 100 book metadata changes within five seconds', async () => {
      const library = await Database.libraryModel.create({ name: 'Performance Library', mediaType: 'book' })
      const folder = await Database.libraryFolderModel.create({ path: '/performance', libraryId: library.id })
      const requestBody = []
      const expandedItems = []

      for (let index = 0; index < 100; index++) {
        const book = await Database.bookModel.create({
          title: `Performance Book ${index}`,
          language: 'en',
          tags: [],
          narrators: [],
          genres: [],
          audioFiles: [],
          chapters: []
        })
        const libraryItem = await Database.libraryItemModel.create({
          libraryFiles: [],
          mediaId: book.id,
          mediaType: 'book',
          libraryId: library.id,
          libraryFolderId: folder.id
        })
        requestBody.push({
          id: libraryItem.id,
          mediaPayload: {
            metadata: { language: 'zh' },
            tags: [`batch-tag-${index % 5}`]
          }
        })
      }

      const loadedItems = await Database.libraryItemModel.findAllExpandedWhere({ id: requestBody.map((entry) => entry.id) })
      for (const item of loadedItems) {
        item.saveMetadataFile = sinon.stub().resolves()
        expandedItems.push(item)
      }
      sinon.stub(Database.libraryItemModel, 'findAllExpandedWhere').resolves(expandedItems)

      const fakeRes = { status: sinon.stub().returnsThis(), json: sinon.spy(), sendStatus: sinon.spy() }
      const fakeReq = {
        user: {
          username: 'performance-user',
          canUpdate: true,
          checkCanAccessLibraryItem: () => true
        },
        body: requestBody
      }

      const startedAt = Date.now()
      await LibraryItemController.batchUpdate.bind(apiRouter)(fakeReq, fakeRes)
      const elapsedMilliseconds = Date.now() - startedAt

      expect(fakeRes.json.firstCall.args[0]).to.include({ success: true, updates: 100 })
      expect(elapsedMilliseconds).to.be.below(5000)
      expect(await Database.bookModel.count({ where: { language: 'zh' } })).to.equal(100)
    })

    it('batchDelete returns 403 for a library item the user cannot access', async () => {
      const fakeRes = { sendStatus: sinon.spy() }
      const fakeReq = {
        query: {},
        user: userLimitedToLib1(),
        body: { libraryItemIds: [itemLib2Id] }
      }
      await LibraryItemController.batchDelete.bind(apiRouter)(fakeReq, fakeRes)
      expect(fakeRes.sendStatus.calledWith(403)).to.be.true
    })
  })
})
