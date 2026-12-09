import { ref } from 'vue'
import { useOfflineStore } from '~/stores/offline.js'
import { useAuthStore } from '~/stores/auth.js'

/**
 * Signing out when items are still on the phone. Used by the navbar's Sign out
 * and by the /logout page so both ask the same question. With the layer off or
 * nothing waiting, signOut() is exactly the plain sign-out of the website.
 *
 * `finish` is what happens after the auth store has signed out (go to the
 * login page).
 */
export function useSignOutFlow(finish) {
  const offline = useOfflineStore()
  const auth = useAuthStore()

  const asking = ref(false)
  const busy = ref(false)
  const remaining = ref(null)
  let cancelled = false

  // Failed items are still on the phone, so they count too; an item with
  // something waiting and something not sent is one item.
  const unsent = () => offline.unsentItems || 0

  // Items with something still to send; the rest were refused.
  const waiting = () => offline.waitingItems || 0

  async function complete(options) {
    asking.value = false
    await (options ? auth.logout(options) : auth.logout())
    await finish()
  }

  async function signOut() {
    if (offline.enabled && unsent() > 0) {
      remaining.value = null
      asking.value = true

      return false
    }

    await complete()

    return true
  }

  // Signs out only if the send left nothing behind; otherwise stays and says so.
  async function sendThenSignOut() {
    busy.value = true
    cancelled = false

    try {
      await offline.sendNow()
    } catch {
      // The count below tells the truth about what is left.
    } finally {
      busy.value = false
    }

    // Closing the dialog while sending is a choice to stay signed in.
    if (cancelled) {
      return false
    }

    const left = unsent()

    if (left > 0) {
      remaining.value = left

      return false
    }

    await complete()

    return true
  }

  const signOutAnyway = () => complete({ keepUnsent: true })

  function stay() {
    cancelled = true
    asking.value = false
  }

  return { asking, busy, remaining, unsent, waiting, signOut, sendThenSignOut, signOutAnyway, stay }
}
