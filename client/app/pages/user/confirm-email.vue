<script setup>
import LoadingPlaceholder from '~/components/LoadingPlaceholder.vue'
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '~/stores/auth.js'
import { useSessionStore } from '~/stores/session.js'
import { useConfirmationResend } from '~/composables/useConfirmationResend.js'

// /user/confirm-email?id=&hash=&expires=&signature= - the link in the
// "confirm your email address" email. Works without signing in (the link may
// be opened on another device); a signed-in session is refreshed so the
// confirm banner goes away straight after.
definePageMeta({ layout: 'plain-minimal' })

const { t } = useI18n()
useHead({ title: t('client.confirm_email.title') })

const route = useRoute()
const { $api } = useNuxtApp()
const authStore = useAuthStore()
const { status: resendStatus, message: resendMessage, resend } = useConfirmationResend()

// 'checking' | 'confirmed' | 'invalid'
const state = ref('checking')
const signedIn = computed(() => authStore.loggedIn)

function param(name) {
  const value = route.query[name]
  return typeof value === 'string' ? value : ''
}

onMounted(async () => {
  const link = {
    id: param('id'),
    hash: param('hash'),
    expires: param('expires'),
    signature: param('signature'),
  }

  if (!link.id || !link.hash || !link.expires || !link.signature) {
    state.value = 'invalid'
    return
  }

  try {
    await $api.auth.confirmEmail(link)
    state.value = 'confirmed'
  } catch {
    state.value = 'invalid'
    return
  }

  if (signedIn.value) {
    await useSessionStore().fetch().catch(() => {})
  }
})
</script>

<template>
  <section class="entry-wrapper align-items-center justify-content-center">
    <div class="container">
      <div v-if="state === 'checking'" class="entry-panel card card__login col-12 mt-5 text-left" data-testid="confirm-email-checking">
        <LoadingPlaceholder height="6rem" />
      </div>

      <div v-else-if="state === 'confirmed'" class="entry-panel card card__login col-12 mt-5 text-left" data-testid="confirm-email-done">
        <h1>{{ t('client.confirm_email.title') }}</h1>
        <p class="login-text">{{ t('client.confirm_email.done') }}</p>
        <NuxtLink v-if="signedIn" to="/dashboard" class="btn btn-primary" data-testid="confirm-email-continue">
          {{ t('client.confirm_email.continue') }}
        </NuxtLink>
        <NuxtLink v-else to="/login" class="btn btn-primary" data-testid="confirm-email-sign-in">
          {{ t('client.confirm_email.sign_in') }}
        </NuxtLink>
      </div>

      <div v-else class="entry-panel card card__login col-12 mt-5 text-left" data-testid="confirm-email-invalid">
        <h1>{{ t('client.confirm_email.title') }}</h1>
        <p class="login-text">{{ t('client.confirm_email.invalid') }}</p>
        <template v-if="signedIn">
          <BButton
            v-if="resendStatus !== 'sent'"
            variant="primary"
            :disabled="resendStatus === 'sending'"
            data-testid="confirm-email-resend"
            @click="resend"
          >
            {{ t('client.confirm_email.resend') }}
          </BButton>
          <p v-if="resendMessage" class="mt-3" data-testid="confirm-email-resend-message">{{ resendMessage }}</p>
        </template>
        <NuxtLink v-else to="/login" class="btn btn-primary" data-testid="confirm-email-sign-in">
          {{ t('client.confirm_email.sign_in') }}
        </NuxtLink>
      </div>
    </div>
  </section>
</template>
