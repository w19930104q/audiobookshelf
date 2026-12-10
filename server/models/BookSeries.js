const { DataTypes, Model } = require('sequelize')

class BookSeries extends Model {
  constructor(values, options) {
    super(values, options)

    /** @type {UUIDV4} */
    this.id
    /** @type {string} */
    this.sequence
    /** @type {number|null} Manual position within the series. Null means metadata sequence order is used. */
    this.manualOrder
    /** @type {UUIDV4} */
    this.bookId
    /** @type {UUIDV4} */
    this.seriesId
    /** @type {Date} */
    this.createdAt
  }

  static removeByIds(seriesId = null, bookId = null) {
    const where = {}
    if (seriesId) where.seriesId = seriesId
    if (bookId) where.bookId = bookId
    return this.destroy({
      where
    })
  }

  /**
   * Initialize model
   * @param {import('../Database').sequelize} sequelize
   */
  static init(sequelize) {
    super.init(
      {
        id: {
          type: DataTypes.UUID,
          defaultValue: DataTypes.UUIDV4,
          primaryKey: true
        },
        sequence: DataTypes.STRING,
        manualOrder: {
          type: DataTypes.INTEGER,
          allowNull: true
        }
      },
      {
        sequelize,
        modelName: 'bookSeries',
        timestamps: true,
        updatedAt: false,
        indexes: [
          {
            name: 'bookSeries_seriesId',
            fields: ['seriesId']
          },
          {
            name: 'book_series_series_book',
            fields: ['seriesId', 'bookId']
          },
          {
            name: 'bookSeries_seriesId_manualOrder',
            fields: ['seriesId', 'manualOrder']
          }
        ]
      }
    )

    // New links are appended after an existing manual order. Links created before the first
    // manual reorder stay null so metadata sequence ordering remains the default.
    this.addHook('beforeCreate', async (bookSeries, options) => {
      if (bookSeries.manualOrder !== null && bookSeries.manualOrder !== undefined) return
      const maxManualOrder = await this.max('manualOrder', {
        where: { seriesId: bookSeries.seriesId },
        transaction: options?.transaction
      })
      if (Number.isInteger(maxManualOrder)) {
        bookSeries.manualOrder = maxManualOrder + 1
      }
    })

    // Super Many-to-Many
    // ref: https://sequelize.org/docs/v6/advanced-association-concepts/advanced-many-to-many/#the-best-of-both-worlds-the-super-many-to-many-relationship
    const { book, series } = sequelize.models
    book.belongsToMany(series, { through: BookSeries })
    series.belongsToMany(book, { through: BookSeries })

    book.hasMany(BookSeries, {
      onDelete: 'CASCADE'
    })
    BookSeries.belongsTo(book)

    series.hasMany(BookSeries, {
      onDelete: 'CASCADE'
    })
    BookSeries.belongsTo(series)
  }
}

module.exports = BookSeries
