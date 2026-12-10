const { DataTypes, Model } = require('sequelize')

class CollectionRuleBook extends Model {
  constructor(values, options) {
    super(values, options)

    /** @type {UUIDV4} */
    this.id
    /** @type {UUIDV4} */
    this.ruleId
    /** @type {UUIDV4} */
    this.collectionId
    /** @type {UUIDV4} */
    this.bookId
    /** @type {number} */
    this.ruleVersion
    /** @type {Date} */
    this.createdAt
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
        ruleId: {
          type: DataTypes.UUID,
          allowNull: false
        },
        collectionId: {
          type: DataTypes.UUID,
          allowNull: false
        },
        bookId: {
          type: DataTypes.UUID,
          allowNull: false
        },
        ruleVersion: {
          type: DataTypes.INTEGER,
          allowNull: false,
          defaultValue: 1
        }
      },
      {
        sequelize,
        modelName: 'collectionRuleBook',
        timestamps: true,
        updatedAt: false,
        indexes: [
          {
            name: 'unique_collection_rule_book',
            unique: true,
            fields: ['ruleId', 'bookId']
          },
          {
            name: 'collectionRuleBooks_collection_book',
            fields: ['collectionId', 'bookId']
          },
          {
            name: 'collectionRuleBooks_ruleId',
            fields: ['ruleId']
          }
        ]
      }
    )

    const { collectionRule, collection } = sequelize.models

    collectionRule.hasMany(CollectionRuleBook, {
      foreignKey: 'ruleId',
      onDelete: 'CASCADE'
    })
    CollectionRuleBook.belongsTo(collectionRule, {
      foreignKey: 'ruleId'
    })

    collection.hasMany(CollectionRuleBook, {
      foreignKey: 'collectionId',
      onDelete: 'CASCADE'
    })
    CollectionRuleBook.belongsTo(collection, {
      foreignKey: 'collectionId'
    })
  }
}

module.exports = CollectionRuleBook
