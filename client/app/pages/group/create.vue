<script setup>
import { computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import GroupForm from '~/components/groups/GroupForm.vue'
import { useAuthStore } from '~/stores/auth.js'
import { useSessionStore } from '~/stores/session.js'

// /group/create - resources/views/group/create.blade.php +
// GroupAddEditPage.vue (design.md §6.2 B6 task brief). The Blade page
// passes no can-approve/can-network/can-edit-tags props at all, so the
// admin-only panel (networks/tags/area/moderate) never appears here -
// GroupForm.vue only shows it in edit mode.
definePageMeta({ auth: true })

const { t } = useI18n()
useHead({ title: t('general.new_group') })

// The API refuses to create a group until the email address is confirmed, so
// say so up front rather than after the whole form has been filled in. The
// person may have confirmed in another tab or on another device since this
// tab loaded, so check again before saying it.
const authStore = useAuthStore()
const unconfirmed = computed(() => authStore.user?.email_confirmed === false)

onMounted(() => {
  if (unconfirmed.value) {
    useSessionStore().fetch().catch(() => {})
  }
})

// GroupCreateTest.php::testCreate + legacy window.location = '/group/edit/'
// + id: on success the user lands on the edit page for the group they just
// created (design.md §6.2 B6 task brief point 4 - "legacy behaviour
// Playwright expects: URL **/edit/**").
async function onCreated(id) {
  await navigateTo(`/group/edit/${id}`)
}
</script>

<template>
  <div class="container py-4" data-testid="group-create-page">
    <div class="row justify-content-center">
      <div class="col-lg-12">
        <!-- resources/views/group/create.blade.php's b-card.box (findings/
             parity-v2/group-forms.md #2): white bg, hard offset
             drop-shadow, 1px solid black border, square corners. -->
        <div class="group-create-box">
          <h1>{{ t('general.new_group') }}</h1>
          <p v-if="unconfirmed" class="alert alert-warning" data-testid="group-create-unconfirmed">
            {{ t('client.confirm_email.needed_to_create_group') }}
          </p>
          <template v-else>
            <p>{{ t('groups.add_groups_content') }}</p>

            <GroupForm @created="onCreated" />
          </template>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.group-create-box {
  background-color: #fff;
  border: 1px solid #222;
  box-shadow: 5px 5px #222;
  border-radius: 0;
  margin-top: 1.5rem;
  padding: 1.5rem;
}
</style>
