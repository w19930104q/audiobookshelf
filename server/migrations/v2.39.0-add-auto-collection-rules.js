const { Sequelize } = require('sequelize')

/**
 * @typedef MigrationContext
 * @property {import('sequelize').QueryInterface} queryInterface
 * @property {import('../Logger')} logger
 */

const migrationVersion = '2.39.0'
const migrationName = `${migrationVersion}-add-auto-collection-rules`
const loggerPrefix = `[${migrationVersion} migration]`

const collectionRulesTable = 'collectionRules'
const collectionRuleBooksTable = 'collectionRuleBooks'
const collectionBooksTable = 'collectionBooks'
const uniqueCollectionBookIndex = 'unique_collection_book_pair'

/**
 * Add automatic collection rules, rule match snapshots, and the unique
 * collection/book constraint that makes concurrent membership inserts idempotent.
 *
 * @param {{context: MigrationContext}} options
 * @returns {Promise<void>}
 */
async function up({ context: { queryInterface, logger } }) {
  const sequelize = queryInterface.sequelize

  logger.info(`${loggerPrefix} UPGRADE BEGIN: ${migrationName}`)

  if (!(await queryInterface.tableExists(collectionRulesTable))) {
    logger.info(`${loggerPrefix} creating table ${collectionRulesTable}`)
    await queryInterface.createTable(collectionRulesTable, {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        defaultValue: Sequelize.UUIDV4
      },
      name: { type: Sequelize.STRING, allowNull: false },
      collectionId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'collections', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE'
      },
      libraryId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'libraries', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE'
      },
      enabled: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      mode: { type: Sequelize.STRING, allowNull: false, defaultValue: 'sync' },
      conditions: { type: Sequelize.JSON, allowNull: false },
      version: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 1 },
      lastMatchCount: { type: Sequelize.INTEGER, allowNull: true },
      lastReconciledAt: { type: Sequelize.DATE, allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false },
      updatedAt: { type: Sequelize.DATE, allowNull: false }
    })

    await sequelize.query(`CREATE INDEX IF NOT EXISTS collectionRules_collectionId ON ${collectionRulesTable} ("collectionId")`)
    await sequelize.query(
      `CREATE INDEX IF NOT EXISTS collectionRules_libraryId_enabled ON ${collectionRulesTable} ("libraryId", "enabled")`
    )
  } else {
    logger.info(`${loggerPrefix} table ${collectionRulesTable} already exists`)
  }

  if (!(await queryInterface.tableExists(collectionRuleBooksTable))) {
    logger.info(`${loggerPrefix} creating table ${collectionRuleBooksTable}`)
    await queryInterface.createTable(collectionRuleBooksTable, {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        defaultValue: Sequelize.UUIDV4
      },
      ruleId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: collectionRulesTable, key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE'
      },
      collectionId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'collections', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE'
      },
      bookId: {
        type: Sequelize.UUID,
        allowNull: false,
        references: { model: 'books', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE'
      },
      ruleVersion: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 1 },
      createdAt: { type: Sequelize.DATE, allowNull: false }
    })

    await sequelize.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS unique_collection_rule_book ON ${collectionRuleBooksTable} ("ruleId", "bookId")`
    )
    await sequelize.query(
      `CREATE INDEX IF NOT EXISTS collectionRuleBooks_collection_book ON ${collectionRuleBooksTable} ("collectionId", "bookId")`
    )
    await sequelize.query(`CREATE INDEX IF NOT EXISTS collectionRuleBooks_ruleId ON ${collectionRuleBooksTable} ("ruleId")`)
  } else {
    logger.info(`${loggerPrefix} table ${collectionRuleBooksTable} already exists`)
  }

  const collectionBookColumns = await queryInterface.describeTable(collectionBooksTable)
  if (!collectionBookColumns.source) {
    await queryInterface.addColumn(collectionBooksTable, 'source', {
      type: Sequelize.STRING,
      allowNull: false,
      defaultValue: 'manual'
    })
  }
  if (!collectionBookColumns.ruleId) {
    await queryInterface.addColumn(collectionBooksTable, 'ruleId', { type: Sequelize.UUID, allowNull: true })
  }
  if (!collectionBookColumns.ruleVersion) {
    await queryInterface.addColumn(collectionBooksTable, 'ruleVersion', { type: Sequelize.INTEGER, allowNull: true })
  }
  await sequelize.query(`CREATE INDEX IF NOT EXISTS collectionBooks_ruleId ON ${collectionBooksTable} ("ruleId")`)

  // Repair historical duplicates before adding the database-level unique constraint.
  await sequelize.query(`
    DELETE FROM ${collectionBooksTable}
    WHERE id NOT IN (
      SELECT MIN(id)
      FROM ${collectionBooksTable}
      GROUP BY "collectionId", "bookId"
    )
  `)

  await sequelize.query(
    `CREATE UNIQUE INDEX IF NOT EXISTS ${uniqueCollectionBookIndex} ON ${collectionBooksTable} ("collectionId", "bookId")`
  )

  logger.info(`${loggerPrefix} UPGRADE END: ${migrationName}`)
}

/**
 * @param {{context: MigrationContext}} options
 * @returns {Promise<void>}
 */
async function down({ context: { queryInterface, logger } }) {
  logger.info(`${loggerPrefix} DOWNGRADE BEGIN: ${migrationName}`)

  await queryInterface.sequelize.query(`DROP TABLE IF EXISTS ${collectionRuleBooksTable}`)
  await queryInterface.sequelize.query(`DROP TABLE IF EXISTS ${collectionRulesTable}`)
  await queryInterface.sequelize.query(`DROP INDEX IF EXISTS ${uniqueCollectionBookIndex}`)

  const columns = await queryInterface.describeTable(collectionBooksTable)
  if (columns.ruleVersion) await queryInterface.removeColumn(collectionBooksTable, 'ruleVersion')
  if (columns.ruleId) await queryInterface.removeColumn(collectionBooksTable, 'ruleId')
  if (columns.source) await queryInterface.removeColumn(collectionBooksTable, 'source')

  logger.info(`${loggerPrefix} DOWNGRADE END: ${migrationName}`)
}

module.exports = { up, down }
