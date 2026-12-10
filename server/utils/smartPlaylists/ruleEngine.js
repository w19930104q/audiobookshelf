const DAY_MS = 24 * 60 * 60 * 1000
const RULE_VERSION = 1

const FIELD_DEFS = {
  author: { list: true, operators: ['isAny', 'isNone', 'containsAll'] },
  series: { list: true, operators: ['isAny', 'isNone', 'containsAll'] },
  tag: { list: true, operators: ['containsAny', 'containsNone', 'containsAll'] },
  genre: { list: true, operators: ['containsAny', 'containsNone', 'containsAll'] },
  title: { list: false, operators: ['contains', 'notContains', 'equals'] },
  addedAt: { list: false, operators: ['withinLastDays', 'after', 'before', 'between'] },
  duration: { list: false, operators: ['gte', 'lte', 'between'] },
  progress: { list: false, operators: ['status', 'gte', 'lte', 'between'] }
}

const SORT_FIELDS = ['addedAt', 'title', 'duration', 'author', 'series', 'progress', 'progressUpdatedAt']
const COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

class SmartPlaylistRuleError extends Error {
  constructor(message) {
    super(message)
    this.name = 'SmartPlaylistRuleError'
  }
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function toText(value) {
  if (value === null || value === undefined) return ''
  return String(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
}

function toTimeMs(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number' && Number.isFinite(value)) return value > 1e12 ? value : value * 1000
  if (value instanceof Date) return value.getTime()
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? null : parsed
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

function asStringValues(value) {
  const values = Array.isArray(value) ? value : [value]
  return [...new Set(values.map((item) => (typeof item === 'string' || typeof item === 'number' ? String(item).trim() : '')).filter(Boolean))]
}

function defaultOperatorForField(field) {
  if (field === 'author' || field === 'series') return 'isAny'
  if (field === 'tag' || field === 'genre') return 'containsAny'
  if (field === 'title') return 'contains'
  if (field === 'addedAt') return 'withinLastDays'
  if (field === 'duration') return 'gte'
  return 'status'
}

function normalizeBounds(condition) {
  const min = toFiniteNumber(condition.min ?? condition.from)
  const max = toFiniteNumber(condition.max ?? condition.to)
  if (min === null || max === null) {
    throw new SmartPlaylistRuleError('A range condition requires numeric min and max values')
  }
  if (min < 0 || max < 0) throw new SmartPlaylistRuleError('Range values cannot be negative')
  if (min > max) throw new SmartPlaylistRuleError('Range min cannot be greater than max')
  return { min, max }
}

function normalizeCondition(rawCondition, index) {
  if (!isPlainObject(rawCondition)) {
    throw new SmartPlaylistRuleError(`Condition #${index + 1} must be an object`)
  }

  const field = String(rawCondition.field || '').trim()
  const fieldDefinition = FIELD_DEFS[field]
  if (!fieldDefinition) {
    throw new SmartPlaylistRuleError(`Unsupported smart playlist condition field "${field}"`)
  }

  let operator = String(rawCondition.operator || defaultOperatorForField(field)).trim()
  const operatorAliases = {
    is: 'isAny',
    in: 'isAny',
    includes: 'containsAny',
    containsAnyValue: 'containsAny',
    notIn: 'isNone',
    notIncludes: 'containsNone',
    lastDays: 'withinLastDays',
    withinDays: 'withinLastDays',
    unfinished: 'unfinished',
    finished: 'finished',
    inProgress: 'in-progress',
    notStarted: 'not-started'
  }
  operator = operatorAliases[operator] || operator

  if (field === 'progress' && ['unfinished', 'finished', 'in-progress', 'not-started', 'started'].includes(operator)) {
    return {
      id: typeof rawCondition.id === 'string' ? rawCondition.id : `condition_${index + 1}`,
      field,
      operator: 'status',
      value: operator
    }
  }

  if (!fieldDefinition.operators.includes(operator)) {
    throw new SmartPlaylistRuleError(`Operator "${operator}" is not supported for field "${field}"`)
  }

  const condition = {
    id: typeof rawCondition.id === 'string' && rawCondition.id.trim() ? rawCondition.id.trim() : `condition_${index + 1}`,
    field,
    operator
  }

  if (field === 'author' || field === 'series' || field === 'tag' || field === 'genre') {
    const values = asStringValues(rawCondition.values ?? rawCondition.value)
    if (!values.length) throw new SmartPlaylistRuleError(`Condition "${field}" requires at least one value`)
    condition.values = values
    return condition
  }

  if (field === 'title') {
    if (operator === 'between') throw new SmartPlaylistRuleError('Title does not support range conditions')
    const value = typeof rawCondition.value === 'string' ? rawCondition.value.trim() : asStringValues(rawCondition.values)[0] || ''
    if (!value) throw new SmartPlaylistRuleError('Title condition requires a value')
    condition.value = value
    return condition
  }

  if (field === 'addedAt') {
    if (operator === 'withinLastDays') {
      const days = toFiniteNumber(rawCondition.value ?? rawCondition.days)
      if (days === null || days <= 0 || days > 36500) {
        throw new SmartPlaylistRuleError('addedAt withinLastDays requires a positive number of days')
      }
      condition.value = days
      return condition
    }
    if (operator === 'after' || operator === 'before') {
      const time = toTimeMs(rawCondition.value)
      if (time === null) throw new SmartPlaylistRuleError(`addedAt ${operator} requires a date or timestamp`)
      condition.value = time
      return condition
    }
    const bounds = normalizeBounds(rawCondition)
    condition.min = toTimeMs(bounds.min)
    condition.max = toTimeMs(bounds.max)
    if (condition.min === null || condition.max === null) throw new SmartPlaylistRuleError('addedAt between requires valid dates')
    return condition
  }

  if (field === 'duration') {
    if (operator === 'between') {
      const bounds = normalizeBounds(rawCondition)
      condition.min = bounds.min
      condition.max = bounds.max
      return condition
    }
    const value = toFiniteNumber(rawCondition.value)
    if (value === null || value < 0) throw new SmartPlaylistRuleError('Duration condition requires a non-negative number of seconds')
    condition.value = value
    return condition
  }

  if (operator === 'status') {
    const status = String(rawCondition.value || rawCondition.status || 'unfinished').trim()
    if (!['not-started', 'in-progress', 'unfinished', 'finished', 'started'].includes(status)) {
      throw new SmartPlaylistRuleError(`Invalid progress status "${status}"`)
    }
    condition.value = status
    return condition
  }
  if (operator === 'between') {
    const bounds = normalizeBounds(rawCondition)
    condition.min = clamp01(bounds.min > 1 ? bounds.min / 100 : bounds.min)
    condition.max = clamp01(bounds.max > 1 ? bounds.max / 100 : bounds.max)
    return condition
  }
  const value = toFiniteNumber(rawCondition.value)
  if (value === null || value < 0 || value > 100) throw new SmartPlaylistRuleError('Progress condition requires a value between 0 and 1 (or 0 and 100)')
  condition.value = clamp01(value > 1 ? value / 100 : value)
  return condition
}

function normalizeSort(rawSort) {
  let field
  let direction
  if (!rawSort) return { field: 'addedAt', direction: 'desc' }

  if (typeof rawSort === 'string') {
    const [rawField, rawDirection] = rawSort.split(':')
    field = rawField
    direction = rawDirection
  } else if (isPlainObject(rawSort)) {
    field = rawSort.field || rawSort.sortBy || rawSort.key
    direction = rawSort.direction || rawSort.order || rawSort.orderDirection
  } else {
    throw new SmartPlaylistRuleError('Sort configuration must be a string or object')
  }

  if (field === 'createdAt') field = 'addedAt'
  if (!SORT_FIELDS.includes(field)) throw new SmartPlaylistRuleError(`Unsupported smart playlist sort field "${field}"`)

  const hasExplicitDirection = String(direction || '').trim().length > 0
  direction = String(direction || '').toLowerCase() === 'asc' ? 'asc' : 'desc'
  if (!hasExplicitDirection && ['title', 'author', 'series'].includes(field)) direction = 'asc'
  return { field, direction }
}

function normalizeSmartConfig(input) {
  if (!isPlainObject(input)) throw new SmartPlaylistRuleError('Smart playlist configuration must be an object')
  const rawConditions = input.conditions ?? input.rules ?? input.filters
  if (!Array.isArray(rawConditions) || rawConditions.length === 0) {
    throw new SmartPlaylistRuleError('Smart playlist requires at least one condition')
  }
  const match = input.match === 'any' || input.logic === 'or' || input.operator === 'or' ? 'any' : 'all'
  const conditions = rawConditions.map((condition, index) => normalizeCondition(condition, index))
  const sort = normalizeSort(input.sort || input.orderBy)
  return {
    version: RULE_VERSION,
    match,
    conditions,
    sort
  }
}

function parseJsonArray(value) {
  if (Array.isArray(value)) return value
  if (typeof value !== 'string' || !value.trim()) return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function getProgressState(progress) {
  if (!progress) {
    return { status: 'not-started', ratio: 0, updatedAt: 0, finishedAt: null }
  }
  const duration = toFiniteNumber(progress.duration) || 0
  const currentTime = toFiniteNumber(progress.currentTime) || 0
  const storedRatio = clamp01(toFiniteNumber(progress.progress) ?? 0)
  const audioRatio = duration > 0 ? clamp01(currentTime / duration) : storedRatio
  const ebookRatio = clamp01(toFiniteNumber(progress.ebookProgress) ?? 0)
  const ratio = Math.max(audioRatio, ebookRatio)
  const started = !!progress.isFinished || currentTime > 0 || ratio > 0.001 || (toFiniteNumber(progress.ebookProgress) || 0) > 0
  const status = progress.isFinished ? 'finished' : started ? 'in-progress' : 'not-started'
  return {
    status,
    ratio,
    updatedAt: toTimeMs(progress.updatedAt) || 0,
    finishedAt: toTimeMs(progress.finishedAt)
  }
}

function matchesListCondition(candidate, condition) {
  const collection =
    condition.field === 'author'
      ? candidate.authors || []
      : condition.field === 'series'
        ? candidate.series || []
        : candidate[condition.field === 'tag' ? 'tags' : 'genres'] || []
  const haystack = collection.flatMap((item) => {
    if (typeof item === 'string') return [toText(item)]
    return [item.id, item.name].filter(Boolean).map(toText)
  })
  const wanted = condition.values.map(toText)
  const intersection = wanted.some((value) => haystack.includes(value))

  if (condition.operator === 'isNone' || condition.operator === 'containsNone') return !intersection
  if (condition.operator === 'containsAll') return wanted.every((value) => haystack.includes(value))
  return intersection
}

function matchesCondition(candidate, condition, progressMap) {
  const progress = progressMap?.get(candidate.bookId) || null

  switch (condition.field) {
    case 'author':
    case 'series':
    case 'tag':
    case 'genre':
      return matchesListCondition(candidate, condition)

    case 'title': {
      const title = toText(candidate.title)
      const wanted = toText(condition.value)
      if (condition.operator === 'equals') return title === wanted
      const contains = title.includes(wanted)
      return condition.operator === 'notContains' ? !contains : contains
    }

    case 'addedAt': {
      const addedAt = candidate.addedAt || 0
      if (condition.operator === 'withinLastDays') {
        const cutoff = Date.now() - condition.value * DAY_MS
        return addedAt >= cutoff
      }
      if (condition.operator === 'after') return addedAt >= condition.value
      if (condition.operator === 'before') return addedAt <= condition.value
      return addedAt >= condition.min && addedAt <= condition.max
    }

    case 'duration': {
      const duration = toFiniteNumber(candidate.duration) || 0
      if (condition.operator === 'gte') return duration >= condition.value
      if (condition.operator === 'lte') return duration <= condition.value
      return duration >= condition.min && duration <= condition.max
    }

    case 'progress': {
      const state = getProgressState(progress)
      if (condition.operator === 'status') {
        if (condition.value === 'unfinished') return state.status !== 'finished'
        if (condition.value === 'started') return state.status !== 'not-started'
        return state.status === condition.value
      }
      if (condition.operator === 'gte') return state.ratio >= condition.value
      if (condition.operator === 'lte') return state.ratio <= condition.value
      return state.ratio >= condition.min && state.ratio <= condition.max
    }

    default:
      return false
  }
}

function getSortValue(candidate, field, progressMap) {
  switch (field) {
    case 'title':
      return candidate.title || ''
    case 'duration':
      return toFiniteNumber(candidate.duration) || 0
    case 'author':
      return (candidate.authors || []).map((author) => author.name || '').join(', ')
    case 'series':
      return (candidate.series || [])
        .map((series) => `${series.name || ''} ${series.sequence || ''}`.trim())
        .join(', ')
    case 'progress':
      return getProgressState(progressMap?.get(candidate.bookId) || null).ratio
    case 'progressUpdatedAt':
      return getProgressState(progressMap?.get(candidate.bookId) || null).updatedAt
    case 'addedAt':
    default:
      return candidate.addedAt || 0
  }
}

function compareSortValues(left, right) {
  if (left === null || left === undefined || left === '') return 1
  if (right === null || right === undefined || right === '') return -1
  if (typeof left === 'number' && typeof right === 'number') return left - right
  return COLLATOR.compare(String(left), String(right))
}

function sortCandidates(candidates, sort, progressMap) {
  const directionMultiplier = sort.direction === 'asc' ? 1 : -1
  return [...candidates].sort((left, right) => {
    const comparison = compareSortValues(getSortValue(left, sort.field, progressMap), getSortValue(right, sort.field, progressMap))
    if (comparison !== 0) return comparison * directionMultiplier
    return String(left.bookId).localeCompare(String(right.bookId))
  })
}

function evaluateSmartConfig(config, candidates, progressMap = new Map(), now = Date.now()) {
  const normalized = normalizeSmartConfig(config)
  const originalNow = Date.now
  Date.now = () => now
  try {
    const matching = candidates.filter((candidate) => {
      const results = normalized.conditions.map((condition) => matchesCondition(candidate, condition, progressMap))
      return normalized.match === 'any' ? results.some(Boolean) : results.every(Boolean)
    })
    return sortCandidates(matching, normalized.sort, progressMap)
  } finally {
    Date.now = originalNow
  }
}

module.exports = {
  DAY_MS,
  RULE_VERSION,
  SmartPlaylistRuleError,
  normalizeSmartConfig,
  normalizeCondition,
  evaluateSmartConfig,
  getProgressState,
  parseJsonArray,
  toTimeMs
}
