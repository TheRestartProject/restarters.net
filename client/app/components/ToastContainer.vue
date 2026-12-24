<script setup>
import { onBeforeUnmount, onMounted, watch } from 'vue'
import { useToastStore } from '~/stores/toast.js'

// Renders the toast queue (stores/toast.js) as bootstrap-vue-next BToasts.
// Kept deliberately simple: fixed position, one BToast per queued entry,
// auto-dismiss driven by BToast's own :model-value/@close.
const toastStore = useToastStore()

// Phones depart from live: a plain confirmation ("Event saved.") closes by
// itself after its timeout, so it does not sit over the bottom tabs. Errors and
// warnings stay until closed, as everything does on wider screens, where a
// message covers nothing.
const PHONE_QUERY = '(max-width: 767.98px)'
const VARIANTS_THAT_STAY = ['danger', 'warning']
const timers = new Map()

const phone = globalThis.matchMedia?.(PHONE_QUERY)

function closeConfirmationsInTime() {
  if (!phone?.matches) {
    return
  }

  for (const toast of toastStore.toasts) {
    if (timers.has(toast.id) || VARIANTS_THAT_STAY.includes(toast.variant)) {
      continue
    }

    timers.set(
      toast.id,
      setTimeout(() => {
        timers.delete(toast.id)
        toastStore.dismiss(toast.id)
      }, toast.timeout),
    )
  }
}

watch(() => toastStore.toasts.map((toast) => toast.id), closeConfirmationsInTime, { immediate: true })

// Turned upright with a message showing: it is on a phone screen now.
onMounted(() => phone?.addEventListener?.('change', closeConfirmationsInTime))

onBeforeUnmount(() => {
  phone?.removeEventListener?.('change', closeConfirmationsInTime)
  timers.forEach((timer) => clearTimeout(timer))
  timers.clear()
})
</script>

<template>
  <div class="toast-container position-fixed bottom-0 end-0 p-3" data-testid="toast-container" style="z-index: 2000;">
    <BToast
      v-for="toast in toastStore.toasts"
      :key="toast.id"
      :model-value="true"
      :variant="toast.variant"
      :data-testid="`toast-${toast.id}`"
      @close="toastStore.dismiss(toast.id)"
    >
      {{ toast.message }}
    </BToast>
  </div>
</template>

<style>
/* Phones: sit above the fixed bottom tab bar (60px, AppNavbar's #nav-left)
   rather than over it. !important to beat Bootstrap's .bottom-0 utility. */
@media (max-width: 767.98px) {
  body:has(#nav-left) .toast-container {
    bottom: 60px !important;
  }
}
</style>
