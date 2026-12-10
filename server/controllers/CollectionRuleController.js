const Logger = require('../Logger')
const Database = require('../Database')
const AutoCollectionRuleManager = require('../managers/AutoCollectionRuleManager')

/**
 * @typedef RequestUserObject
 * @property {import('../models/User')} user
 *
 * @typedef RequestWithUser extends import('express').Request
 * @property {import('../models/User')} user
 * @property {import('../models/CollectionRule')} [collectionRule]
 * @property {import('../models/Collection')} [collection]
 */

class CollectionRuleController {
  constructor() {}

  /**
   * POST: /api/collection-rules
   * @param {RequestWithUser} req
   * @param {import('express').Response} res
   */
  async create(req, res) {
    try {
      const body = req.body || {}
      if (!body.collectionId) return res.status(400).send('collectionId is required')

      const collection = await Database.collectionModel.findByPk(body.collectionId)
      if (!collection) return res.status(404).send('Collection not found')
      if (!req.user.checkCanAccessLibrary(collection.libraryId)) return res.sendStatus(404)
      if (!req.user.canUpdate) return res.sendStatus(403)

      const result = await AutoCollectionRuleManager.createRule(body)
      res.status(201).json(result)
    } catch (error) {
      this.handleError(res, error)
    }
  }

  /**
   * POST: /api/collections/:id/rules
   * @param {RequestWithUser} req
   * @param {import('express').Response} res
   */
  async createForCollection(req, res) {
    try {
      const result = await AutoCollectionRuleManager.createRule({
        ...(req.body || {}),
        collectionId: req.collection.id
      })
      res.status(201).json(result)
    } catch (error) {
      this.handleError(res, error)
    }
  }

  /**
   * GET: /api/collection-rules
   * @param {RequestWithUser} req
   * @param {import('express').Response} res
   */
  async findAll(req, res) {
    try {
      const where = {}
      if (req.query.collectionId) where.collectionId = String(req.query.collectionId)
      if (req.query.libraryId) where.libraryId = String(req.query.libraryId)

      if (where.collectionId) {
        const collection = await Database.collectionModel.findByPk(where.collectionId, { attributes: ['id', 'libraryId'] })
        if (!collection) return res.status(404).send('Collection not found')
        if (!req.user.checkCanAccessLibrary(collection.libraryId)) return res.sendStatus(404)
      }
      if (where.libraryId && !req.user.checkCanAccessLibrary(where.libraryId)) return res.sendStatus(404)

      const rules = await Database.collectionRuleModel.findAll({
        where,
        include: [
          {
            model: Database.collectionModel,
            attributes: ['id', 'name', 'libraryId']
          }
        ],
        order: [['createdAt', 'DESC']]
      })

      const accessibleRules = rules
        .filter((rule) => req.user.checkCanAccessLibrary(rule.libraryId))
        .map((rule) => ({
          ...rule.toOldJSON(),
          collection: rule.collection ? { id: rule.collection.id, name: rule.collection.name } : null
        }))

      res.json({ rules: accessibleRules })
    } catch (error) {
      this.handleError(res, error)
    }
  }

  /**
   * GET: /api/collections/:id/rules
   * @param {RequestWithUser} req
   * @param {import('express').Response} res
   */
  async findForCollection(req, res) {
    try {
      const rules = await Database.collectionRuleModel.findAll({
        where: { collectionId: req.collection.id },
        order: [['createdAt', 'ASC']]
      })
      res.json({ rules: rules.map((rule) => rule.toOldJSON()) })
    } catch (error) {
      this.handleError(res, error)
    }
  }

  /**
   * GET: /api/collection-rules/:ruleId
   * @param {RequestWithUser} req
   * @param {import('express').Response} res
   */
  async findOne(req, res) {
    res.json({ rule: req.collectionRule.toOldJSON() })
  }

  /**
   * PATCH: /api/collection-rules/:ruleId
   * @param {RequestWithUser} req
   * @param {import('express').Response} res
   */
  async update(req, res) {
    try {
      const result = await AutoCollectionRuleManager.updateRule(req.collectionRule.id, req.body || {})
      res.json(result)
    } catch (error) {
      this.handleError(res, error)
    }
  }

  /**
   * DELETE: /api/collection-rules/:ruleId
   * @param {RequestWithUser} req
   * @param {import('express').Response} res
   */
  async delete(req, res) {
    try {
      const result = await AutoCollectionRuleManager.deleteRule(req.collectionRule.id)
      res.json(result)
    } catch (error) {
      this.handleError(res, error)
    }
  }

  /**
   * POST: /api/collection-rules/:ruleId/recompute
   * @param {RequestWithUser} req
   * @param {import('express').Response} res
   */
  async recompute(req, res) {
    try {
      const reconciliation = await AutoCollectionRuleManager.reconcileRule(req.collectionRule.id)
      res.json({ rule: req.collectionRule.toOldJSON(), reconciliation })
    } catch (error) {
      this.handleError(res, error)
    }
  }

  /**
   * POST: /api/collection-rules/preview
   * @param {RequestWithUser} req
   * @param {import('express').Response} res
   */
  async preview(req, res) {
    try {
      const body = req.body || {}
      let libraryId = body.libraryId

      if (body.collectionId) {
        const collection = await Database.collectionModel.findByPk(body.collectionId, {
          attributes: ['id', 'libraryId']
        })
        if (!collection) return res.status(404).send('Collection not found')
        if (!req.user.checkCanAccessLibrary(collection.libraryId)) return res.sendStatus(404)
        libraryId = collection.libraryId
      }

      if (!libraryId) return res.status(400).send('libraryId or collectionId is required')
      if (!req.user.checkCanAccessLibrary(libraryId)) return res.sendStatus(404)

      const RuleClass = AutoCollectionRuleManager.AutoCollectionRuleManager
      const conditions = RuleClass.normalizeConditions(body.conditions)
      const bookIds = await AutoCollectionRuleManager.findMatchingBookIds(conditions, libraryId)

      res.json({
        count: bookIds.length,
        bookIds: bookIds.slice(0, 100),
        truncated: bookIds.length > 100
      })
    } catch (error) {
      this.handleError(res, error)
    }
  }

  /**
   * Load a rule and enforce library access and update permission.
   * @param {RequestWithUser} req
   * @param {import('express').Response} res
   * @param {Function} next
   */
  async middleware(req, res, next) {
    const ruleId = req.params.ruleId
    if (!ruleId) return next()

    const rule = await Database.collectionRuleModel.findByPk(ruleId)
    if (!rule) return res.status(404).send('Collection rule not found')
    if (!req.user.checkCanAccessLibrary(rule.libraryId)) {
      Logger.warn(`[CollectionRuleController] User "${req.user?.username}" attempted to access rule ${ruleId} in inaccessible library ${rule.libraryId}`)
      return res.status(404).send('Collection rule not found')
    }

    if (['POST', 'PATCH', 'DELETE'].includes(req.method) && !req.user.canUpdate) {
      Logger.warn(`[CollectionRuleController] User "${req.user.username}" attempted to modify collection rule without update permission`)
      return res.sendStatus(403)
    }

    req.collectionRule = rule
    next()
  }

  /**
   * @param {import('express').Response} res
   * @param {Error & {statusCode?:number}} error
   */
  handleError(res, error) {
    const statusCode = error.statusCode || (error.name === 'SequelizeUniqueConstraintError' ? 409 : 500)
    if (statusCode >= 500) {
      Logger.error('[CollectionRuleController] Request failed:', error)
      return res.status(statusCode).send('Failed to process collection rule')
    }
    res.status(statusCode).send(error.message || 'Invalid collection rule request')
  }
}

module.exports = new CollectionRuleController()
