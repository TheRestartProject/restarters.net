<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

// Says in words whether an item has reached the site: waiting, on its way or
// not sent (with the reason). The words carry the meaning, the icon and colour
// only help; a screen reader reads it as part of the row.
const props = defineProps({
  // 'queued' | 'sending' | 'failed'; anything else renders nothing.
  sync: { type: String, default: null },
  // The fixed code the sender gave for a refusal (the same ones the sheet explains).
  error: { type: String, default: null },
})

const { t } = useI18n()

const REASONS = {
  no_permission: 'client.offline.reason.no_permission',
  event_gone: 'client.offline.reason.event_gone',
  item_gone: 'client.offline.reason.item_gone',
  invalid: 'client.offline.reason.invalid',
  photo_refused: 'client.offline.reason.photo_refused',
  photo_unreadable: 'client.offline.reason.photo_unreadable',
  server_error: 'client.offline.reason.server_error',
}

const state = computed(() => (['queued', 'sending', 'failed'].includes(props.sync) ? props.sync : null))

const text = computed(() => {
  switch (state.value) {
    case 'sending':
      return t('client.offline.mark.sending')
    case 'failed':
      return t('client.offline.mark.not_sent')
    default:
      return t('client.offline.mark.waiting')
  }
})

const reason = computed(() => (state.value === 'failed' ? t(REASONS[props.error] ?? 'client.offline.reason.unknown') : ''))
</script>

<template>
  <span v-if="state" class="device-sync-mark" :class="`device-sync-mark--${state}`" data-testid="device-sync-mark">
    <span class="device-sync-mark__line">
      <svg
        class="device-sync-mark__icon"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
        stroke-linecap="square"
        aria-hidden="true"
        focusable="false"
        :data-icon="state"
      >
        <template v-if="state === 'failed'">
          <path d="M12 3 2 21h20z" />
          <path d="M12 10v5M12 18v1" />
        </template>
        <template v-else-if="state === 'sending'">
          <path d="M4 12a8 8 0 0 1 14-5l2 2M20 12a8 8 0 0 1-14 5l-2-2" />
          <path d="M20 4v5h-5M4 20v-5h5" />
        </template>
        <template v-else>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </template>
      </svg>
      <span data-testid="device-sync-mark-text">{{ text }}</span>
    </span>
    <span v-if="reason" class="device-sync-mark__reason" data-testid="device-sync-mark-reason">{{ reason }}</span>
  </span>
</template>

<style scoped>
.device-sync-mark {
  display: block;
  margin-top: 0.15rem;
  font-size: 0.8rem;
  font-weight: 600;
  line-height: 1.25;
  color: var(--rs-ink);
}

.device-sync-mark__line {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0 0.4rem;
  border-radius: 2px;
}

.device-sync-mark--queued .device-sync-mark__line,
.device-sync-mark--sending .device-sync-mark__line {
  color: var(--rs-status-waiting-text);
  background: var(--rs-status-waiting);
}

.device-sync-mark--failed .device-sync-mark__line {
  background: var(--rs-status-unsent);
  color: var(--rs-status-unsent-text);
}

.device-sync-mark__icon {
  flex: none;
}

.device-sync-mark__reason {
  display: block;
  margin-top: 0.1rem;
  font-weight: 400;
  color: var(--rs-ink);
}
</style>
