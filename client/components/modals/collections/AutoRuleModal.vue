<template>
  <modals-modal v-model="show" name="collection-auto-rule" :width="900" :height="'unset'" :processing="loading || saving">
    <div class="p-5 w-full text-sm py-6 rounded-lg bg-bg shadow-lg border border-black-300 relative overflow-hidden" style="min-height: 420px; max-height: 82vh; overflow-y: auto">
      <div class="flex items-center flex-wrap gap-3 mb-2">
        <h2 class="text-2xl text-white m-0">Automatic collection rules</h2>
        <div class="grow" />
        <ui-btn small color="bg-primary" type="button" @click="startCreate">
          <span class="material-symbols text-lg align-middle mr-1">add</span>New rule
        </ui-btn>
      </div>
      <p class="text-gray-300 mb-5 max-w-3xl">
        Rules evaluate author, series, tags, language, title and other metadata. New books and metadata updates are matched automatically.
        Changing a rule recalculates every existing book; books added manually are never removed by a rule.
      </p>

      <div v-if="loading" class="py-10 flex justify-center">
        <ui-loading-indicator />
      </div>

      <template v-else>
        <div v-if="!rules.length" class="border border-dashed border-gray-600 rounded-lg p-6 text-center text-gray-300">
          No automatic rules yet. Create one to keep this collection in sync with matching books.
        </div>

        <div
          v-for="rule in rules"
          :key="rule.id"
          class="border border-gray-700 rounded-lg p-3 mb-3 bg-black/15"
        >
          <div class="flex items-start gap-3 flex-wrap">
            <div class="min-w-0 grow">
              <div class="flex items-center gap-2">
                <span class="font-semibold text-white truncate">{{ rule.name }}</span>
                <span
                  class="text-[11px] px-2 py-0.5 rounded-full"
                  :class="rule.enabled ? 'bg-success/20 text-success' : 'bg-gray-600/40 text-gray-300'"
                >
                  {{ rule.enabled ? 'Enabled' : 'Disabled' }}
                </span>
                <span class="text-[11px] px-2 py-0.5 rounded-full bg-primary/20 text-primary">
                  {{ rule.mode === 'addOnly' ? 'Add only' : 'Sync memberships' }}
                </span>
              </div>
              <div class="text-xs text-gray-400 mt-1 break-words">{{ describeConditions(rule.conditions) }}</div>
              <div class="text-xs text-gray-500 mt-1">
                {{ rule.lastMatchCount || 0 }} matches · version {{ rule.version }}
                <template v-if="rule.lastReconciledAt"> · last run {{ formatDate(rule.lastReconciledAt) }}</template>
              </div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <ui-btn small color="bg-primary" type="button" :loading="busyRuleId === rule.id" @click="recomputeRule(rule)">Recompute</ui-btn>
              <ui-btn small color="bg-gray-600" type="button" @click="editRule(rule)">Edit</ui-btn>
              <ui-btn small color="bg-error" type="button" @click="removeRule(rule)">Delete</ui-btn>
            </div>
          </div>
        </div>

        <form v-if="editing" class="border-t border-gray-700 pt-5 mt-5" @submit.prevent="saveRule">
          <h3 class="text-lg text-white mb-4">{{ editingId ? 'Edit rule' : 'New rule' }}</h3>

          <div class="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
            <ui-text-input-with-label v-model="draft.name" label="Rule name" placeholder="e.g. Foundation series in English" />
            <label class="block">
              <span class="px-1 text-sm font-semibold text-gray-300 block mb-1">Membership behavior</span>
              <select v-model="draft.mode" class="w-full rounded-md bg-bg border border-gray-600 text-white px-3 py-2 text-sm outline-none">
                <option value="sync">Sync: add matches and remove stale auto links</option>
                <option value="addOnly">Add only: keep previously added books</option>
              </select>
            </label>
            <label class="flex items-center gap-2 mt-6 text-sm text-gray-200 cursor-pointer">
              <input type="checkbox" v-model="draft.enabled" class="h-4 w-4 accent-green-500" />
              Rule enabled
            </label>
          </div>

          <div class="flex items-center gap-3 flex-wrap mb-3">
            <label class="flex items-center gap-2 text-sm text-gray-200">
              Conditions combine
              <select v-model="draft.combinator" class="rounded-md bg-bg border border-gray-600 text-white px-2 py-1.5 text-sm outline-none">
                <option value="and">AND (all conditions)</option>
                <option value="or">OR (any condition)</option>
              </select>
            </label>
            <ui-btn small color="bg-gray-600" type="button" @click="addFilter">
              <span class="material-symbols text-base align-middle mr-1">add</span>Add condition
            </ui-btn>
            <ui-btn small color="bg-primary" type="button" :loading="previewing" @click="previewMatches">Preview matches</ui-btn>
            <span v-if="previewCount !== null" class="text-sm text-success font-semibold">{{ previewCount }} matching books</span>
          </div>

          <div v-for="(filter, index) in draft.filters" :key="index" class="grid grid-cols-12 gap-2 items-center mb-2">
            <select v-model="filter.field" class="col-span-12 sm:col-span-3 rounded-md bg-bg border border-gray-600 text-white px-2 py-2 text-sm outline-none" @change="onFieldChange(filter)">
              <option v-for="field in fieldOptions" :key="field.value" :value="field.value">{{ field.label }}</option>
            </select>
            <select v-model="filter.operator" class="col-span-12 sm:col-span-3 rounded-md bg-bg border border-gray-600 text-white px-2 py-2 text-sm outline-none">
              <option v-for="operator in operatorOptions(filter.field)" :key="operator.value" :value="operator.value">{{ operator.label }}</option>
            </select>
            <input
              v-if="filter.field === 'explicit'"
              type="checkbox"
              v-model="filter.value"
              class="col-span-10 sm:col-span-5 h-5 w-5 accent-green-500 justify-self-start ml-2"
              aria-label="Explicit content"
            />
            <input
              v-else
              v-model="filter.value"
              class="col-span-10 sm:col-span-5 rounded-md bg-bg border border-gray-600 text-white px-3 py-2 text-sm outline-none"
              :placeholder="valuePlaceholder(filter)"
            />
            <button
              type="button"
              class="col-span-2 sm:col-span-1 h-9 rounded-md bg-error/80 hover:bg-error text-white flex items-center justify-center"
              aria-label="Remove condition"
              @click="removeFilter(index)"
            >
              <span class="material-symbols">close</span>
            </button>
          </div>
          <p class="text-xs text-gray-500 mb-4">
            For “in” / “not in”, separate values with commas. Author and series matching is case-insensitive; “contains” supports partial names and tags.
          </p>

          <div class="flex justify-end gap-2">
            <ui-btn color="bg-gray-600" type="button" @click="cancelEdit">Cancel</ui-btn>
            <ui-btn color="bg-success" type="submit" :loading="saving">Save and recalculate</ui-btn>
          </div>
        </form>
      </template>
    </div>
  </modals-modal>
</template>

<script>
const FIELD_OPTIONS = [
  { value: 'series', label: 'Series' },
  { value: 'author', label: 'Author' },
  { value: 'tag', label: 'Tag' },
  { value: 'language', label: 'Language' },
  { value: 'title', label: 'Title' },
  { value: 'genre', label: 'Genre' },
  { value: 'narrator', label: 'Narrator' },
  { value: 'explicit', label: 'Explicit content' }
]

const OPERATOR_OPTIONS = {
  explicit: [
    { value: 'equals', label: 'Is' },
    { value: 'notEquals', label: 'Is not' }
  ],
  default: [
    { value: 'equals', label: 'Equals (case-insensitive)' },
    { value: 'notEquals', label: 'Does not equal' },
    { value: 'contains', label: 'Contains' },
    { value: 'notContains', label: 'Does not contain' },
    { value: 'startsWith', label: 'Starts with' },
    { value: 'endsWith', label: 'Ends with' },
    { value: 'in', label: 'Is any of' },
    { value: 'notIn', label: 'Is none of' }
  ]
}

export default {
  name: 'CollectionsAutoRuleModal',
  props: {
    value: { type: Boolean, default: false },
    collectionId: { type: String, required: true }
  },
  data() {
    return {
      loading: false,
      saving: false,
      previewing: false,
      busyRuleId: null,
      rules: [],
      editing: false,
      editingId: null,
      previewCount: null,
      fieldOptions: FIELD_OPTIONS,
      draft: this.emptyDraft()
    }
  },
  computed: {
    show: {
      get() {
        return this.value
      },
      set(val) {
        this.$emit('input', val)
      }
    }
  },
  watch: {
    value(val) {
      if (val) {
        this.editing = false
        this.previewCount = null
        this.loadRules()
      }
    }
  },
  mounted() {
    this.$root.socket?.on('collection_rule_reconciled', this.onRuleReconciled)
  },
  beforeDestroy() {
    this.$root.socket?.off('collection_rule_reconciled', this.onRuleReconciled)
  },
  methods: {
    emptyFilter() {
      return { field: 'series', operator: 'equals', value: '' }
    },
    emptyDraft() {
      return {
        name: '',
        enabled: true,
        mode: 'sync',
        combinator: 'and',
        filters: [this.emptyFilter()]
      }
    },
    operatorOptions(field) {
      return OPERATOR_OPTIONS[field] || OPERATOR_OPTIONS.default
    },
    valuePlaceholder(filter) {
      if (['in', 'notIn'].includes(filter.operator)) return 'Comma-separated values'
      if (filter.field === 'language') return 'e.g. en or en-US'
      if (filter.field === 'tag') return 'e.g. Sci-Fi'
      return 'Value'
    },
    onFieldChange(filter) {
      const defaults = {
        author: 'equals',
        series: 'equals',
        tag: 'equals',
        language: 'equals',
        title: 'contains',
        genre: 'contains',
        narrator: 'contains',
        explicit: 'equals'
      }
      filter.operator = defaults[filter.field] || 'equals'
      filter.value = filter.field === 'explicit' ? true : ''
    },
    addFilter() {
      this.draft.filters.push(this.emptyFilter())
    },
    removeFilter(index) {
      this.draft.filters.splice(index, 1)
      if (!this.draft.filters.length) this.draft.filters.push(this.emptyFilter())
    },
    describeConditions(conditions) {
      if (!conditions || !Array.isArray(conditions.filters) || !conditions.filters.length) return 'All books in this library'
      const separator = conditions.combinator === 'or' ? ' OR ' : ' AND '
      return conditions.filters
        .map((filter) => {
          const values = Array.isArray(filter.value) ? filter.value.join(', ') : String(filter.value ?? '')
          return `${filter.field} ${filter.operator.replace('Equals', '=')} ${values}`
        })
        .join(separator)
    },
    formatDate(value) {
      try {
        return new Date(value).toLocaleString()
      } catch {
        return value
      }
    },
    async loadRules() {
      this.loading = true
      try {
        const response = await this.$axios.$get(`/api/collections/${this.collectionId}/rules`)
        this.rules = response.rules || []
      } catch (error) {
        console.error('Failed to load collection rules', error)
        this.$toast.error(this.errorMessage(error, 'Failed to load rules'))
      } finally {
        this.loading = false
      }
    },
    startCreate() {
      this.draft = this.emptyDraft()
      this.editingId = null
      this.editing = true
      this.previewCount = null
    },
    editRule(rule) {
      const conditions = rule.conditions || { combinator: 'and', filters: [] }
      this.draft = {
        name: rule.name || '',
        enabled: rule.enabled !== false,
        mode: rule.mode || 'sync',
        combinator: conditions.combinator || 'and',
        filters: (conditions.filters || []).map((filter) => ({
          field: filter.field,
          operator: filter.operator,
          value: Array.isArray(filter.value) ? filter.value.join(', ') : filter.value ?? ''
        }))
      }
      if (!this.draft.filters.length) this.draft.filters.push(this.emptyFilter())
      this.editingId = rule.id
      this.editing = true
      this.previewCount = null
    },
    cancelEdit() {
      this.editing = false
      this.editingId = null
      this.previewCount = null
    },
    buildPayload() {
      const name = this.draft.name.trim()
      if (!name) throw new Error('Rule name is required')
      const filters = this.draft.filters.map((filter) => {
        if (filter.field === 'explicit') return { field: 'explicit', operator: filter.operator, value: !!filter.value }
        const rawValue = typeof filter.value === 'string' ? filter.value.trim() : filter.value
        if (rawValue === '' || rawValue === null || rawValue === undefined) throw new Error('Every condition needs a value')
        let value = rawValue
        if (['in', 'notIn'].includes(filter.operator) && typeof rawValue === 'string') {
          value = rawValue.split(',').map((item) => item.trim()).filter(Boolean)
          if (!value.length) throw new Error('Every condition needs a value')
        }
        return { field: filter.field, operator: filter.operator, value }
      })
      return {
        name,
        enabled: this.draft.enabled,
        mode: this.draft.mode,
        conditions: { combinator: this.draft.combinator, filters }
      }
    },
    async saveRule() {
      let payload
      try {
        payload = this.buildPayload()
      } catch (error) {
        return this.$toast.error(error.message)
      }
      this.saving = true
      try {
        if (this.editingId) {
          await this.$axios.$patch(`/api/collection-rules/${this.editingId}`, payload)
        } else {
          await this.$axios.$post(`/api/collections/${this.collectionId}/rules`, payload)
        }
        this.$toast.success('Rule saved and existing books recalculated')
        this.cancelEdit()
        await this.loadRules()
        this.$emit('changed')
      } catch (error) {
        console.error('Failed to save collection rule', error)
        this.$toast.error(this.errorMessage(error, 'Failed to save rule'))
      } finally {
        this.saving = false
      }
    },
    async previewMatches() {
      let payload
      try {
        payload = this.buildPayload()
      } catch (error) {
        return this.$toast.error(error.message)
      }
      this.previewing = true
      try {
        const response = await this.$axios.$post('/api/collection-rules/preview', {
          collectionId: this.collectionId,
          conditions: payload.conditions
        })
        this.previewCount = response.count || 0
      } catch (error) {
        this.$toast.error(this.errorMessage(error, 'Preview failed'))
      } finally {
        this.previewing = false
      }
    },
    async recomputeRule(rule) {
      this.busyRuleId = rule.id
      try {
        const response = await this.$axios.$post(`/api/collection-rules/${rule.id}/recompute`)
        const result = response.reconciliation || {}
        this.$toast.success(
          `Recalculated ${result.matched || 0} matches: ${result.added || 0} added, ${result.removed || 0} removed in ${result.elapsedMs ?? 0}ms`
        )
        await this.loadRules()
        this.$emit('changed')
      } catch (error) {
        this.$toast.error(this.errorMessage(error, 'Recompute failed'))
      } finally {
        this.busyRuleId = null
      }
    },
    removeRule(rule) {
      this.$store.commit('globals/setConfirmPrompt', {
        message: `Delete rule "${rule.name}"? Books already added to this collection will remain in the collection.`,
        type: 'yesNo',
        callback: (confirmed) => {
          if (confirmed) this.deleteRule(rule)
        }
      })
    },
    async deleteRule(rule) {
      this.busyRuleId = rule.id
      try {
        await this.$axios.$delete(`/api/collection-rules/${rule.id}`)
        this.$toast.success('Rule deleted')
        if (this.editingId === rule.id) this.cancelEdit()
        await this.loadRules()
      } catch (error) {
        this.$toast.error(this.errorMessage(error, 'Delete failed'))
      } finally {
        this.busyRuleId = null
      }
    },
    onRuleReconciled(payload) {
      if (payload?.collectionId === this.collectionId) this.loadRules()
    },
    errorMessage(error, fallback) {
      const data = error?.response?.data
      if (typeof data === 'string' && data) return data
      return fallback
    }
  }
}
</script>
