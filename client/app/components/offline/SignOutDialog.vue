<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

// Asked before signing out while items are still on the phone. With signal the
// safe choice is to send them first; without signal it is to stay signed in.
// Either way the person can still sign out anyway, knowing what that means.
const props = defineProps({
  modelValue: { type: Boolean, default: false },
  count: { type: Number, default: 0 },
  online: { type: Boolean, default: true },
  busy: { type: Boolean, default: false },
  // Items still left after "Send now, then sign out" tried.
  remaining: { type: Number, default: null },
  // How many of them can still be sent; null means all of them.
  waiting: { type: Number, default: null },
})
const emit = defineEmits(['update:modelValue', 'send', 'anyway', 'stay'])

const { t } = useI18n()

// The dialog opens with focus on its title, not on a button: in the classic
// look a main button that is given focus (and is not under a finger or the
// pointer) turns white on white, and its words are lost.
const TITLE_ID = 'offline-signout-title'

// Only refused items left: sending has nothing to send.
const onlyRefused = computed(() => props.waiting === 0)

const body = computed(() =>
  onlyRefused.value
    ? t('client.offline.signout.body_refused', { n: props.count }, props.count)
    : props.online
    ? t('client.offline.signout.body_online', { n: props.count }, props.count)
    : t('client.offline.signout.body_offline', { n: props.count }, props.count),
)

const stillWaiting = computed(() => {
  if (!props.remaining) {
    return ''
  }

  return onlyRefused.value
    ? t('client.offline.signout.still_refused', { n: props.remaining }, props.remaining)
    : t('client.offline.signout.still_waiting', { n: props.remaining }, props.remaining)
})

// Closing the dialog any other way (Escape, the corner button) is staying.
function stay() {
  emit('stay')
  emit('update:modelValue', false)
}
</script>

<template>
  <BModal
    :model-value="modelValue"
    centered
    no-footer
    :no-close-on-esc="busy"
    :no-close-on-backdrop="busy"
    :hide-header-close="busy"
    class="offline-signout-modal"
    :focus="`#${TITLE_ID}`"
    data-testid="offline-signout-dialog"
    @hide="stay"
  >
    <template #title>
      <span :id="TITLE_ID" tabindex="-1" data-testid="offline-signout-title">
        {{ t('client.offline.signout.title') }}
      </span>
    </template>

    <div class="offline-signout">
      <p class="mb-0" data-testid="offline-signout-body">{{ body }}</p>
      <p v-if="stillWaiting" role="alert" class="mb-0 fw-bold" data-testid="offline-signout-still-waiting">
        {{ stillWaiting }}
      </p>

      <template v-if="online && !onlyRefused">
        <BButton
          variant="primary"
          class="offline-signout__button"
          :disabled="busy"
          data-testid="offline-signout-send"
          @click="emit('send')"
        >
          {{ busy ? t('client.offline.signout.sending') : t('client.offline.signout.send_then_out') }}
        </BButton>
        <BButton
          variant="outline-secondary"
          class="offline-signout__button"
          :disabled="busy"
          data-testid="offline-signout-anyway"
          @click="emit('anyway')"
        >
          {{ t('client.offline.signout.anyway') }}
        </BButton>
      </template>
      <template v-else>
        <BButton
          variant="primary"
          class="offline-signout__button"
          data-testid="offline-signout-stay"
          @click="stay"
        >
          {{ t('client.offline.signout.stay') }}
        </BButton>
        <BButton
          variant="outline-secondary"
          class="offline-signout__button"
          data-testid="offline-signout-anyway"
          @click="emit('anyway')"
        >
          {{ t('client.offline.signout.anyway') }}
        </BButton>
      </template>
    </div>
  </BModal>
</template>

<style scoped>
.offline-signout {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.offline-signout__button {
  display: block;
  width: 100%;
  min-height: 44px;
}
/* The corner close button is a touch target too. */
.offline-signout-modal :deep(.btn-close) {
  width: 44px;
  height: 44px;
  background-size: 16px;
}
</style>
