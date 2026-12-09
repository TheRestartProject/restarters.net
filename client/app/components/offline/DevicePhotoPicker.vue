<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useDevicesStore } from '../../stores/devices.js'
import { getOffline } from '../../offline/runtime.js'
import { PhotoNotKeptError } from '../../offline/photos.js'

// Taking or choosing a photo of an item when the offline layer is on. Two real
// buttons (each a visible label for a visually hidden file input) replace the
// upload widget: the picked photo is shrunk and kept on the phone, then shown
// here as waiting until it has been sent.
const MAX_PHOTOS = 5

const props = defineProps({
  eventId: { type: Number, required: true },
  deviceId: { type: Number, required: true },
  // Photos of this item already on the site (after any waiting removals).
  serverCount: { type: Number, default: 0 },
  // [{ photoId, state }] kept on the phone for this item.
  pending: { type: Array, default: () => [] },
  // What the item is called, for the message when a photo could not be kept.
  label: { type: String, default: '' },
})

const emit = defineEmits(['remove'])

const { t } = useI18n()
const devicesStore = useDevicesStore()

const preparing = ref(false)
const notKept = ref(false)
const failed = ref(false)

const total = computed(() => props.serverCount + props.pending.length)
const atLimit = computed(() => total.value >= MAX_PHOTOS)
const buttonsOff = computed(() => preparing.value || atLimit.value)

async function pick(event) {
  const input = event.target
  const file = input.files?.[0]

  // Emptied straight away so choosing the same photo again still counts.
  input.value = ''

  if (!file || buttonsOff.value) {
    return
  }

  notKept.value = false
  failed.value = false
  preparing.value = true

  try {
    await devicesStore.addDevicePhoto(props.eventId, props.deviceId, file)
  } catch (error) {
    // The layer has already noted a photo it could not keep, for the sheet.
    if (error instanceof PhotoNotKeptError) {
      notKept.value = true
    } else {
      failed.value = true
    }
  } finally {
    preparing.value = false
  }
}

// ---- thumbnails of waiting photos -----------------------------------------
// Each is an object URL made by the layer: revoked when the photo goes and
// when this component does.
const urls = ref({})
const wanted = new Set()
let unmounted = false

function forget(photoId) {
  wanted.delete(photoId)
  const url = urls.value[photoId]

  if (url) {
    URL.revokeObjectURL(url)
    const { [photoId]: _gone, ...rest } = urls.value
    urls.value = rest
  }
}

async function load(photoId) {
  let url = null

  try {
    url = (await getOffline()?.photos?.url(photoId)) ?? null
  } catch {
    // The photo is still listed, just without a picture.
  }

  if (!url) {
    return
  }

  if (unmounted || !wanted.has(photoId)) {
    URL.revokeObjectURL(url)

    return
  }

  urls.value = { ...urls.value, [photoId]: url }
}

watch(
  () => props.pending.map((photo) => photo.photoId).join('\n'),
  () => {
    const ids = new Set(props.pending.map((photo) => photo.photoId))

    for (const id of [...wanted]) {
      if (!ids.has(id)) {
        forget(id)
      }
    }
    for (const id of ids) {
      if (!wanted.has(id)) {
        wanted.add(id)
        load(id)
      }
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  unmounted = true
  for (const id of [...wanted]) {
    forget(id)
  }
})

const REASONS = ['no_permission', 'event_gone', 'item_gone', 'invalid', 'photo_refused', 'photo_unreadable', 'server_error']

// A refused photo is not on its way; say so and why, so the person can remove it.
function stateText(photo) {
  if (photo.state === 'failed') {
    const reason = REASONS.includes(photo.code) ? photo.code : 'unknown'

    return `${t('client.offline.mark.not_sent')}: ${t(`client.offline.reason.${reason}`)}`
  }

  return photo.state === 'sending' ? t('client.offline.mark.sending') : t('client.offline.photo.waiting')
}
</script>

<template>
  <div class="device-photo-picker" data-testid="device-photo-picker">
    <p class="device-photo-picker__count" data-testid="device-photo-count">
      {{ t('client.offline.photo.count', { n: total, max: MAX_PHOTOS }, total) }}
    </p>

    <div class="device-photo-picker__buttons">
      <label class="device-photo-picker__button" :class="{ 'is-disabled': buttonsOff }" data-testid="device-photo-take-label">
        {{ t('client.offline.photo.take') }}
        <input
          type="file"
          accept="image/*"
          capture="environment"
          class="visually-hidden"
          :disabled="buttonsOff"
          data-testid="device-photo-take"
          @change="pick"
        >
      </label>
      <label class="device-photo-picker__button" :class="{ 'is-disabled': buttonsOff }" data-testid="device-photo-choose-label">
        {{ t('client.offline.photo.choose') }}
        <input
          type="file"
          accept="image/*"
          class="visually-hidden"
          :disabled="buttonsOff"
          data-testid="device-photo-choose"
          @change="pick"
        >
      </label>
    </div>

    <p v-if="atLimit" class="device-photo-picker__note" data-testid="device-photo-limit">
      {{ t('client.offline.photo.limit_reached', { max: MAX_PHOTOS }) }}
    </p>
    <p v-if="preparing" role="status" class="device-photo-picker__note" data-testid="device-photo-preparing">
      {{ t('client.offline.photo.preparing') }}
    </p>
    <p v-if="notKept" role="alert" class="device-photo-picker__note" data-testid="device-photo-not-kept">
      {{ t('client.offline.photo.not_kept', { label: label || t('client.offline.item.unnamed') }) }}
    </p>
    <p v-if="failed" role="alert" class="device-photo-picker__note" data-testid="device-photo-failed">
      {{ t('client.devices.image_upload_error') }}
    </p>

    <ul v-if="pending.length" class="device-photo-picker__list">
      <li v-for="photo in pending" :key="photo.photoId" class="device-photo-picker__item" data-testid="device-photo-pending">
        <img
          v-if="urls[photo.photoId]"
          :src="urls[photo.photoId]"
          width="100"
          height="100"
          class="d-block"
          style="object-fit: cover"
          alt=""
          data-testid="device-photo-pending-thumb"
        >
        <span v-else class="device-photo-picker__blank" aria-hidden="true" />
        <span class="device-photo-picker__state" data-testid="device-photo-pending-state">{{ stateText(photo) }}</span>
        <button
          type="button"
          class="device-photo-picker__remove"
          :disabled="photo.state === 'sending'"
          :aria-label="t('client.offline.photo.remove')"
          data-testid="device-photo-pending-remove"
          @click="emit('remove', photo)"
        >
          &times;
        </button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.device-photo-picker__count,
.device-photo-picker__note {
  margin: 0 0 0.5rem;
}

.device-photo-picker__note {
  color: var(--rs-ink, #222);
}

.device-photo-picker__buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-bottom: 0.5rem;
}

.device-photo-picker__button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  min-width: 44px;
  padding: 0 1rem;
  border: 2px solid var(--rs-ink, #222);
  background: var(--rs-paper, #fff);
  color: var(--rs-ink, #222);
  font-weight: 600;
  cursor: pointer;
}

/* The hidden input is the focus target: show it on the label. */
.device-photo-picker__button:focus-within {
  outline: 3px solid var(--rs-accent, #0394a6);
  outline-offset: 2px;
}

.device-photo-picker__button.is-disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.device-photo-picker__list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.device-photo-picker__item {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  width: 100px;
}

.device-photo-picker__blank {
  display: block;
  width: 100px;
  height: 100px;
  background: var(--rs-line, #ced4da);
}

.device-photo-picker__state {
  font-size: 0.8rem;
  font-weight: 600;
}

.device-photo-picker__remove {
  position: absolute;
  top: 0;
  right: 0;
  min-width: 44px;
  min-height: 44px;
  padding: 0;
  border: 0;
  background: var(--rs-paper, #fff);
  color: var(--rs-ink, #222);
  font-size: 1.4rem;
  line-height: 1;
}

.device-photo-picker__remove:disabled {
  opacity: 0.4;
}
</style>
