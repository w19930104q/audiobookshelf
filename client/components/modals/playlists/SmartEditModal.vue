<template>
  <modals-modal v-model="show" name="smart-playlist-edit" :width="780" height="unset" :processing="processing" persistent>
    <template #outer>
      <div class="absolute top-0 left-0 p-5 w-2/3 overflow-hidden pointer-events-none">
        <p class="text-3xl text-white truncate flex items-center">
          <span class="material-symbols text-yellow-300 mr-2">auto_awesome</span>
          {{ isEditing ? '编辑智能播放列表' : '新建智能播放列表' }}
        </p>
      </div>
    </template>

    <div class="w-full rounded-lg bg-bg box-shadow-md overflow-y-auto" style="max-height: 82vh">
      <form class="p-4 md:p-6" @submit.prevent="save">
        <ui-text-input-with-label v-model="form.name" label="名称" :placeholder="'例如：最近 30 天未听完的悬疑小说'" class="mb-3" />
        <ui-textarea-with-label v-model="form.description" label="描述" placeholder="可选" class="mb-4" />

        <div class="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
          <label class="text-sm">
            <span class="block px-1 pb-1 font-semibold">条件组合</span>
            <select v-model="form.match" class="w-full h-10 rounded-sm border border-gray-600 bg-primary px-2 text-sm">
              <option value="all">满足全部条件（AND）</option>
              <option value="any">满足任一条件（OR）</option>
            </select>
          </label>
          <label class="text-sm">
            <span class="block px-1 pb-1 font-semibold">排序字段</span>
            <select v-model="form.sortField" class="w-full h-10 rounded-sm border border-gray-600 bg-primary px-2 text-sm">
              <option value="addedAt">加入时间</option>
              <option value="title">书名</option>
              <option value="author">作者</option>
              <option value="series">系列</option>
              <option value="duration">时长</option>
              <option value="progress">阅读进度</option>
              <option value="progressUpdatedAt">进度更新时间</option>
            </select>
          </label>
          <label class="text-sm">
            <span class="block px-1 pb-1 font-semibold">排序方向</span>
            <select v-model="form.sortDirection" class="w-full h-10 rounded-sm border border-gray-600 bg-primary px-2 text-sm">
              <option value="desc">从新到旧 / 从大到小</option>
              <option value="asc">从旧到新 / 从小到大</option>
            </select>
          </label>
        </div>

        <div class="flex items-center justify-between mb-2">
          <h2 class="text-lg font-semibold">自动条件</h2>
          <span class="text-xs text-gray-400">保存后随库刷新、元数据和阅读进度自动进出</span>
        </div>

        <div class="flex flex-wrap gap-2 mb-4">
          <ui-btn type="button" color="bg-primary" small @click="applyPreset('unfinished')">
            <span class="material-symbols text-lg mr-1">pending_actions</span>所有没听完的书
          </ui-btn>
          <ui-btn type="button" color="bg-success" small @click="applyPreset('mystery30')">
            <span class="material-symbols text-lg mr-1">mystery</span>最近 30 天悬疑小说
          </ui-btn>
        </div>

        <div v-for="(condition, index) in form.conditions" :key="condition.uid" class="border border-white/10 rounded-md p-3 mb-3 bg-black/10">
          <div class="flex items-center gap-2 mb-3">
            <select v-model="condition.field" class="h-9 flex-1 rounded-sm border border-gray-600 bg-primary px-2 text-sm" @change="onFieldChange(condition)">
              <option v-for="field in fieldOptions" :key="field.value" :value="field.value">{{ field.label }}</option>
            </select>
            <ui-btn type="button" color="bg-error" small :padding-x="3" @click="removeCondition(index)">
              <span class="material-symbols text-xl">delete</span>
            </ui-btn>
          </div>

          <ui-multi-select
            v-if="isListField(condition.field)"
            v-model="condition.values"
            :items="optionItems(condition.field)"
            :label="valueLabel(condition.field)"
          />

          <ui-text-input-with-label v-else-if="condition.field === 'title'" v-model="condition.value" label="书名包含" />

          <div v-else-if="condition.field === 'addedAt'" class="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label class="text-sm">
              <span class="block px-1 pb-1 font-semibold">比较方式</span>
              <select v-model="condition.operator" class="w-full h-10 rounded-sm border border-gray-600 bg-primary px-2">
                <option value="withinLastDays">最近多少天</option>
                <option value="after">晚于日期</option>
                <option value="before">早于日期</option>
                <option value="between">日期范围</option>
              </select>
            </label>
            <label v-if="condition.operator === 'withinLastDays'" class="text-sm">
              <span class="block px-1 pb-1 font-semibold">天数</span>
              <ui-text-input v-model.number="condition.days" type="number" min="1" placeholder="30" />
            </label>
            <label v-else-if="condition.operator === 'after' || condition.operator === 'before'" class="text-sm">
              <span class="block px-1 pb-1 font-semibold">日期</span>
              <input v-model="condition.date" type="date" class="w-full h-10 rounded-sm border border-gray-600 bg-primary px-2 text-sm" />
            </label>
            <template v-else>
              <label class="text-sm">
                <span class="block px-1 pb-1 font-semibold">开始日期</span>
                <input v-model="condition.minDate" type="date" class="w-full h-10 rounded-sm border border-gray-600 bg-primary px-2 text-sm" />
              </label>
              <label class="text-sm">
                <span class="block px-1 pb-1 font-semibold">结束日期</span>
                <input v-model="condition.maxDate" type="date" class="w-full h-10 rounded-sm border border-gray-600 bg-primary px-2 text-sm" />
              </label>
            </template>
          </div>

          <div v-else-if="condition.field === 'duration'" class="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label class="text-sm">
              <span class="block px-1 pb-1 font-semibold">比较方式</span>
              <select v-model="condition.operator" class="w-full h-10 rounded-sm border border-gray-600 bg-primary px-2">
                <option value="gte">时长至少</option>
                <option value="lte">时长至多</option>
                <option value="between">时长范围</option>
              </select>
            </label>
            <label v-if="condition.operator !== 'between'" class="text-sm">
              <span class="block px-1 pb-1 font-semibold">小时</span>
              <ui-text-input v-model.number="condition.hours" type="number" min="0" step="0.1" placeholder="例如 2" />
            </label>
            <template v-else>
              <label class="text-sm">
                <span class="block px-1 pb-1 font-semibold">最少小时</span>
                <ui-text-input v-model.number="condition.minHours" type="number" min="0" step="0.1" />
              </label>
              <label class="text-sm">
                <span class="block px-1 pb-1 font-semibold">最多小时</span>
                <ui-text-input v-model.number="condition.maxHours" type="number" min="0" step="0.1" />
              </label>
            </template>
          </div>

          <label v-else-if="condition.field === 'progress'" class="text-sm">
            <span class="block px-1 pb-1 font-semibold">阅读进度状态</span>
            <select v-model="condition.status" class="w-full h-10 rounded-sm border border-gray-600 bg-primary px-2">
              <option value="unfinished">没听完（未完成，包含未开始）</option>
              <option value="in-progress">正在听/读</option>
              <option value="not-started">尚未开始</option>
              <option value="finished">已听完/读完</option>
            </select>
          </label>
        </div>

        <ui-btn type="button" color="bg-primary" small class="mb-4" @click="addCondition">
          <span class="material-symbols text-xl mr-1">add</span>添加条件
        </ui-btn>

        <div v-if="playlist && playlist.smartRecomputedAt" class="text-xs text-gray-400 mb-4">
          最近重算：{{ formatDate(playlist.smartRecomputedAt) }}，当前 {{ playlist.items?.length || 0 }} 本书
        </div>

        <div class="flex items-center pt-2 border-t border-white/10">
          <ui-btn v-if="isEditing" type="button" color="bg-error" small @click="removePlaylist">删除列表</ui-btn>
          <div class="grow" />
          <ui-btn type="button" color="bg-black-400" class="mr-2" @click="show = false">取消</ui-btn>
          <ui-btn type="submit" color="bg-success" :loading="processing">保存并立即重算</ui-btn>
        </div>
      </form>
    </div>
  </modals-modal>
</template>

<script>
const FIELD_OPTIONS = [
  { value: 'genre', label: '类型 / 流派' },
  { value: 'tag', label: '标签' },
  { value: 'author', label: '作者' },
  { value: 'series', label: '系列' },
  { value: 'title', label: '书名关键词' },
  { value: 'addedAt', label: '加入时间' },
  { value: 'duration', label: '总时长' },
  { value: 'progress', label: '阅读进度' }
]

function uid() {
  return `condition-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function toDateInput(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const offset = date.getTimezoneOffset()
  return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 10)
}

export default {
  data() {
    return {
      fieldOptions: FIELD_OPTIONS,
      processing: false,
      form: this.defaultForm()
    }
  },
  watch: {
    show(newValue) {
      if (newValue) this.init()
    }
  },
  computed: {
    show: {
      get() {
        return this.$store.state.globals.showSmartPlaylistModal
      },
      set(value) {
        this.$store.commit('globals/setShowSmartPlaylistModal', value)
      }
    },
    playlist() {
      return this.$store.state.globals.selectedSmartPlaylist || {}
    },
    isEditing() {
      return !!this.playlist?.id
    },
    currentLibraryId() {
      return this.$store.state.libraries.currentLibraryId
    },
    filterData() {
      return this.$store.state.libraries.filterData || {}
    }
  },
  mounted() {
    if (this.currentLibraryId && !this.$store.state.libraries.filterData) {
      this.$store.dispatch('libraries/fetch', this.currentLibraryId).catch(() => {})
    }
  },
  methods: {
    uid,
    defaultForm() {
      return {
        name: '',
        description: '',
        match: 'all',
        sortField: 'addedAt',
        sortDirection: 'desc',
        conditions: [this.createCondition('genre')]
      }
    },
    createCondition(field) {
      const base = { uid: uid(), field }
      if (field === 'author' || field === 'series' || field === 'tag' || field === 'genre') {
        return { ...base, values: [] }
      }
      if (field === 'title') return { ...base, value: '' }
      if (field === 'addedAt') return { ...base, operator: 'withinLastDays', days: 30, date: '', minDate: '', maxDate: '' }
      if (field === 'duration') return { ...base, operator: 'gte', hours: 1, minHours: 0, maxHours: 2 }
      return { ...base, status: 'unfinished' }
    },
    init() {
      const config = this.playlist?.smartConfig
      if (!config) {
        this.form = this.defaultForm()
        return
      }
      this.form = {
        name: this.playlist.name || '',
        description: this.playlist.description || '',
        match: config.match || 'all',
        sortField: config.sort?.field || 'addedAt',
        sortDirection: config.sort?.direction || 'desc',
        conditions: (config.conditions || []).map((rule) => this.conditionFromRule(rule))
      }
    },
    conditionFromRule(rule) {
      const row = this.createCondition(rule.field)
      row.operator = rule.operator || row.operator
      if (this.isListField(rule.field)) {
        row.values = [...(rule.values || [])]
      } else if (rule.field === 'title') {
        row.value = rule.value || ''
      } else if (rule.field === 'addedAt') {
        if (rule.operator === 'withinLastDays') row.days = rule.value
        if (rule.operator === 'after') row.date = toDateInput(rule.value)
        if (rule.operator === 'before') row.date = toDateInput(rule.value)
        if (rule.operator === 'between') {
          row.minDate = toDateInput(rule.min)
          row.maxDate = toDateInput(rule.max)
        }
      } else if (rule.field === 'duration') {
        if (rule.operator === 'between') {
          row.minHours = Number((rule.min / 3600).toFixed(2))
          row.maxHours = Number((rule.max / 3600).toFixed(2))
        } else {
          row.hours = Number((rule.value / 3600).toFixed(2))
        }
      } else if (rule.field === 'progress') {
        row.status = rule.value || 'unfinished'
      }
      return row
    },
    isListField(field) {
      return ['author', 'series', 'tag', 'genre'].includes(field)
    },
    valueLabel(field) {
      return {
        author: '选择或输入作者（可多选，命中任一即可）',
        series: '选择或输入系列（可多选，命中任一即可）',
        tag: '选择或输入标签（可多选，命中任一即可）',
        genre: '选择或输入类型/流派（可多选，命中任一即可）'
      }[field] || '值'
    },
    optionItems(field) {
      if (field === 'author') return (this.filterData.authors || []).map((author) => author.name).filter(Boolean)
      if (field === 'series') return (this.filterData.series || []).map((series) => series.name).filter(Boolean)
      if (field === 'tag') return this.filterData.tags || []
      if (field === 'genre') return this.filterData.genres || []
      return []
    },
    onFieldChange(condition) {
      const index = this.form.conditions.indexOf(condition)
      this.$set(this.form.conditions, index, this.createCondition(condition.field))
    },
    addCondition() {
      this.form.conditions.push(this.createCondition('tag'))
    },
    applyPreset(preset) {
      if (preset === 'unfinished') {
        this.form.name = this.form.name || '所有没听完的书'
        this.form.match = 'all'
        this.form.sortField = 'progressUpdatedAt'
        this.form.sortDirection = 'desc'
        const progress = this.createCondition('progress')
        progress.status = 'unfinished'
        this.form.conditions = [progress]
        return
      }

      this.form.name = this.form.name || '最近30天新增悬疑小说'
      this.form.match = 'all'
      this.form.sortField = 'addedAt'
      this.form.sortDirection = 'desc'
      const genre = this.createCondition('genre')
      genre.values = ['悬疑', 'Mystery']
      const addedAt = this.createCondition('addedAt')
      addedAt.operator = 'withinLastDays'
      addedAt.days = 30
      this.form.conditions = [genre, addedAt]
    },
    removeCondition(index) {
      this.form.conditions.splice(index, 1)
    },
    buildConfig() {
      if (!this.form.name.trim()) throw new Error('请填写播放列表名称')
      if (!this.form.conditions.length) throw new Error('请至少添加一个条件')

      const conditions = this.form.conditions.map((row) => {
        if (this.isListField(row.field)) {
          if (!row.values?.length) throw new Error('作者、系列、标签或类型条件至少选择一个值')
          return {
            field: row.field,
            operator: row.field === 'author' || row.field === 'series' ? 'isAny' : 'containsAny',
            values: [...row.values]
          }
        }
        if (row.field === 'title') {
          if (!row.value?.trim()) throw new Error('书名关键词不能为空')
          return { field: 'title', operator: 'contains', value: row.value.trim() }
        }
        if (row.field === 'addedAt') {
          if (row.operator === 'withinLastDays') {
            const days = Number(row.days)
            if (!Number.isFinite(days) || days <= 0) throw new Error('最近天数必须大于 0')
            return { field: 'addedAt', operator: 'withinLastDays', value: days }
          }
          if (row.operator === 'after') {
            if (!row.date) throw new Error('请选择日期')
            return { field: 'addedAt', operator: 'after', value: `${row.date}T00:00:00` }
          }
          if (row.operator === 'before') {
            if (!row.date) throw new Error('请选择日期')
            return { field: 'addedAt', operator: 'before', value: `${row.date}T23:59:59` }
          }
          if (!row.minDate || !row.maxDate) throw new Error('请选择完整日期范围')
          return {
            field: 'addedAt',
            operator: 'between',
            min: `${row.minDate}T00:00:00`,
            max: `${row.maxDate}T23:59:59`
          }
        }
        if (row.field === 'duration') {
          const toSeconds = (hours) => Math.round(Number(hours) * 3600)
          if (row.operator === 'between') {
            const min = toSeconds(row.minHours)
            const max = toSeconds(row.maxHours)
            if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || min > max) throw new Error('时长范围无效')
            return { field: 'duration', operator: 'between', min, max }
          }
          const value = toSeconds(row.hours)
          if (!Number.isFinite(value) || value < 0) throw new Error('时长必须是非负数字')
          return { field: 'duration', operator: row.operator, value }
        }
        return { field: 'progress', operator: 'status', value: row.status }
      })

      return {
        version: 1,
        match: this.form.match,
        conditions,
        sort: { field: this.form.sortField, direction: this.form.sortDirection }
      }
    },
    async save() {
      let smartConfig
      try {
        smartConfig = this.buildConfig()
      } catch (error) {
        this.$toast.error(error.message)
        return
      }

      this.processing = true
      const payload = {
        name: this.form.name.trim(),
        description: this.form.description?.trim() || null,
        smartConfig
      }
      try {
        const response = this.isEditing
          ? await this.$axios.$patch(`/api/playlists/${this.playlist.id}`, payload)
          : await this.$axios.$post('/api/playlists', { ...payload, libraryId: this.currentLibraryId })
        this.$store.commit('libraries/addUpdateUserPlaylist', response)
        this.show = false
        this.$toast.success(this.isEditing ? this.$strings.ToastPlaylistUpdateSuccess : this.$strings.ToastPlaylistCreateSuccess)
        if (!this.isEditing && response?.id) {
          this.$router.push(`/playlist/${response.id}`)
        }
      } catch (error) {
        const message = error.response?.data || error.message || 'Failed to save smart playlist'
        console.error('Failed to save smart playlist', error)
        this.$toast.error(`${this.$strings.ToastPlaylistCreateFailed}: ${message}`)
      } finally {
        this.processing = false
      }
    },
    removePlaylist() {
      const playlist = this.playlist
      const payload = {
        message: this.$getString('MessageConfirmRemovePlaylist', [playlist.name]),
        callback: async (confirmed) => {
          if (!confirmed) return
          this.processing = true
          try {
            await this.$axios.$delete(`/api/playlists/${playlist.id}`)
            this.show = false
            this.$toast.success(this.$strings.ToastPlaylistRemoveSuccess)
          } catch (error) {
            console.error('Failed to remove smart playlist', error)
            this.$toast.error(this.$strings.ToastRemoveFailed)
          } finally {
            this.processing = false
          }
        },
        type: 'yesNo'
      }
      this.$store.commit('globals/setConfirmPrompt', payload)
    },
    formatDate(value) {
      const time = typeof value === 'number' ? value : new Date(value).getTime()
      if (!Number.isFinite(time)) return ''
      return new Date(time).toLocaleString()
    }
  }
}
</script>
