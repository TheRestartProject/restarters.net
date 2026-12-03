import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useSessionStore } from '~/stores/session.js'

/**
 * Sends the "confirm your email address" email again, for the banner and the
 * confirm page. The API allows this 3 times an hour and says so (429) after
 * that; its message is shown as it comes.
 *
 * status: '' | 'sending' | 'sent' | 'failed'
 */
export function useConfirmationResend() {
  const { $api } = useNuxtApp()
  const { t } = useI18n()

  const status = ref('')
  const message = ref('')

  async function resend() {
    status.value = 'sending'
    message.value = ''

    try {
      const response = await $api.auth.resendConfirmation()
      status.value = 'sent'
      message.value = response?.message || t('client.confirm_email.sent')

      // Confirmed meanwhile (e.g. in another tab): refresh, so the banner goes.
      if (response?.data?.already_confirmed) {
        await useSessionStore().fetch().catch(() => {})
      }
    } catch (err) {
      status.value = 'failed'
      message.value = err?.data?.message || t('client.confirm_email.send_failed')
    }
  }

  return { status, message, resend }
}
