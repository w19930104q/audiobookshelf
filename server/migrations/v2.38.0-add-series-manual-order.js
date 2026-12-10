const { Sequelize } = require('sequelize')

/**
 * @typedef MigrationContext
 * @property {import('sequelize').QueryInterface} queryInterface - a Sequelize QueryInterface object.
 * @property {import('../Logger')} logger - a Logger object.
 *
 * @typedef MigrationOptions
 * @property {MigrationContext} context - an object containing the migration context.
 */

const migrationVersion = '2.38.0'
const migrationName = `${migrationVersion}-add-series-manual-order`
const loggerPrefix = `[${migrationVersion} migration]`

const bookSeriesTable = 'bookSeries'
const seriesTable = 'series'
const manualOrderIndex = 'bookSeries_seriesId_manualOrder'
const appendOrderTrigger = 'set_bookSeries_manualOrder_on_insert'

/**
 * Adds persistent manual ordering to series-book relationships.
 *
 * `bookSeries.manualOrder` is nullable. Null means the existing metadata sequence order is used.
 * The first manual reorder assigns dense positions to every book in the series. New links are
 * appended after the current maximum manual position once a manual order exists.
 *
 * @param {MigrationOptions} options
 * @returns {Promise<void>}
 */
async function up({ context: { queryInterface, logger } }) {
  logger.info(`${loggerPrefix} UPGRADE BEGIN: ${migrationName}`)

  const seriesDescription = await queryInterface.describeTable(seriesTable)
  if (!seriesDescription.manualOrderVersion) {
    logger.info(`${loggerPrefix} adding manualOrderVersion column to ${seriesTable} table`)
    await queryInterface.addColumn(seriesTable, 'manualOrderVersion', {
      type: Sequelize.INTEGER,
      allowNull: false,
      defaultValue: 0
    })
  }

  const bookSeriesDescription = await queryInterface.describeTable(bookSeriesTable)
  if (!bookSeriesDescription.manualOrder) {
    logger.info(`${loggerPrefix} adding manualOrder column to ${bookSeriesTable} table`)
    await queryInterface.addColumn(bookSeriesTable, 'manualOrder', {
      type: Sequelize.INTEGER,
      allowNull: true
    })
  }

  const [indexRows] = await queryInterface.sequelize.query(
    `SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'index' AND name = '${manualOrderIndex}'`
  )
  if (!Number(indexRows[0]?.count)) {
    logger.info(`${loggerPrefix} adding ${manualOrderIndex} index`)
    await queryInterface.addIndex(bookSeriesTable, ['seriesId', 'manualOrder'], {
      name: manualOrderIndex
    })
  }

  const [triggerRows] = await queryInterface.sequelize.query(
    `SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'trigger' AND name = '${appendOrderTrigger}'`
  )
  if (!Number(triggerRows[0]?.count)) {
    logger.info(`${loggerPrefix} adding ${appendOrderTrigger} trigger`)
    await queryInterface.sequelize.query(`
      CREATE TRIGGER ${appendOrderTrigger}
        AFTER INSERT ON ${bookSeriesTable}
        FOR EACH ROW
        WHEN NEW.manualOrder IS NULL
        BEGIN
          UPDATE ${bookSeriesTable}
            SET manualOrder = (
              SELECT COALESCE(MAX(manualOrder), 0) + 1
              FROM ${bookSeriesTable}
              WHERE seriesId = NEW.seriesId AND manualOrder IS NOT NULL
            )
          WHERE id = NEW.id
            AND EXISTS (
              SELECT 1
              FROM ${bookSeriesTable}
              WHERE seriesId = NEW.seriesId AND manualOrder IS NOT NULL
            );
        END;
    `)
  }

  logger.info(`${loggerPrefix} UPGRADE END: ${migrationName}`)
}

/**
 * @param {MigrationOptions} options
 * @returns {Promise<void>}
 */
async function down({ context: { queryInterface, logger } }) {
  logger.info(`${loggerPrefix} DOWNGRADE BEGIN: ${migrationName}`)

  await queryInterface.sequelize.query(`DROP TRIGGER IF EXISTS ${appendOrderTrigger}`)
  await queryInterface.removeIndex(bookSeriesTable, manualOrderIndex).catch(() => {})
  await queryInterface.removeColumn(bookSeriesTable, 'manualOrder')
  await queryInterface.removeColumn(seriesTable, 'manualOrderVersion')

  logger.info(`${loggerPrefix} DOWNGRADE END: ${migrationName}`)
}

module.exports = { up, down }
