const { DataTypes, Model } = require('sequelize')

/**
 * @typedef CollectionRuleConditionFilter
 * @property {string} field
 * @property {string} operator
 * @property {string|string[]|boolean|number} value
 *
 * @typedef CollectionRuleConditions
 * @property {'and'|'or'} [combinator]
 * @property {CollectionRuleConditionFilter[]} filters
 */

class CollectionRule extends Model {
  constructor(values, options) {
    super(values, options)

    /** @type {UUIDV4} */
    this.id
    /** @type {string} */
    this.name
    /** @type {UUIDV4} */
    this.collectionId
    /** @type {UUIDV4} */
    this.libraryId
    /** @type {boolean} */
    this.enabled
    /** @type {'sync'|'addOnly'} */
    this.mode
    /** @type {CollectionRuleConditions} */
    this.conditions
    /** @type {number} */
    this.version
    /** @type {number|null} */
    this.lastMatchCount
    /** @type {Date|null} */
    this.lastReconciledAt
    /** @type {Date} */
    this.createdAt
    /** @type {Date} */
    this.updatedAt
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
        name: {
          type: DataTypes.STRING,
          allowNull: false
        },
        collectionId: {
          type: DataTypes.UUID,
          allowNull: false
        },
        libraryId: {
          type: DataTypes.UUID,
          allowNull: false
        },
        enabled: {
          type: DataTypes.BOOLEAN,
          allowNull: false,
          defaultValue: true
        },
        mode: {
          type: DataTypes.STRING,
          allowNull: false,
          defaultValue: 'sync',
          validate: {
            isIn: [['sync', 'addOnly']]
          }
        },
        conditions: {
          type: DataTypes.JSON,
          allowNull: false
        },
        version: {
          type: DataTypes.INTEGER,
          allowNull: false,
          defaultValue: 1
        },
        lastMatchCount: DataTypes.INTEGER,
        lastReconciledAt: DataTypes.DATE
      },
      {
        sequelize,
        modelName: 'collectionRule',
        indexes: [
          {
            name: 'collectionRules_collectionId',
            fields: ['collectionId']
          },
          {
            name: 'collectionRules_libraryId_enabled',
            fields: ['libraryId', 'enabled']
          }
        ]
      }
    )

    const { collection, library } = sequelize.models

    collection.hasMany(CollectionRule, {
      foreignKey: 'collectionId',
      onDelete: 'CASCADE'
    })
    CollectionRule.belongsTo(collection, {
      foreignKey: 'collectionId'
    })

    library.hasMany(CollectionRule, {
      foreignKey: 'libraryId',
      onDelete: 'CASCADE'
    })
    CollectionRule.belongsTo(library, {
      foreignKey: 'libraryId'
    })

  }

  toOldJSON() {
    return {
      id: this.id,
      name: this.name,
      collectionId: this.collectionId,
      libraryId: this.libraryId,
      enabled: this.enabled,
      mode: this.mode,
      conditions: this.conditions || { combinator: 'and', filters: [] },
      version: this.version,
      lastMatchCount: this.lastMatchCount || 0,
      lastReconciledAt: this.lastReconciledAt ? new Date(this.lastReconciledAt).toISOString() : null,
      createdAt: this.createdAt ? new Date(this.createdAt).toISOString() : null,
      updatedAt: this.updatedAt ? new Date(this.updatedAt).toISOString() : null
    }
  }
}

module.exports = CollectionRule
