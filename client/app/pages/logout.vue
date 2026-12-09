<script setup>
import { defineAsyncComponent, onMounted } from 'vue'
import { useSignOutFlow } from '~/components/offline/signOutFlow.js'
import { useOfflineStore } from '~/stores/offline.js'

// /logout was a Laravel route on live. The wiki's user menu links to it (UserController::getUserMenus), and so
// does the navbar's Logout, which handles a plain click itself but not one opened in a new tab. Logs out and goes
// to the login page, as the navbar does. With items still waiting on the phone it asks first, like the navbar.
// The dialog is only ever asked for when items wait on the phone.
const SignOutDialog = defineAsyncComponent(() => import('~/components/offline/SignOutDialog.vue'))
const offlineStore = useOfflineStore()
const signOutFlow = useSignOutFlow(() => navigateTo('/login', { replace: true }))

// Staying means not being on a sign-out page any more.
async function stay() {
  signOutFlow.stay()
  await navigateTo('/', { replace: true })
}

onMounted(() => signOutFlow.signOut())
</script>

<template>
  <div data-testid="logout-page">
    <SignOutDialog
      v-if="signOutFlow.asking.value"
      :model-value="true"
      :count="signOutFlow.unsent()"
      :online="offlineStore.online"
      :busy="signOutFlow.busy.value"
      :remaining="signOutFlow.remaining.value"
      :waiting="signOutFlow.waiting()"
      @send="signOutFlow.sendThenSignOut"
      @anyway="signOutFlow.signOutAnyway"
      @stay="stay"
    />
  </div>
</template>
