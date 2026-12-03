<script setup>
import AppNavbar from '~/components/AppNavbar.vue'
import AppFooter from '~/components/AppFooter.vue'
import ToastContainer from '~/components/ToastContainer.vue'
import CookieConsent from '~/components/CookieConsent.vue'
import ConfirmEmailBanner from '~/components/ConfirmEmailBanner.vue'
</script>

<template>
  <div class="d-flex flex-column min-vh-100">
    <AppNavbar />
    <ConfirmEmailBanner />
    <main class="flex-grow-1">
      <slot />
    </main>
    <AppFooter />
    <ToastContainer />
    <CookieConsent />
  </div>
</template>
