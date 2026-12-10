<template>
  <modals-modal v-model="show" name="series-order" :width="780" height="82vh" :content-margin-top="32">
    <div class="h-full w-full flex flex-col overflow-hidden rounded-lg border border-white/20 bg-bg shadow-lg">
      <div class="px-5 pt-5 pb-3 border-b border-white/10 pr-14">
        <h2 class="text-2xl font-sans text-white truncate">{{ seriesName || $strings.LabelSeriesManualOrder }}</h2>
        <p class="mt-1 text-sm text-white/60">{{ $strings.MessageSeriesOrderHelp }}</p>
        <div class="mt-2 h-5 flex items-center text-xs">
          <span v-if="loading" class="text-white/60">{{ $strings.MessagePleaseWait }}</span>
          <span v-else-if="saveStatus === 'saving'" class="flex items-center text-primary">
            <widgets-loading-spinner class="mr-2" />{{ $strings.MessageSeriesOrderSaving }}
          </span>
          <span v-else-if="saveStatus === 'saved'" class="flex items-center text-success">
            <span class="material-symbols text-base mr-1">check_circle</span>{{ $strings.MessageSeriesOrderSaved }}
          </span>
          <span v-else-if="saveStatus === 'conflict'" class="text-warning">{{ $strings.MessageSeriesOrderConflict }}</span>
          <span v-else-if="saveStatus === 'error'" class="text-error">{{ $strings.ToastFailedToUpdate }}</span>
          <span v-else class="text-white/40">{{ $formatNumber(books.length) }} {{ $strings.LabelBooks }}</span>
        </div>
      </div>

      <div v-if="loading" class="flex-1 flex items-center justify-center">
        <widgets-loading-spinner />
      </div>

      <draggable
        v-else
        v-model="books"
        v-bind="dragOptions"
        class="flex-1 min-h-0 overflow-y-auto px-2 py-2"
        handle=".series-order-handle"
        draggable=".series-order-row"
        tag="div"
        @start="drag = true"
        @end="onDragEnd"
        @update="onDragUpdate"
      >
        <div
          v-for="(book, index) in books"
          :key="book.id"
          :data-book-id="book.id"
          class="series-order-row item flex items-center gap-2 md:gap-3 rounded-lg px-2 py-2 mb-1 border border-transparent"
          :class="drag ? 'cursor-grabbing bg-primary/60 border-white/10' : 'hover:bg-white/5'"
        >
          <span class="series-order-handle material-symbols text-2xl text-white/40 hover:text-white cursor-grab active:cursor-grabbing select-none" aria-hidden="true">drag_indicator</span>
          <span class="w-6 shrink-0 text-right text-xs font-mono text-white/40">{{ index + 1 }}</span>
          <covers-book-cover :library-item="book" :width="42" :book-cover-aspect-ratio="bookCoverAspectRatio" />
          <div class="min-w-0 grow">
            <p class="truncate text-sm md:text-base text-white">{{ bookTitle(book) }}</p>
            <p class="truncate text-xs md:text-sm text-white/55">
              {{ bookAuthor(book) }}
              <span v-if="book.orderSequence" class="ml-1 text-primary">#{{ book.orderSequence }}</span>
            </p>
          </div>
          <span class="hidden md:flex shrink-0 items-center text-xs text-white/35">
            <span class="material-symbols text-lg mr-1">drag_handle</span>{{ $strings.LabelDragToReorder }}
          </span>
        </div>
      </draggable>

      <div class="flex items-center justify-end gap-2 px-5 py-3 border-t border-white/10 bg-primary/30">
        <ui-btn color="bg-primary" small :loading="loading" @click="fetchOrder">{{ $strings.ButtonRefresh }}</ui-btn>
        <ui-btn color="bg-success" small @click="show = false">{{ $strings.ButtonClose }}</ui-btn>
      </div>
    </div>
  </modals-modal>
</template>

<script>
import draggable from 'vuedraggable'

export default {
  components: {
    draggable
  },
  props: {
    value: {
      type: Boolean,
      default: false
    },
    seriesId: {
      type: String,
      default: ''
    },
    seriesName: {
      type: String,
      default: ''
    }
  },
  data() {
    return {
      books: [],
      loading: false,
      saving: false,
      drag: false,
      hasOrderChanged: false,
      orderVersion: 0,
      saveStatus: 'idle',
      saveStatusTimer: null,
      remoteOrderHandler: null,
      dragOptions: {
        animation: 180,
        ghostClass: 'series-order-ghost',
        chosenClass: 'series-order-chosen',
        dragClass: 'series-order-drag'
      }
    }
  },
  computed: {
    show: {
      get() {
        return this.value
      },
      set(value) {
        this.$emit('input', value)
      }
    },
    currentLibraryId() {
      return this.$store.state.libraries.currentLibraryId
    },
    bookCoverAspectRatio() {
      return this.$store.getters['libraries/getBookCoverAspectRatio']
    }
  },
  watch: {
    show(value) {
      if (value && this.seriesId) {
        this.fetchOrder()
      }
    },
    seriesId() {
      if (this.show && this.seriesId) this.fetchOrder()
    }
  },
  mounted() {
    this.remoteOrderHandler = this.onRemoteOrderUpdated.bind(this)
    if (this.$root.socket) {
      this.$root.socket.on('series_order_updated', this.remoteOrderHandler)
    }
  },
  beforeDestroy() {
    if (this.$root.socket && this.remoteOrderHandler) {
      this.$root.socket.off('series_order_updated', this.remoteOrderHandler)
    }
    if (this.saveStatusTimer) clearTimeout(this.saveStatusTimer)
  },
  methods: {
    bookTitle(book) {
      return book.media?.metadata?.title || book.media?.title || ''
    },
    bookAuthor(book) {
      const authors = book.media?.metadata?.authors
      if (Array.isArray(authors) && authors.length) {
        return authors.map((author) => (typeof author === 'string' ? author : author.name)).filter(Boolean).join(', ')
      }
      return book.media?.metadata?.authorName || book.media?.authorName || ''
    },
    applyOrderState(state) {
      this.orderVersion = state.orderVersion || 0
      if (Array.isArray(state.books)) {
        this.books = state.books.map((book) => ({ ...book }))
        return
      }

      // PATCH responses only need IDs. Reorder the already-loaded rows to the server order.
      if (Array.isArray(state.libraryItemIds) && this.books.length) {
        const bookById = new Map(this.books.map((book) => [book.id, book]))
        const reordered = state.libraryItemIds.map((id) => bookById.get(id)).filter(Boolean)
        if (reordered.length === this.books.length) this.books = reordered
      }
    },
    async fetchOrder() {
      if (!this.seriesId) return
      this.loading = true
      this.saveStatus = 'idle'
      try {
        const order = await this.$axios.$get(`/api/libraries/${this.currentLibraryId}/series/${this.seriesId}/order`)
        this.applyOrderState(order)
      } catch (error) {
        console.error('Failed to fetch series order', error)
        this.$toast.error(this.$strings.ToastFailedToUpdate)
      } finally {
        this.loading = false
      }
    },
    onDragUpdate() {
      this.hasOrderChanged = true
    },
    onDragEnd(event) {
      this.drag = false
      if (!this.hasOrderChanged) return
      this.hasOrderChanged = false

      const movedLibraryItemId = event.item?.getAttribute?.('data-book-id') || this.books[event.newIndex]?.id
      const beforeLibraryItemId = this.books[event.newIndex + 1]?.id || null
      const move = {
        movedLibraryItemId,
        beforeLibraryItemId,
        oldIndex: event.oldIndex,
        newIndex: event.newIndex
      }
      this.saveOrder(move)
    },
    async saveOrder(move) {
      this.saving = true
      this.saveStatus = 'saving'
      if (this.saveStatusTimer) clearTimeout(this.saveStatusTimer)

      const payload = {
        libraryItemIds: this.books.map((book) => book.id),
        expectedVersion: this.orderVersion,
        move
      }

      try {
        const order = await this.$axios.$patch(
          `/api/libraries/${this.currentLibraryId}/series/${this.seriesId}/order`,
          payload
        )
        this.applyOrderState(order)
        this.saveStatus = 'saved'
        this.$eventBus.$emit('series-order-updated', { seriesId: this.seriesId, orderVersion: this.orderVersion })
        this.saveStatusTimer = setTimeout(() => {
          if (this.saveStatus === 'saved') this.saveStatus = 'idle'
        }, 2000)
      } catch (error) {
        const currentOrder = error.response?.data?.current
        if (error.response?.status === 409 && currentOrder) {
          this.applyOrderState(currentOrder)
          this.saveStatus = 'conflict'
          this.$toast.warning(this.$strings.MessageSeriesOrderConflict)
        } else {
          console.error('Failed to save series order', error)
          this.saveStatus = 'error'
          this.$toast.error(this.$strings.ToastFailedToUpdate)
          await this.fetchOrder()
        }
      } finally {
        this.saving = false
      }
    },
    onRemoteOrderUpdated(data) {
      if (!data || data.seriesId !== this.seriesId) return
      if (data.orderVersion && data.orderVersion === this.orderVersion) return
      if (!this.show || this.drag || this.saving) return
      this.fetchOrder()
    }
  }
}
</script>

<style>
.series-order-ghost {
  opacity: 0.4;
  background-color: rgba(99, 102, 241, 0.25) !important;
}

.series-order-chosen {
  background-color: rgba(255, 255, 255, 0.08);
}

.series-order-drag {
  opacity: 0.95;
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.45);
}
</style>
