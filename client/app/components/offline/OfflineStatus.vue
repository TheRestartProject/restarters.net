<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { offlineBarState, useOfflineStore } from '~/stores/offline.js'
import SyncSheet from './SyncSheet.vue'
import { formatWhen } from './formatWhen.js'

// The line under the top bar that says what is on the phone and what has
// reached the site. It renders nothing on the website: the store's `enabled`
// flag is only ever set when the offline layer is running.
const { t } = useI18n()
const store = useOfflineStore()

// Whether the sheet is open lives in the store: the account menu opens it
// too, for when all is well and there is no bar to press.
const sheetOpen = computed({
  get: () => store.sheetOpen,
  set: (open) => (open ? store.openSheet() : store.closeSheet()),
})
const button = ref(null)

// The store's barState getter does not move with the clock, and "All sent."
// has to go after a few seconds without anything else changing. `tick` is
// bumped by a one-second timer that runs only while "All sent." is showing.
const tick = ref(0)
let timer = null

const state = computed(() => {
  // Reading the counter makes the one-second timer re-run this.
  return offlineBarState(store, Date.now() + tick.value * 0)
})

const active = computed(() => store.enabled || store.unavailable)
const kind = computed(() => (active.value ? state.value?.kind : null))

function stopTimer() {
  if (timer !== null) {
    clearInterval(timer)
    timer = null
  }
}

watch(
  kind,
  (current) => {
    if (current === 'all-sent') {
      if (timer === null) {
        timer = setInterval(() => {
          tick.value++
        }, 1000)
      }
    } else {
      stopTimer()
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  stopTimer()
  // The sheet goes with the bar (a page in another layout, such as the
  // sign-in page). Left open in the store it would come back by itself later.
  store.closeSheet()
})

const count = computed(() => state.value?.count ?? 0)

const text = computed(() => {
  const n = count.value
  const params = { n }

  switch (kind.value) {
    case 'not-sent':
      return t('client.offline.bar.not_sent', params, n)
    case 'sign-in':
      return t('client.offline.bar.sign_in', params, n)
    case 'consent':
      return t('client.offline.bar.consent', params, n)
    case 'sending':
      return t('client.offline.bar.sending', params, n)
    case 'waiting-no-signal':
      return t('client.offline.bar.waiting_no_signal', params, n)
    case 'waiting':
      return t('client.offline.bar.waiting', params, n)
    case 'all-sent':
      return t('client.offline.bar.all_sent')
    case 'no-signal-not-saved':
      return t('client.offline.bar.no_signal_not_saved')
    case 'no-signal-saved':
      return t('client.offline.bar.no_signal_saved', { when: formatWhen(t, state.value.savedAt) })
    case 'no-signal':
      return t('client.offline.bar.no_signal')
    case 'unavailable':
      return t('client.offline.bar.unavailable')
    default:
      return ''
  }
})

// Never colour alone: every kind has a shape of its own as well as words.
const ICONS = {
  'not-sent': 'warning',
  'sign-in': 'warning',
  consent: 'warning',
  sending: 'sending',
  waiting: 'clock',
  'waiting-no-signal': 'clock',
  'all-sent': 'tick',
  'no-signal-not-saved': 'no-signal',
  'no-signal-saved': 'no-signal',
  'no-signal': 'no-signal',
  unavailable: 'no-signal',
}

const icon = computed(() => ICONS[kind.value] ?? 'no-signal')

const TONES = {
  'not-sent': 'not-sent',
  'sign-in': 'not-sent',
  consent: 'not-sent',
  sending: 'waiting',
  waiting: 'waiting',
  'waiting-no-signal': 'waiting',
  'all-sent': 'all-sent',
}

const tone = computed(() => TONES[kind.value] ?? 'quiet')

// Something that needs the person to act is announced at once; the rest waits
// for a pause in what the screen reader is saying.
const role = computed(() => (kind.value === 'not-sent' ? 'alert' : 'status'))
const live = computed(() => (kind.value === 'not-sent' ? 'assertive' : 'polite'))

// The sheet is what the bar opens; focus goes back to the bar when it closes
// so a keyboard or screen-reader user is where they were.
function onSheetHidden() {
  nextTick(() => button.value?.focus?.())
}
</script>

<template>
  <div
    v-if="active && kind"
    class="offline-status"
    :class="`offline-status--${tone}`"
    :role="role"
    :aria-live="live"
    aria-atomic="true"
    data-testid="offline-status"
    :data-kind="kind"
  >
    <button
      ref="button"
      type="button"
      class="offline-status__button"
      data-testid="offline-status-button"
      @click="sheetOpen = true"
    >
      <svg
        class="offline-status__icon"
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="square"
        aria-hidden="true"
        focusable="false"
        :data-icon="icon"
        data-testid="offline-status-icon"
      >
        <template v-if="icon === 'warning'">
          <path d="M12 3 2 21h20z" />
          <path d="M12 10v5M12 18v1" />
        </template>
        <template v-else-if="icon === 'sending'">
          <path d="M4 12a8 8 0 0 1 14-5l2 2M20 12a8 8 0 0 1-14 5l-2-2" />
          <path d="M20 4v5h-5M4 20v-5h5" />
        </template>
        <template v-else-if="icon === 'clock'">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </template>
        <template v-else-if="icon === 'tick'">
          <circle cx="12" cy="12" r="9" />
          <path d="m7.5 12.5 3 3 6-7" />
        </template>
        <template v-else>
          <path d="M2 9a15 15 0 0 1 20 0M5 13a10 10 0 0 1 14 0M8.5 16.5a5 5 0 0 1 7 0" />
          <path d="M12 20v.5M3 3l18 18" />
        </template>
      </svg>
      <span class="offline-status__text" data-testid="offline-status-text">{{ text }}</span>
    </button>
  </div>

  <SyncSheet v-if="active" v-model="sheetOpen" @hidden="onSheetHidden" />
</template>

<style scoped>
/* Each state has its own pale background and the text that reads on it, so
   the words stay legible whichever look is on. */
.offline-status {
  position: sticky;
  top: 0;
  /* One below the navbar (1000): its menus open over the edge the bar sits
     on. The bar follows the navbar in the page, so at the same level it would
     be drawn on top and hide their first rows. Still above the page content. */
  z-index: 999;
  min-height: 44px;
  color: var(--rs-status-quiet-text);
  background-color: var(--rs-status-quiet);
  border-bottom: 1px solid var(--rs-edge);
  border-radius: 0;
}

.offline-status--waiting {
  color: var(--rs-status-waiting-text);
  background-color: var(--rs-status-waiting);
}

.offline-status--not-sent {
  color: var(--rs-status-unsent-text);
  background-color: var(--rs-status-unsent);
}

.offline-status--all-sent {
  color: var(--rs-status-sent-text);
  background-color: var(--rs-status-sent);
}

.offline-status__button {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 44px;
  padding: 6px 16px;
  margin: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 0.95rem;
  line-height: 1.25;
  text-align: left;
}

.offline-status__button:focus-visible {
  outline: 3px solid var(--rs-ink);
  outline-offset: -3px;
}

.offline-status__icon {
  flex: 0 0 auto;
}

.offline-status__text {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
