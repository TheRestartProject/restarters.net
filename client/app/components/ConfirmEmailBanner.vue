<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '~/stores/auth.js'
import { useConfirmationResend } from '~/composables/useConfirmationResend.js'

// Shown on every page to a signed-in account whose email address is not
// confirmed yet. Until it is, the API refuses creating groups and events,
// changing repair records, handling photos and sending invites.
const { t } = useI18n()
const authStore = useAuthStore()
const { status, message, resend } = useConfirmationResend()

// Strictly false: the flag is undefined while the session loads, and true
// for every account that existed before confirmation was introduced.
const show = computed(() => authStore.loggedIn && authStore.user?.email_confirmed === false)
</script>

<template>
  <div v-if="show" class="alert alert-warning rounded-0 border-0 mb-0" role="status" data-testid="confirm-email-banner">
    <div class="container d-flex flex-wrap align-items-center gap-2">
      <span>{{ t('client.confirm_email.banner', { email: authStore.user.email }) }}</span>
      <BButton
        v-if="status !== 'sent'"
        size="sm"
        variant="primary"
        :disabled="status === 'sending'"
        data-testid="confirm-email-resend"
        @click="resend"
      >
        {{ t('client.confirm_email.resend') }}
      </BButton>
      <span v-if="message" data-testid="confirm-email-resend-message">{{ message }}</span>
    </div>
  </div>
</template>
