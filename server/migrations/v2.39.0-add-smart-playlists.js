/**
 * @typedef MigrationContext
 * @property {import('sequelize').QueryInterface} queryInterface - a Sequelize QueryInterface object.
 * @property {import('../Logger')} logger - a Logger object.
 *
 * @typedef MigrationOptions
 * @property {MigrationContext} context - an object containing the migration context.
 */

const migrationVersion = '2.39.0'
const migrationName = `${migrationVersion}-add-smart-playlists`
const loggerPrefix = `[${migrationVersion} migration]`

const smartPlaylistColumns = [
  { name: 'smartConfig', type: 'JSON', allowNull: true },
  { name: 'smartRecomputedAt', type: 'DATE', allowNull: true },
  { name: 'smartStatus', type: 'STRING', allowNull: true },
  { name: 'smartError', type: 'TEXT', allowNull: true }
]

/**
 * Adds rule configuration and recompute status columns to playlists.
 *
 * @param {MigrationOptions} options
 * @returns {Promise<void>}
 */
async function up({ context: { queryInterface, logger } }) {
  logger.info(`${loggerPrefix} UPGRADE BEGIN: ${migrationName}`)

  if (!(await queryInterface.tableExists('playlists'))) {
    logger.info(`${loggerPrefix} playlists table does not exist; skipping column migration`)
    logger.info(`${loggerPrefix} UPGRADE END: ${migrationName}`)
    return
  }

  const tableDescription = await queryInterface.describeTable('playlists')
  for (const column of smartPlaylistColumns) {
    if (!tableDescription[column.name]) {
      logger.info(`${loggerPrefix} Adding ${column.name} column to playlists`)
      await queryInterface.addColumn('playlists', column.name, {
        type: queryInterface.sequelize.Sequelize.DataTypes[column.type],
        allowNull: column.allowNull
      })
    } else {
      logger.info(`${loggerPrefix} playlists.${column.name} column already exists`)
    }
  }

  await addIndexIfMissing(queryInterface, logger, 'playlists', 'playlists_library_smart', ['libraryId', 'smartStatus'])
  await addIndexIfMissing(queryInterface, logger, 'bookAuthors', 'bookAuthors_bookId', ['bookId'])
  await addIndexIfMissing(queryInterface, logger, 'bookSeries', 'bookSeries_bookId', ['bookId'])

  logger.info(`${loggerPrefix} UPGRADE END: ${migrationName}`)
}

/**
 * @param {MigrationOptions} options
 * @returns {Promise<void>}
 */
async function down({ context: { queryInterface, logger } }) {
  logger.info(`${loggerPrefix} DOWNGRADE BEGIN: ${migrationName}`)

  await removeIndexIfExists(queryInterface, logger, 'playlists', 'playlists_library_smart')
  await removeIndexIfExists(queryInterface, logger, 'bookAuthors', 'bookAuthors_bookId')
  await removeIndexIfExists(queryInterface, logger, 'bookSeries', 'bookSeries_bookId')

  if (await queryInterface.tableExists('playlists')) {
    for (const column of [...smartPlaylistColumns].reverse()) {
      const tableDescription = await queryInterface.describeTable('playlists')
      if (tableDescription[column.name]) {
        logger.info(`${loggerPrefix} Removing ${column.name} column from playlists`)
        await queryInterface.removeColumn('playlists', column.name)
      }
    }
  }

  logger.info(`${loggerPrefix} DOWNGRADE END: ${migrationName}`)
}

async function addIndexIfMissing(queryInterface, logger, table, name, fields) {
  const existingIndexes = await queryInterface.showIndex(table)
  if (existingIndexes.some((index) => index.name === name)) {
    logger.info(`${loggerPrefix} index ${name} already exists on ${table}`)
    return
  }
  logger.info(`${loggerPrefix} adding index ${name} on ${table}(${fields.join(', ')})`)
  await queryInterface.addIndex(table, fields, { name })
}

async function removeIndexIfExists(queryInterface, logger, table, name) {
  const existingIndexes = await queryInterface.showIndex(table)
  if (!existingIndexes.some((index) => index.name === name)) return
  logger.info(`${loggerPrefix} removing index ${name} from ${table}`)
  await queryInterface.removeIndex(table, name)
}

module.exports = { up, down }
