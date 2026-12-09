<script setup>
import { computed, defineAsyncComponent } from 'vue'
import { useOfflineStore } from '~/stores/offline.js'
import AppNavbar from '~/components/AppNavbar.vue'
import AppFooter from '~/components/AppFooter.vue'
import ToastContainer from '~/components/ToastContainer.vue'
import CookieConsent from '~/components/CookieConsent.vue'

// Only fetched when the offline layer is on (or failed to open), so the
// website's first download does not carry it.
const OfflineStatus = defineAsyncComponent(() => import('~/components/offline/OfflineStatus.vue'))
const offlineStore = useOfflineStore()
const offlineActive = computed(() => offlineStore.enabled || offlineStore.unavailable)
</script>

<template>
  <div class="d-flex flex-column min-vh-100">
    <AppNavbar />
    <OfflineStatus v-if="offlineActive" />
    <main class="flex-grow-1">
      <slot />
    </main>
    <AppFooter />
    <ToastContainer />
    <CookieConsent />
  </div>
</template>
