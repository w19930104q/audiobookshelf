const { DataTypes, Model } = require('sequelize')

class CollectionBook extends Model {
  constructor(values, options) {
    super(values, options)

    /** @type {UUIDV4} */
    this.id
    /** @type {number} */
    this.order
    /** @type {UUIDV4} */
    this.bookId
    /** @type {UUIDV4} */
    this.collectionId
    /** @type {'manual'|'auto'} */
    this.source
    /** @type {UUIDV4|null} */
    this.ruleId
    /** @type {number|null} */
    this.ruleVersion
    /** @type {Date} */
    this.createdAt
  }

  static init(sequelize) {
    super.init(
      {
        id: {
          type: DataTypes.UUID,
          defaultValue: DataTypes.UUIDV4,
          primaryKey: true
        },
        order: DataTypes.INTEGER,
        source: {
          type: DataTypes.STRING,
          allowNull: false,
          defaultValue: 'manual'
        },
        ruleId: DataTypes.UUID,
        ruleVersion: DataTypes.INTEGER
      },
      {
        sequelize,
        timestamps: true,
        updatedAt: false,
        modelName: 'collectionBook',
        indexes: [
          {
            name: 'unique_collection_book_pair',
            unique: true,
            fields: ['collectionId', 'bookId']
          },
          {
            name: 'collectionBooks_ruleId',
            fields: ['ruleId']
          }
        ]
      }
    )

    // Super Many-to-Many
    // ref: https://sequelize.org/docs/v6/advanced-association-concepts/advanced-many-to-many/#the-best-of-both-worlds-the-super-many-to-many-relationship
    const { book, collection } = sequelize.models
    book.belongsToMany(collection, { through: CollectionBook })
    collection.belongsToMany(book, { through: CollectionBook })

    book.hasMany(CollectionBook, {
      onDelete: 'CASCADE'
    })
    CollectionBook.belongsTo(book)

    collection.hasMany(CollectionBook, {
      onDelete: 'CASCADE'
    })
    CollectionBook.belongsTo(collection)
  }
}

module.exports = CollectionBook
