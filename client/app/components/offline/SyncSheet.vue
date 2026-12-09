<script setup>
import { computed, nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useOfflineStore } from '~/stores/offline.js'
import { formatWhen } from './formatWhen.js'

// "Saved on this phone": everything that has not reached the site yet, what
// went wrong with it, and what can be used without signal. Every string is
// rendered as text; nothing here is ever HTML.
defineProps({
  modelValue: { type: Boolean, default: false },
})
const emit = defineEmits(['update:modelValue', 'hidden'])

const { t } = useI18n()
const store = useOfflineStore()

const TITLE_ID = 'offline-sheet-title'

const confirming = ref(null)
const question = ref(null)
const heading = ref(null)
const sending = ref(false)

// A BButton ref is a component instance; a plain element is its own.
function focusElement(target) {
  ;(target?.$el ?? target)?.focus?.()
}

const items = computed(() => store.items ?? [])
const notSent = computed(() => items.value.filter((item) => item.state === 'failed'))
const pending = computed(() => items.value.filter((item) => item.state !== 'failed'))

function eventName(item) {
  return item.eventName || t('client.offline.sheet.event_unnamed', { id: item.eventId })
}

// Waiting and sending items, one group per event, in the order they were made.
const groups = computed(() => {
  const byEvent = new Map()

  for (const item of pending.value) {
    if (!byEvent.has(item.eventId)) {
      byEvent.set(item.eventId, { eventId: item.eventId, name: eventName(item), items: [] })
    }
    byEvent.get(item.eventId).items.push(item)
  }

  return [...byEvent.values()]
})

function itemText(item) {
  const label = item.label || t('client.offline.item.unnamed')

  switch (item.kind) {
    case 'device.create':
      return t('client.offline.item.new', { label })
    case 'device.delete':
      return t('client.offline.item.removed', { label })
    case 'photo.add':
      return t('client.offline.item.photo', { label })
    case 'photo.remove':
      return t('client.offline.item.photo_removed', { label })
    default:
      return t('client.offline.item.changed', { label })
  }
}

function reasonText(code) {
  switch (code) {
    case 'no_permission':
      return t('client.offline.reason.no_permission')
    case 'event_gone':
      return t('client.offline.reason.event_gone')
    case 'item_gone':
      return t('client.offline.reason.item_gone')
    case 'invalid':
      return t('client.offline.reason.invalid')
    case 'photo_refused':
      return t('client.offline.reason.photo_refused')
    case 'photo_unreadable':
      return t('client.offline.reason.photo_unreadable')
    case 'server_error':
      return t('client.offline.reason.server_error')
    default:
      return t('client.offline.reason.unknown')
  }
}

function stateText(item) {
  if (item.state === 'failed') {
    return t('client.offline.state.not_sent', { reason: reasonText(item.code) })
  }

  return item.state === 'sending' ? t('client.offline.state.sending') : t('client.offline.state.waiting')
}

const eventLink = (item) => `/party/view/${item.eventId}`

// ---- remove from this phone ----------------------------------------------

const removeBody = computed(() => {
  const item = confirming.value

  if (!item) {
    return ''
  }

  const label = item.label || t('client.offline.item.unnamed')

  if (item.kind !== 'device.create') {
    return t('client.offline.remove.body_other', { label })
  }

  const n = item.photoCount ?? 0

  return t('client.offline.remove.body_new', { label, n }, n)
})

async function askToRemove(item) {
  confirming.value = item
  await nextTick()
  focusElement(question.value)
}

async function keep() {
  confirming.value = null
  await nextTick()
  focusElement(heading.value)
}

async function remove() {
  const item = confirming.value
  confirming.value = null
  await store.discard(item.opId)
  await nextTick()
  focusElement(heading.value)
}

// ---- sending and saving ----------------------------------------------------

const hasWaiting = computed(() => store.waiting > 0)

// Sending cannot work until the person has signed in again or finished the
// consent form, so the sheet says so and points at the right page.
const needsLink = computed(() => {
  if (store.needsSignIn) {
    const here = typeof useRoute === 'function' ? useRoute()?.fullPath : null

    return {
      testid: 'offline-needs-sign-in',
      note: t('client.offline.sheet.sign_in_needed'),
      text: t('client.offline.sheet.sign_in_link'),
      to: here ? `/login?redirect=${encodeURIComponent(here)}` : '/login',
    }
  }

  if (store.needsConsent) {
    return {
      testid: 'offline-needs-consent',
      note: t('client.offline.sheet.consent_needed'),
      text: t('client.offline.sheet.consent_link'),
      to: '/user/consent',
    }
  }

  return null
})

async function sendNow() {
  sending.value = true

  try {
    await store.sendNow()
  } finally {
    sending.value = false
  }
}

const lastSent = computed(() => (store.lastSentAt ? formatWhen(t, store.lastSentAt) : ''))

const prefetch = computed(() => store.prefetch ?? {})
const refreshing = computed(() => prefetch.value.state === 'running')
const refreshFailed = computed(() => prefetch.value.state === 'error')

const groupsText = (n) => t('client.offline.sheet.groups', { n }, n)
const eventsText = (n) => t('client.offline.sheet.events', { n }, n)

// "2 groups", or "1 of 2 groups" when some of that kind could not be saved.
function counted(text, n, total) {
  return typeof total === 'number' && n < total ? t('client.offline.sheet.count_of', { n, all: text(total) }) : text(n)
}

const ready = computed(() => {
  if (!prefetch.value.at) {
    return ''
  }

  return t('client.offline.sheet.ready', {
    groups: counted(groupsText, prefetch.value.groups ?? 0, prefetch.value.groupsWanted),
    events: counted(eventsText, prefetch.value.events ?? 0, prefetch.value.eventsWanted),
    when: formatWhen(t, prefetch.value.at),
  })
})

// A save can finish with a group or an event missing (a call that got no
// answer). The person is told, because they may be about to lose signal.
const incomplete = computed(() => !!prefetch.value.at && prefetch.value.complete === false)

function refresh() {
  return store.refreshSaved()
}

function close() {
  confirming.value = null
  emit('update:modelValue', false)
}
</script>

<template>
  <BModal
    :model-value="modelValue"
    scrollable
    centered
    lazy
    no-footer
    class="offline-sheet"
    :focus="`#${TITLE_ID}`"
    data-testid="offline-sheet"
    @hide="close"
    @hidden="emit('hidden')"
  >
    <template #title>
      <span :id="TITLE_ID" ref="heading" tabindex="-1" data-testid="offline-sheet-title">
        {{ t('client.offline.sheet.title') }}
      </span>
    </template>

    <!-- Asking before removing replaces the list, so the question is the only
         thing on screen. Focus goes to the question, not to a button: in the
         classic look a main button given focus loses its words. -->
    <div v-if="confirming" class="offline-sheet__stack" data-testid="offline-remove-confirm">
      <h3 ref="question" tabindex="-1" class="offline-sheet__subheading">{{ t('client.offline.remove.title') }}</h3>
      <p class="mb-0" data-testid="offline-remove-text">{{ removeBody }}</p>
      <BButton
        variant="primary"
        class="offline-sheet__button"
        data-testid="offline-remove-keep"
        @click="keep"
      >
        {{ t('client.offline.remove.keep') }}
      </BButton>
      <BButton
        variant="danger"
        class="offline-sheet__button"
        data-testid="offline-remove-confirm-button"
        @click="remove"
      >
        {{ t('client.offline.remove.confirm') }}
      </BButton>
    </div>

    <div v-else class="offline-sheet__stack">
      <section v-if="needsLink && hasWaiting" id="offline-needs-note" :data-testid="needsLink.testid">
        <p class="offline-sheet__line">{{ needsLink.note }}</p>
        <NuxtLink :to="needsLink.to" class="offline-sheet__link" data-testid="offline-needs-link" @click="close">
          {{ needsLink.text }}
        </NuxtLink>
      </section>

      <section v-if="notSent.length" data-testid="offline-sheet-not-sent">
        <h3 class="offline-sheet__subheading">{{ t('client.offline.sheet.not_sent_heading') }}</h3>
        <ul class="offline-sheet__list">
          <li
            v-for="item in notSent"
            :key="item.opId"
            class="offline-sheet__item offline-sheet__item--failed"
            data-testid="offline-item-failed"
          >
            <p class="offline-sheet__line">{{ itemText(item) }}</p>
            <p class="offline-sheet__reason" data-testid="offline-item-event">{{ eventName(item) }}</p>
            <p class="offline-sheet__reason" data-testid="offline-item-state">{{ stateText(item) }}</p>
            <BButton
              variant="primary"
              class="offline-sheet__button"
              data-testid="offline-item-retry"
              @click="store.retry(item.opId)"
            >
              {{ t('client.offline.sheet.try_again') }}
            </BButton>
            <!-- A link out of the sheet takes the sheet away with it. -->
            <NuxtLink :to="eventLink(item)" class="offline-sheet__link" data-testid="offline-item-open" @click="close">
              {{ t('client.offline.sheet.open_event') }}
            </NuxtLink>
            <button
              type="button"
              class="offline-sheet__link offline-sheet__link--small"
              data-testid="offline-item-remove"
              @click="askToRemove(item)"
            >
              {{ t('client.offline.sheet.remove_link') }}
            </button>
          </li>
        </ul>
      </section>

      <section v-if="groups.length" data-testid="offline-sheet-waiting">
        <h3 class="offline-sheet__subheading">{{ t('client.offline.sheet.waiting_heading') }}</h3>
        <div v-for="group in groups" :key="group.eventId" data-testid="offline-event-group">
          <h4 class="offline-sheet__event">{{ group.name }}</h4>
          <ul class="offline-sheet__list">
            <li v-for="item in group.items" :key="item.opId" class="offline-sheet__item" data-testid="offline-item">
              <p class="offline-sheet__line">{{ itemText(item) }}</p>
              <p class="offline-sheet__reason" data-testid="offline-item-state">{{ stateText(item) }}</p>
            </li>
          </ul>
        </div>
      </section>

      <p v-if="!items.length" data-testid="offline-sheet-empty" class="mb-0">
        {{ t('client.offline.sheet.nothing_waiting') }}
      </p>

      <section v-if="hasWaiting" class="offline-sheet__stack" data-testid="offline-sheet-send">
        <BButton
          variant="primary"
          class="offline-sheet__button"
          :disabled="!store.online || sending || store.sending || !!needsLink"
          :aria-describedby="needsLink ? 'offline-needs-note' : store.online ? undefined : 'offline-send-reason'"
          data-testid="offline-send-now"
          @click="sendNow"
        >
          {{ sending || store.sending ? t('client.offline.state.sending') : t('client.offline.sheet.send_now') }}
        </BButton>
        <p v-if="!store.online" id="offline-send-reason" class="offline-sheet__note" data-testid="offline-send-reason">
          {{ t('client.offline.sheet.send_now_no_signal') }}
        </p>
      </section>
      <p v-if="lastSent" class="offline-sheet__note" data-testid="offline-last-sent">
        {{ t('client.offline.sheet.last_sent', { when: lastSent }) }}
      </p>

      <section class="offline-sheet__stack" data-testid="offline-sheet-saved">
        <p class="mb-0" data-testid="offline-ready">{{ ready || t('client.offline.sheet.ready_none') }}</p>
        <p v-if="incomplete" role="status" class="offline-sheet__note" data-testid="offline-incomplete">
          {{ t('client.offline.sheet.incomplete') }}
        </p>
        <BButton
          variant="outline-secondary"
          class="offline-sheet__button"
          :disabled="refreshing || !store.online"
          :aria-busy="refreshing ? 'true' : 'false'"
          :aria-describedby="store.online ? undefined : 'offline-refresh-reason'"
          data-testid="offline-refresh"
          @click="refresh"
        >
          {{ refreshing ? t('client.offline.sheet.refreshing') : t('client.offline.sheet.refresh') }}
        </BButton>
        <p v-if="!store.online" id="offline-refresh-reason" class="offline-sheet__note">
          {{ t('client.offline.sheet.send_now_no_signal') }}
        </p>
        <p v-if="refreshFailed" role="alert" class="offline-sheet__note" data-testid="offline-refresh-failed">
          {{ t('client.offline.sheet.refresh_failed') }}
        </p>
      </section>

      <section v-if="store.photoAttempts?.length" data-testid="offline-sheet-photos">
        <h3 class="offline-sheet__subheading">{{ t('client.offline.sheet.photos_heading') }}</h3>
        <ul class="offline-sheet__list">
          <li
            v-for="(attempt, index) in store.photoAttempts"
            :key="`${attempt.at}-${index}`"
            class="offline-sheet__item"
            data-testid="offline-photo-attempt"
          >
            {{ t('client.offline.photo.not_kept', { label: attempt.deviceLabel || t('client.offline.item.unnamed') }) }}
          </li>
        </ul>
      </section>

      <p v-if="store.otherUsers" class="mb-0" data-testid="offline-other-users">
        {{ t('client.offline.sheet.other_users') }}
      </p>

      <BButton
        variant="outline-secondary"
        class="offline-sheet__button"
        data-testid="offline-sheet-close"
        @click="close"
      >
        {{ t('client.offline.sheet.close') }}
      </BButton>
    </div>
  </BModal>
</template>

<style scoped>
.offline-sheet__stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.offline-sheet__subheading {
  font-size: 1.05rem;
  font-weight: 700;
  margin: 0 0 8px;
}

.offline-sheet__event {
  font-size: 0.95rem;
  font-weight: 700;
  margin: 8px 0;
}

.offline-sheet__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.offline-sheet__item {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 0;
  border-bottom: 1px solid var(--rs-line);
}

.offline-sheet__line,
.offline-sheet__reason,
.offline-sheet__note {
  margin: 0;
}

.offline-sheet__reason,
.offline-sheet__note {
  font-size: 0.9rem;
}

.offline-sheet__button {
  display: block;
  width: 100%;
  min-height: 44px;
}

.offline-sheet__link {
  display: flex;
  align-items: center;
  min-height: 44px;
  min-width: 44px;
  padding: 0;
  border: 0;
  background: transparent;
  font: inherit;
  text-align: left;
  text-decoration: underline;
  color: var(--rs-ink);
}

.offline-sheet__link--small {
  font-size: 0.85rem;
}
/* The corner close button is a touch target too. */
.offline-sheet :deep(.btn-close) {
  width: 44px;
  height: 44px;
  background-size: 16px;
}
</style>
