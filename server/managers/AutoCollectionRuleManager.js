const crypto = require('crypto')
const { QueryTypes } = require('sequelize')

const Database = require('../Database')
const Logger = require('../Logger')
const SocketAuthority = require('../SocketAuthority')

const INSERT_CHUNK_SIZE = 500
const DELETE_CHUNK_SIZE = 500

class AutoCollectionRuleValidationError extends Error {
  constructor(message) {
    super(message)
    this.name = 'AutoCollectionRuleValidationError'
    this.statusCode = 400
  }
}

class AutoCollectionRuleNotFoundError extends Error {
  constructor(message) {
    super(message)
    this.name = 'AutoCollectionRuleNotFoundError'
    this.statusCode = 404
  }
}

const FIELD_ALIASES = {
  author: 'author',
  authors: 'author',
  authorName: 'author',
  series: 'series',
  seriesName: 'series',
  tag: 'tag',
  tags: 'tag',
  language: 'language',
  lang: 'language',
  title: 'title',
  bookTitle: 'title',
  genre: 'genre',
  genres: 'genre',
  narrator: 'narrator',
  narrators: 'narrator',
  explicit: 'explicit'
}

const OPERATOR_ALIASES = {
  is: 'equals',
  eq: 'equals',
  equal: 'equals',
  equals: 'equals',
  exact: 'equals',
  '=': 'equals',
  '==': 'equals',
  ne: 'notEquals',
  '!=': 'notEquals',
  '<>': 'notEquals',
  not: 'notEquals',
  notequal: 'notEquals',
  not_equals: 'notEquals',
  like: 'contains',
  contains: 'contains',
  includes: 'contains',
  has: 'contains',
  substring: 'contains',
  startswith: 'startsWith',
  starts_with: 'startsWith',
  beginswith: 'startsWith',
  endswith: 'endsWith',
  ends_with: 'endsWith',
  in: 'in',
  any: 'in',
  notin: 'notIn',
  not_in: 'notIn',
  'not in': 'notIn'
}

const DEFAULT_OPERATORS = {
  author: 'equals',
  series: 'equals',
  tag: 'equals',
  language: 'equals',
  title: 'contains',
  genre: 'contains',
  narrator: 'contains',
  explicit: 'equals'
}

const RELATION_FIELDS = {
  author: {
    through: 'bookAuthors',
    throughColumn: 'bookId',
    target: 'authors',
    joinColumn: 'authorId',
    column: 'name'
  },
  series: {
    through: 'bookSeries',
    throughColumn: 'bookId',
    target: 'series',
    joinColumn: 'seriesId',
    column: 'name'
  }
}

const JSON_ARRAY_FIELDS = new Set(['tag', 'genre', 'narrator'])

const JSON_COLUMNS = {
  tag: 'tags',
  genre: 'genres',
  narrator: 'narrators'
}

function normalizeOperator(operator) {
  const normalized = String(operator || '').trim().toLowerCase().replace(/[\s_-]+/g, '')
  return OPERATOR_ALIASES[normalized] || OPERATOR_ALIASES[String(operator || '').trim().toLowerCase()] || normalized
}

function toBooleanValue(value) {
  if (typeof value === 'boolean') return value
  if (value === null || value === undefined) return null
  const normalized = String(value).trim().toLowerCase()
  if (['true', '1', 'yes', 'is'].includes(normalized)) return true
  if (['false', '0', 'no', 'not'].includes(normalized)) return false
  return null
}

function toValueArray(value) {
  if (Array.isArray(value)) return value
  if (value === undefined || value === null) return []
  return [value]
}

function escapeLikePattern(value) {
  return String(value).replace(/[\\%_]/g, (match) => `\\${match}`)
}

function chunkArray(items, size) {
  const chunks = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

class AutoCollectionRuleManager {
  constructor() {
    /** @type {Map<string, Promise<void>>} */
    this.queues = new Map()
  }

  /**
   * Validate and normalize the public rule condition shape.
   *
   * @param {Object|Array} input
   * @returns {{combinator:'and'|'or', filters:Array<Object>}}
   */
  static normalizeConditions(input) {
    if (input === null || input === undefined) {
      throw new AutoCollectionRuleValidationError('Rule conditions are required')
    }

    let combinator = 'and'
    let rawFilters = null

    if (Array.isArray(input)) {
      rawFilters = input
    } else if (typeof input === 'object') {
      combinator = input.combinator === 'or' || input.logic === 'or' ? 'or' : 'and'
      rawFilters = input.filters || input.rules || input.conditions || input.all || null
    }

    if (!Array.isArray(rawFilters)) {
      throw new AutoCollectionRuleValidationError('Rule conditions must contain a filters array')
    }

    const filters = rawFilters.map((filter, index) => AutoCollectionRuleManager.normalizeFilter(filter, index))
    return { combinator, filters }
  }

  /**
   * @param {Object} filter
   * @param {number} index
   */
  static normalizeFilter(filter, index) {
    if (!filter || typeof filter !== 'object') {
      throw new AutoCollectionRuleValidationError(`Condition #${index + 1} must be an object`)
    }

    const rawField = String(filter.field || filter.type || filter.key || '').trim().toLowerCase()
    const field = FIELD_ALIASES[rawField]
    if (!field) {
      throw new AutoCollectionRuleValidationError(`Unsupported condition field "${rawField || 'unknown'}"`)
    }

    if (field === 'explicit') {
      const explicitValue = toBooleanValue(filter.value ?? filter.values ?? filter.term)
      if (explicitValue === null) {
        throw new AutoCollectionRuleValidationError(`Condition #${index + 1} requires a boolean explicit value`)
      }
      const operator = normalizeOperator(filter.operator || filter.match || 'equals')
      return {
        field,
        operator: operator === 'notEquals' || operator === 'notIn' || operator === 'notContains' ? 'notEquals' : 'equals',
        value: explicitValue
      }
    }

    const operator = normalizeOperator(filter.operator || filter.match || filter.matchType || DEFAULT_OPERATORS[field])
    const rawValues = toValueArray(filter.value ?? filter.values ?? filter.term)
    const values = rawValues
      .map((value) => (typeof value === 'string' ? value.trim() : value))
      .filter((value) => value !== null && value !== undefined && value !== '')
      .map((value) => String(value))

    if (!values.length) {
      throw new AutoCollectionRuleValidationError(`Condition #${index + 1} requires a value`)
    }

    const supportedOperators = ['equals', 'notEquals', 'contains', 'notContains', 'startsWith', 'endsWith', 'in', 'notIn']
    if (!supportedOperators.includes(operator)) {
      throw new AutoCollectionRuleValidationError(`Unsupported operator "${operator}" for field "${field}"`)
    }

    const value = values.length === 1 ? values[0] : values
    return { field, operator, value }
  }

  /**
   * Build a parameterized SQLite query that returns matching book ids.
   * The query only selects ids and uses EXISTS so recomputation stays bounded by
   * the database result set rather than loading expanded book objects.
   *
   * @param {{combinator?:string, filters:Array<Object>}|Array<Object>} conditions
   * @param {string} libraryId
   * @param {string[]} [bookIds]
   * @returns {{sql:string, replacements:Record<string, any>}}
   */
  static buildMatchingQuery(conditions, libraryId, bookIds = []) {
    const normalized = conditions?.filters ? conditions : AutoCollectionRuleManager.normalizeConditions(conditions)
    /** @type {Record<string, any>} */
    const replacements = { libraryId }
    let parameterIndex = 0

    const addParameter = (value) => {
      const key = `p${parameterIndex++}`
      replacements[key] = value
      return `:${key}`
    }

    const scopeClause = `EXISTS (
      SELECT 1 FROM libraryItems AS li
      WHERE li.mediaId = b.id
        AND li.mediaType = 'book'
        AND li.libraryId = :libraryId
    )`

    const filterClauses = normalized.filters.map((filter) =>
      AutoCollectionRuleManager.buildFilterClause(filter, addParameter)
    )
    const combinator = normalized.combinator === 'or' ? ' OR ' : ' AND '
    const whereParts = [scopeClause]
    if (filterClauses.length) {
      whereParts.push(`(${filterClauses.join(combinator)})`)
    }

    const scopedBookIds = [...new Set((bookIds || []).filter((id) => typeof id === 'string' && id))]
    if (scopedBookIds.length) {
      whereParts.push(`b.id IN (${scopedBookIds.map(addParameter).join(', ')})`)
    }

    const sql = `
      SELECT b.id AS bookId
      FROM books AS b
      WHERE ${whereParts.join(' AND ')}
      ORDER BY b.createdAt ASC, b.id ASC
    `

    return { sql, replacements }
  }

  /**
   * @param {Object} filter
   * @param {(value:any)=>string} addParameter
   * @returns {string}
   */
  static buildFilterClause(filter, addParameter) {
    const values = toValueArray(filter.value)

    if (filter.field === 'explicit') {
      const expected = filter.value === true || filter.value === 1 || filter.value === '1' ? 1 : 0
      const comparison = filter.operator === 'notEquals' ? '!=' : '='
      return `b.explicit ${comparison} ${addParameter(expected)}`
    }

    if (RELATION_FIELDS[filter.field]) {
      const relation = RELATION_FIELDS[filter.field]
      const column = `r.${relation.column}`
      const match = AutoCollectionRuleManager.buildColumnMatch(column, filter.operator, values, addParameter)
      return `EXISTS (
        SELECT 1
        FROM ${relation.through} AS j
        INNER JOIN ${relation.target} AS r ON r.id = j.${relation.joinColumn}
        WHERE j.${relation.throughColumn} = b.id
          AND r.libraryId = :libraryId
          AND ${match}
      )`
    }

    if (JSON_ARRAY_FIELDS.has(filter.field)) {
      const columnName = JSON_COLUMNS[filter.field] || filter.field
      const match = AutoCollectionRuleManager.buildColumnMatch('je.value', filter.operator, values, addParameter)
      return `EXISTS (
        SELECT 1
        FROM json_each(COALESCE(b.${columnName}, '[]')) AS je
        WHERE ${match}
      )`
    }

    if (filter.field === 'language' || filter.field === 'title') {
      return AutoCollectionRuleManager.buildColumnMatch(`b.${filter.field}`, filter.operator, values, addParameter)
    }

    throw new AutoCollectionRuleValidationError(`Unsupported condition field "${filter.field}"`)
  }

  /**
   * Build a predicate for one column and one or more normalized values.
   *
   * @param {string} column
   * @param {string} operator
   * @param {string[]} values
   * @param {(value:any)=>string} addParameter
   * @returns {string}
   */
  static buildColumnMatch(column, operator, values, addParameter) {
    const placeholders = values.map(addParameter)

    if (operator === 'in') {
      return `${column} COLLATE NOCASE IN (${placeholders.join(', ')})`
    }
    if (operator === 'notIn') {
      return `${column} COLLATE NOCASE NOT IN (${placeholders.join(', ')})`
    }
    if (operator === 'equals') {
      if (placeholders.length === 1) return `${column} COLLATE NOCASE = ${placeholders[0]}`
      return `${column} COLLATE NOCASE IN (${placeholders.join(', ')})`
    }
    if (operator === 'notEquals') {
      if (placeholders.length === 1) return `${column} COLLATE NOCASE != ${placeholders[0]}`
      return `${column} COLLATE NOCASE NOT IN (${placeholders.join(', ')})`
    }

    const likePatterns = {
      contains: (value) => `%${escapeLikePattern(value)}%`,
      startsWith: (value) => `${escapeLikePattern(value)}%`,
      endsWith: (value) => `%${escapeLikePattern(value)}`
    }
    const patternBuilder = likePatterns[operator]
    if (!patternBuilder) {
      throw new AutoCollectionRuleValidationError(`Unsupported operator "${operator}"`)
    }

    const predicates = values.map((value) => {
      const patternPlaceholder = addParameter(patternBuilder(value))
      return `LOWER(${column}) LIKE LOWER(${patternPlaceholder}) ESCAPE '\\'`
    })

    if (operator === 'notContains') {
      return `NOT (${predicates.join(' OR ')})`
    }
    return predicates.length === 1 ? predicates[0] : `(${predicates.join(' OR ')})`
  }

  /**
   * Serialize tasks that touch the same rule or collection. SQLite also has the
   * unique pair index as the final duplicate guard.
   *
   * @param {string} key
   * @param {() => Promise<any>} task
   * @returns {Promise<any>}
   */
  enqueue(key, task) {
    const previous = this.queues.get(key) || Promise.resolve()
    const current = previous.then(() => task())
    const tail = current.catch(() => undefined)
    this.queues.set(key, tail)
    tail.finally(() => {
      if (this.queues.get(key) === tail) this.queues.delete(key)
    })
    return current
  }

  enqueueRule(ruleId, task) {
    return this.enqueue(`rule:${ruleId}`, task)
  }

  enqueueCollection(collectionId, task) {
    return this.enqueue(`collection:${collectionId}`, task)
  }

  /**
   * @param {Object} data
   * @returns {Promise<{rule:Object, reconciliation:Object|null}>}
   */
  async createRule(data) {
    const name = String(data?.name || '').trim()
    if (!name) throw new AutoCollectionRuleValidationError('Rule name is required')
    if (!data?.collectionId) throw new AutoCollectionRuleValidationError('collectionId is required')

    const collection = await Database.collectionModel.findByPk(data.collectionId)
    if (!collection) throw new AutoCollectionRuleNotFoundError('Collection not found')

    const conditions = AutoCollectionRuleManager.normalizeConditions(data.conditions)
    const mode = data.mode === 'addOnly' ? 'addOnly' : 'sync'
    const enabled = data.enabled !== false

    const rule = await Database.collectionRuleModel.create({
      name,
      collectionId: collection.id,
      libraryId: collection.libraryId,
      enabled,
      mode,
      conditions,
      version: 1,
      lastMatchCount: 0
    })

    const reconciliation = await this.enqueueRule(rule.id, () => this.reconcileRule(rule.id))
    return { rule: rule.toOldJSON(), reconciliation }
  }

  /**
   * @param {string} ruleId
   * @param {Object} patch
   */
  async updateRule(ruleId, patch) {
    return this.enqueueRule(ruleId, async () => {
      const rule = await Database.collectionRuleModel.findByPk(ruleId)
      if (!rule) throw new AutoCollectionRuleNotFoundError('Collection rule not found')

      /** @type {Record<string, any>} */
      const payload = {}
      let selectorChanged = false

      if (patch.name !== undefined) {
        const name = String(patch.name || '').trim()
        if (!name) throw new AutoCollectionRuleValidationError('Rule name is required')
        if (name !== rule.name) payload.name = name
      }
      if (patch.conditions !== undefined) {
        payload.conditions = AutoCollectionRuleManager.normalizeConditions(patch.conditions)
        selectorChanged = true
      }
      if (patch.mode !== undefined) {
        if (!['sync', 'addOnly'].includes(patch.mode)) {
          throw new AutoCollectionRuleValidationError('mode must be "sync" or "addOnly"')
        }
        if (patch.mode !== rule.mode) {
          payload.mode = patch.mode
          selectorChanged = true
        }
      }
      if (patch.enabled !== undefined) {
        payload.enabled = !!patch.enabled
        selectorChanged = true
      }

      if (selectorChanged && (payload.conditions || payload.mode || patch.enabled !== undefined)) {
        payload.version = rule.version + 1
      }

      if (Object.keys(payload).length) await rule.update(payload)

      let reconciliation = null
      if (payload.conditions || payload.mode || payload.enabled !== undefined) {
        reconciliation = await this.reconcileRule(rule.id)
      }

      const updatedRule = await Database.collectionRuleModel.findByPk(ruleId)
      return { rule: updatedRule.toOldJSON(), reconciliation }
    })
  }

  /**
   * @param {string} ruleId
   */
  async deleteRule(ruleId) {
    return this.enqueueRule(ruleId, async () => {
      const rule = await Database.collectionRuleModel.findByPk(ruleId)
      if (!rule) throw new AutoCollectionRuleNotFoundError('Collection rule not found')

      await Database.sequelize.transaction(async (transaction) => {
        await Database.collectionRuleBookModel.destroy({ where: { ruleId }, transaction })
        await rule.destroy({ transaction })
      })

      return { id: ruleId, deleted: true }
    })
  }

  /**
   * Delete every rule attached to a collection that is being deleted.
   * Collection membership rows are removed by the existing collection cascade.
   *
   * @param {string} collectionId
   */
  async removeRulesForCollection(collectionId) {
    if (!collectionId) return { rules: 0 }
    const ruleIds = await Database.collectionRuleModel.findAll({
      where: { collectionId },
      attributes: ['id'],
      raw: true
    }).then((rows) => rows.map((row) => row.id))

    if (!ruleIds.length) return { rules: 0 }

    await Database.sequelize.transaction(async (transaction) => {
      await Database.collectionRuleBookModel.destroy({
        where: { collectionId },
        transaction
      })
      await Database.collectionRuleModel.destroy({
        where: { collectionId },
        transaction
      })
    })

    for (const ruleId of ruleIds) this.queues.delete(`rule:${ruleId}`)
    this.queues.delete(`collection:${collectionId}`)
    return { rules: ruleIds.length }
  }

  /**
   * Recompute one rule against every book in its library.
   * @param {string|Object} ruleOrId
   */
  async reconcileRule(ruleOrId) {
    const ruleId = typeof ruleOrId === 'string' ? ruleOrId : ruleOrId?.id
    if (!ruleId) throw new AutoCollectionRuleValidationError('Rule id is required')

    const existingRule = await Database.collectionRuleModel.findByPk(ruleId, { attributes: ['id', 'collectionId'] })
    if (!existingRule) return null

    return this.enqueueCollection(existingRule.collectionId, () => this.reconcileRuleWithinCollection(ruleId))
  }

  async reconcileRuleWithinCollection(ruleId) {
    const rule = await Database.collectionRuleModel.findByPk(ruleId)
    if (!rule) return null

    const startedAt = process.hrtime.bigint()
    if (!rule.enabled) {
      await rule.update({ lastReconciledAt: new Date() })
      return {
        ruleId: rule.id,
        collectionId: rule.collectionId,
        matched: 0,
        added: 0,
        removed: 0,
        elapsedMs: 0,
        skipped: true
      }
    }

    const matchingBookIds = await this.findMatchingBookIds(rule.conditions, rule.libraryId)
    const changes = await this.applyRuleMatches(rule, matchingBookIds, { full: true })
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000

    await Database.collectionRuleModel.update(
      {
        lastMatchCount: matchingBookIds.length,
        lastReconciledAt: new Date()
      },
      { where: { id: rule.id } }
    )

    const result = {
      ruleId: rule.id,
      collectionId: rule.collectionId,
      matched: matchingBookIds.length,
      added: changes.added,
      removed: changes.removed,
      elapsedMs: Math.round(elapsedMs * 100) / 100
    }

    Logger.info(
      `[AutoCollectionRule] Reconciled rule "${rule.name}" in ${result.elapsedMs}ms: ` +
        `${result.matched} matches, ${result.added} added, ${result.removed} removed`
    )
    this.emitRuleEvent('collection_rule_reconciled', result)
    return result
  }

  /**
   * Re-evaluate only books that were newly ingested or metadata-updated.
   * @param {string} ruleId
   * @param {string[]} bookIds
   */
  async syncBooksForRule(ruleId, bookIds) {
    const scopedBookIds = [...new Set((bookIds || []).filter((id) => typeof id === 'string' && id))]
    if (!scopedBookIds.length) return this.reconcileRule(ruleId)

    const rule = await Database.collectionRuleModel.findByPk(ruleId, { attributes: ['id', 'collectionId', 'enabled'] })
    if (!rule || !rule.enabled) return { ruleId, skipped: true, added: 0, removed: 0 }

    return this.enqueueCollection(rule.collectionId, async () => {
      const currentRule = await Database.collectionRuleModel.findByPk(ruleId)
      if (!currentRule || !currentRule.enabled) {
        return { ruleId, skipped: true, added: 0, removed: 0 }
      }

      const matchingBookIds = await this.findMatchingBookIds(currentRule.conditions, currentRule.libraryId, scopedBookIds)
      const changes = await this.applyRuleMatches(currentRule, matchingBookIds, {
        scopeBookIds: scopedBookIds,
        full: false
      })
      const result = {
        ruleId: currentRule.id,
        collectionId: currentRule.collectionId,
        matched: matchingBookIds.length,
        added: changes.added,
        removed: changes.removed,
        scope: scopedBookIds.length
      }
      if (changes.added || changes.removed) this.emitRuleEvent('collection_rule_book_changed', result)
      return result
    })
  }

  /**
   * Recompute all enabled rules in a library.
   * @param {string} libraryId
   */
  async reconcileLibrary(libraryId) {
    if (!libraryId) return { rules: 0, added: 0, removed: 0, errors: [] }
    const rules = await Database.collectionRuleModel.findAll({
      where: { libraryId, enabled: true },
      attributes: ['id']
    })

    const outcomes = await Promise.allSettled(rules.map((rule) => this.reconcileRule(rule.id)))
    return this.summarizeOutcomes(rules.length, outcomes)
  }

  async reconcileAllLibraries() {
    const libraries = await Database.libraryModel.findAll({ attributes: ['id'] })
    const summaries = await Promise.all(libraries.map((library) => this.reconcileLibrary(library.id)))
    return {
      libraries: libraries.length,
      rules: summaries.reduce((sum, item) => sum + item.rules, 0),
      added: summaries.reduce((sum, item) => sum + item.added, 0),
      removed: summaries.reduce((sum, item) => sum + item.removed, 0),
      errors: summaries.flatMap((item) => item.errors)
    }
  }

  /**
   * Sync one or more changed book ids across every enabled rule in a library.
   * @param {string} libraryId
   * @param {string[]} [bookIds]
   */
  async syncLibraryItems(libraryId, bookIds = []) {
    if (!libraryId) return { rules: 0, added: 0, removed: 0, errors: [] }
    const scopedBookIds = [...new Set((bookIds || []).filter((id) => typeof id === 'string' && id))]
    if (!scopedBookIds.length) return this.reconcileLibrary(libraryId)

    const rules = await Database.collectionRuleModel.findAll({
      where: { libraryId, enabled: true },
      attributes: ['id']
    })
    const outcomes = await Promise.allSettled(rules.map((rule) => this.syncBooksForRule(rule.id, scopedBookIds)))
    return this.summarizeOutcomes(rules.length, outcomes)
  }

  /**
   * Hook used by book ingestion and metadata update paths.
   * @param {Object} libraryItem
   */
  async handleLibraryItemChanged(libraryItem) {
    if (!libraryItem || libraryItem.mediaType !== 'book') return null
    const bookId = libraryItem.mediaId || libraryItem.media?.id
    if (!bookId || !libraryItem.libraryId) return null
    return this.syncLibraryItems(libraryItem.libraryId, [bookId])
  }

  /**
   * @param {Object} conditions
   * @param {string} libraryId
   * @param {string[]} [bookIds]
   * @returns {Promise<string[]>}
   */
  async findMatchingBookIds(conditions, libraryId, bookIds = []) {
    const { sql, replacements } = AutoCollectionRuleManager.buildMatchingQuery(conditions, libraryId, bookIds)
    const rows = await Database.sequelize.query(sql, {
      replacements,
      type: QueryTypes.SELECT
    })
    return rows.map((row) => row.bookId).filter(Boolean)
  }

  /**
   * Apply match snapshots and collection membership changes in one write transaction.
   * @param {Object} rule
   * @param {string[]} matchingBookIds
   * @param {{full?:boolean, scopeBookIds?:string[]}} [options]
   */
  async applyRuleMatches(rule, matchingBookIds, options = {}) {
    const reconcile = rule.mode === 'sync'
    const matchSet = new Set(matchingBookIds)

    return Database.sequelize.transaction(async (transaction) => {
      await this.upsertRuleBookSnapshots(rule, matchingBookIds, transaction)

      let removedSnapshots = 0
      if (reconcile) {
        const staleBookIds = await this.findStaleRuleBookIds(rule.id, matchSet, options.scopeBookIds || null, transaction)
        removedSnapshots = await this.deleteRuleBookSnapshots(rule.id, staleBookIds, transaction)
      }

      const added = await this.ensureCollectionBooksForMatches(rule, matchingBookIds, transaction)

      let removed = 0
      if (reconcile) {
        removed = await this.pruneUncoveredAutoCollectionBooks(rule.collectionId, transaction)
      }

      return { added, removed, removedSnapshots }
    })
  }

  /**
   * @param {Object} rule
   * @param {string[]} bookIds
   * @param {import('sequelize').Transaction} transaction
   */
  async upsertRuleBookSnapshots(rule, bookIds, transaction) {
    if (!bookIds.length) return

    for (const chunk of chunkArray(bookIds, INSERT_CHUNK_SIZE)) {
      const valueRows = []
      /** @type {Record<string, any>} */
      const replacements = {
        ruleId: rule.id,
        collectionId: rule.collectionId,
        ruleVersion: rule.version || 1
      }

      chunk.forEach((bookId, index) => {
        const idKey = `snapshotId${index}`
        const bookKey = `snapshotBook${index}`
        replacements[idKey] = crypto.randomUUID()
        replacements[bookKey] = bookId
        valueRows.push(`(:${idKey}, :ruleId, :collectionId, :${bookKey}, :ruleVersion, datetime('now'))`)
      })

      const sql = `
        INSERT INTO collectionRuleBooks
          ("id", "ruleId", "collectionId", "bookId", "ruleVersion", "createdAt")
        VALUES ${valueRows.join(', ')}
        ON CONFLICT ("ruleId", "bookId") DO UPDATE SET
          "collectionId" = EXCLUDED."collectionId",
          "ruleVersion" = EXCLUDED."ruleVersion"
      `
      await Database.sequelize.query(sql, { replacements, transaction })
    }
  }

  /**
   * @param {string} ruleId
   * @param {Set<string>} matchSet
   * @param {string[]|null} scopeBookIds
   * @param {import('sequelize').Transaction} transaction
   * @returns {Promise<string[]>}
   */
  async findStaleRuleBookIds(ruleId, matchSet, scopeBookIds, transaction) {
    const rows = await Database.sequelize.query(
      `SELECT "bookId" AS bookId FROM collectionRuleBooks WHERE "ruleId" = :ruleId`,
      { replacements: { ruleId }, transaction, type: QueryTypes.SELECT }
    )
    const scopeSet = scopeBookIds ? new Set(scopeBookIds) : null
    return rows
      .map((row) => row.bookId)
      .filter((bookId) => (!scopeSet || scopeSet.has(bookId)) && !matchSet.has(bookId))
  }

  /**
   * @param {string} ruleId
   * @param {string[]} bookIds
   * @param {import('sequelize').Transaction} transaction
   */
  async deleteRuleBookSnapshots(ruleId, bookIds, transaction) {
    let deleted = 0
    for (const chunk of chunkArray(bookIds, DELETE_CHUNK_SIZE)) {
      /** @type {Record<string, any>} */
      const replacements = { ruleId }
      const placeholders = chunk.map((bookId, index) => {
        const key = `deleteBook${index}`
        replacements[key] = bookId
        return `:${key}`
      })
      const result = await Database.sequelize.query(
        `DELETE FROM collectionRuleBooks WHERE "ruleId" = :ruleId AND "bookId" IN (${placeholders.join(', ')})`,
        { replacements, transaction }
      )
      deleted += Array.isArray(result?.[1]?.changes) ? result[1].changes : chunk.length
    }
    return deleted
  }

  /**
   * Insert collection memberships for matches that do not already have a link.
   * Existing manual links are never overwritten with rule provenance.
   *
   * @param {Object} rule
   * @param {string[]} matchingBookIds
   * @param {import('sequelize').Transaction} transaction
   * @returns {Promise<number>}
   */
  async ensureCollectionBooksForMatches(rule, matchingBookIds, transaction) {
    if (!matchingBookIds.length) return 0

    const existingRows = await Database.sequelize.query(
      `SELECT "bookId" AS bookId FROM collectionBooks WHERE "collectionId" = :collectionId`,
      { replacements: { collectionId: rule.collectionId }, transaction, type: QueryTypes.SELECT }
    )
    const existingBookIds = new Set(existingRows.map((row) => row.bookId))
    const missingBookIds = matchingBookIds.filter((bookId) => !existingBookIds.has(bookId))
    if (!missingBookIds.length) return 0

    const maxOrderRows = await Database.sequelize.query(
      `SELECT MAX("order") AS maxOrder FROM collectionBooks WHERE "collectionId" = :collectionId`,
      { replacements: { collectionId: rule.collectionId }, transaction, type: QueryTypes.SELECT }
    )
    let nextOrder = Number(maxOrderRows[0]?.maxOrder || 0) + 1

    for (const chunk of chunkArray(missingBookIds, INSERT_CHUNK_SIZE)) {
      const valueRows = []
      /** @type {Record<string, any>} */
      const replacements = {
        collectionId: rule.collectionId,
        ruleId: rule.id,
        ruleVersion: rule.version || 1
      }

      chunk.forEach((bookId, index) => {
        const idKey = `collectionBookId${nextOrder + index}`
        const bookKey = `collectionBookBook${nextOrder + index}`
        const orderKey = `collectionBookOrder${nextOrder + index}`
        replacements[idKey] = crypto.randomUUID()
        replacements[bookKey] = bookId
        replacements[orderKey] = nextOrder + index
        valueRows.push(
          `(:${idKey}, :${orderKey}, 'auto', :ruleId, :ruleVersion, :collectionId, :${bookKey}, datetime('now'))`
        )
      })
      nextOrder += chunk.length

      const sql = `
        INSERT OR IGNORE INTO collectionBooks
          ("id", "order", "source", "ruleId", "ruleVersion", "collectionId", "bookId", "createdAt")
        VALUES ${valueRows.join(', ')}
      `
      await Database.sequelize.query(sql, { replacements, transaction })
    }

    return missingBookIds.length
  }

  /**
   * Remove auto-created collection links that no longer have any current rule match snapshot.
   * Manual links are always preserved.
   *
   * @param {string} collectionId
   * @param {import('sequelize').Transaction} transaction
   * @returns {Promise<number>}
   */
  async pruneUncoveredAutoCollectionBooks(collectionId, transaction) {
    const uncoveredRows = await Database.sequelize.query(
      `
        SELECT cb."id" AS id
        FROM collectionBooks AS cb
        WHERE cb."collectionId" = :collectionId
          AND cb."source" = 'auto'
          AND NOT EXISTS (
            SELECT 1
            FROM collectionRuleBooks AS crb
            WHERE crb."collectionId" = cb."collectionId"
              AND crb."bookId" = cb."bookId"
          )
      `,
      { replacements: { collectionId }, transaction, type: QueryTypes.SELECT }
    )
    const ids = uncoveredRows.map((row) => row.id)

    for (const chunk of chunkArray(ids, DELETE_CHUNK_SIZE)) {
      /** @type {Record<string, any>} */
      const replacements = { collectionId }
      const placeholders = chunk.map((id, index) => {
        const key = `pruneId${index}`
        replacements[key] = id
        return `:${key}`
      })
      await Database.sequelize.query(
        `DELETE FROM collectionBooks WHERE "collectionId" = :collectionId AND "id" IN (${placeholders.join(', ')})`,
        { replacements, transaction }
      )
    }
    return ids.length
  }

  /**
   * @param {number} ruleCount
   * @param {PromiseSettledResult<any>[]} outcomes
   */
  summarizeOutcomes(ruleCount, outcomes) {
    const summaries = outcomes
      .filter((outcome) => outcome.status === 'fulfilled' && outcome.value)
      .map((outcome) => outcome.value)
    const errors = outcomes
      .filter((outcome) => outcome.status === 'rejected')
      .map((outcome) => (outcome.reason?.message || String(outcome.reason)))

    return {
      rules: ruleCount,
      added: summaries.reduce((sum, item) => sum + (Number(item.added) || 0), 0),
      removed: summaries.reduce((sum, item) => sum + (Number(item.removed) || 0), 0),
      matched: summaries.reduce((sum, item) => sum + (Number(item.matched) || 0), 0),
      errors
    }
  }

  /**
   * @param {string} event
   * @param {Object} payload
   */
  emitRuleEvent(event, payload) {
    try {
      SocketAuthority.emitter(event, payload)
    } catch (error) {
      Logger.debug(`[AutoCollectionRule] Socket event "${event}" failed: ${error.message}`)
    }
  }
}

module.exports = new AutoCollectionRuleManager()
module.exports.AutoCollectionRuleManager = AutoCollectionRuleManager
module.exports.AutoCollectionRuleValidationError = AutoCollectionRuleValidationError
module.exports.AutoCollectionRuleNotFoundError = AutoCollectionRuleNotFoundError
