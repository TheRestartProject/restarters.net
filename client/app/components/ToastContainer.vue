<script setup>
import { useToastStore } from '~/stores/toast.js'

// Renders the toast queue (stores/toast.js) as bootstrap-vue-next BToasts.
// Kept deliberately simple: fixed position, one BToast per queued entry. A
// message stays until it is closed, unless it asked the store to hide it
// after a while (see hideAfter there).
const toastStore = useToastStore()

// In the app the tabs fixed to the bottom of a phone screen are how a person
// gets about, and a message that stays until closed would sit on top of them.
const aboveTabs = !!useRuntimeConfig().public?.isApp
</script>

<template>
  <div
    class="toast-container position-fixed bottom-0 end-0 p-3"
    :class="{ 'toast-container--above-tabs': aboveTabs }"
    data-testid="toast-container"
    style="z-index: 2000;"
  >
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

<style scoped>
/* The tab bar is 60px high and fixed to the bottom below the md breakpoint
   (see .nav-left in _navigation-bar.scss). */
@media (max-width: 767.98px) {
  .toast-container--above-tabs {
    bottom: 60px !important;
  }
}
</style>
