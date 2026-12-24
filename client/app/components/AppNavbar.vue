<script setup>
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useSessionStore } from '~/stores/session.js'
import { useOfflineStore } from '~/stores/offline.js'
import { useAuth } from '~/composables/useAuth.js'
import { useSsoBridge } from '~/composables/useSsoBridge.js'
import { useUploadedImageUrl } from '~/composables/useUploadedImageUrl.js'
import SiteLogo from './SiteLogo.vue'
import IconTalk from './icons/IconTalk.vue'
import IconFixometer from './icons/IconFixometer.vue'
import IconEvents from './icons/IconEvents.vue'
import IconGroups from './icons/IconGroups.vue'
import IconWiki from './icons/IconWiki.vue'
import IconAdmin from './icons/IconAdmin.vue'
import AppNotifications from './AppNotifications.vue'
import { useSignOutFlow } from './offline/signOutFlow.js'

// Driven entirely by the session store (design.md §6.2 task brief): a null
// session user renders login/join links, otherwise role-conditional items
// (admin menu for Administrators, network-coordinator link) plus the user
// dropdown and the notifications badges. Talk/Wiki route through the SSO
// bridge (design.md §4.3, useSsoBridge) on click - the plain href stays as
// a fallback for open-in-new-tab/right-click, but lands unauthenticated
// there since a fresh ticket can only be minted on click.
// The dialog is only ever asked for when items wait on the phone.
const SignOutDialog = defineAsyncComponent(() => import('./offline/SignOutDialog.vue'))

const { t } = useI18n()
const sessionStore = useSessionStore()
const offlineStore = useOfflineStore()
const { hasRole } = useAuth()
const { goTo } = useSsoBridge()

const user = computed(() => sessionStore.user)
const config = computed(() => sessionStore.config || {})

// navbar.blade.php:106-110 - the user's profile thumbnail, or the
// placeholder when they have none. The placeholder is bound (not static) so
// Vite's SFC asset-URL transform doesn't try to resolve it as a build-time
// module import - it's a runtime request for a public/ asset.
const { uploadedImageUrl } = useUploadedImageUrl()
const avatarSrc = computed(() => uploadedImageUrl(user.value?.avatar_url) || '/images/placeholder-avatar.webp')

const menuOpen = ref(false)

function toggleMenu() {
  menuOpen.value = !menuOpen.value
}

function closeMenu() {
  menuOpen.value = false
}

// "Saved on this phone", from the account menu (the app only).
function openSaved() {
  closeMenu()
  offlineStore.openSheet()
}

const isAdministrator = computed(() => hasRole('Administrator'))
const isNetworkCoordinator = computed(() => hasRole('NetworkCoordinator'))

const singleNetwork = computed(() => {
  const networks = user.value?.networks || []
  return networks.length === 1 ? networks[0] : null
})

// With items still waiting on the phone the person is asked first (see
// offline/signOutFlow.js); otherwise this is the plain sign-out.
const signOutFlow = useSignOutFlow(() => navigateTo('/login'))

async function logout() {
  closeMenu()
  await signOutFlow.signOut()
}

// Mirrors legacy navbar.blade.php's Talk link:
// `${DISCOURSE_URL}/session/sso?return_path=${DISCOURSE_URL}`.
function goToTalk() {
  const base = config.value.discourse_url
  if (!base) {
    return
  }

  goTo(`${base}/session/sso?return_path=${encodeURIComponent(base)}`)
}

function goToWiki() {
  const base = config.value.wiki_url
  if (!base) {
    return
  }

  goTo(base)
}

// Hide-on-scroll for the mobile bottom bar (#nav-left), matching legacy's
// resources/js/app.js scroll listener: hides on scroll down, reappears on
// scroll up, ignores momentum/rubber-band overscroll (a negative reading).
// No minimum-distance threshold - legacy's own comparison doesn't have one
// either, just direction. `.nav-left--hidden`'s transform is itself nested
// inside `_navigation-bar.scss`'s `@include media-breakpoint-down(md)`
// block, so it has no visual effect at wider viewports regardless - the
// width check below is purely to skip the (otherwise harmless) work there,
// not to fix a bug. 992 is Bootstrap's lg start, i.e. the same cutoff that
// mixin compiles to.
const MOBILE_NAV_BREAKPOINT = 992
const navHidden = ref(false)
// Legacy seeds this with the boolean `true` (coerces to 1 in the `<`
// comparison below); 0 is the numeric equivalent for every reachable case -
// a scroll event can't fire from position 0 to something lower - without
// the odd-looking non-numeric initial value.
let lastScrollPosition = 0
let scrollTicking = false

function updateNavVisibility() {
  scrollTicking = false

  if (window.innerWidth >= MOBILE_NAV_BREAKPOINT) {
    return
  }

  const currentScrollPosition = window.pageYOffset || document.documentElement.scrollTop
  if (currentScrollPosition < 0) {
    return
  }

  navHidden.value = currentScrollPosition >= lastScrollPosition
  lastScrollPosition = currentScrollPosition
}

function onScroll() {
  if (scrollTicking) return
  scrollTicking = true
  window.requestAnimationFrame(updateNavVisibility)
}

onMounted(() => {
  window.addEventListener('scroll', onScroll, { passive: true })
})

onUnmounted(() => {
  window.removeEventListener('scroll', onScroll)
})
</script>

<template>
  <nav class="nav-wrapper ps-0 pe-0" data-testid="app-navbar">
    <!-- navbar.blade.php swaps the mark at md: includes/logo (the wordmark)
         inside `d-none d-md-block`, includes/logo-plain (the compact power
         mark alone) inside its mobile counterpart. We showed the full
         wordmark at every width, which is what pushes the header wide enough
         to clip on a phone. -->
    <NuxtLink to="/" class="icon-brand" data-testid="nav-logo">
      <span class="d-none d-md-block">
        <SiteLogo />
      </span>
      <img
        src="/images/logo_mini.png"
        alt=""
        width="41"
        height="49"
        class="d-block d-md-none"
        data-testid="nav-logo-compact"
      >
    </NuxtLink>

    <ul
      id="nav-left"
      class="nav-left d-flex justify-content-between w-100 pe-md-3"
      :class="{ 'nav-left--hidden': navHidden }"
      data-testid="nav-left"
    >
      <li>
        <a :href="config.discourse_url || '#'" rel="noopener noreferrer" data-testid="nav-talk" @click.prevent="goToTalk">
          <IconTalk />
          <span>{{ t('general.menu_discourse') }}</span>
        </a>
      </li>
      <li>
        <NuxtLink to="/fixometer" data-testid="nav-fixometer">
          <IconFixometer />
          <span>{{ t('general.menu_fixometer') }}</span>
        </NuxtLink>
      </li>
      <li>
        <NuxtLink to="/party" data-testid="nav-events">
          <IconEvents />
          <span>{{ t('general.menu_events') }}</span>
        </NuxtLink>
      </li>
      <li>
        <NuxtLink to="/group" data-testid="nav-groups">
          <IconGroups />
          <span>{{ t('general.menu_groups') }}</span>
        </NuxtLink>
      </li>
      <li>
        <a :href="config.wiki_url || '#'" rel="noopener noreferrer" data-testid="nav-wiki" @click.prevent="goToWiki">
          <IconWiki />
          <span>{{ t('general.menu_wiki') }}</span>
        </a>
      </li>
    </ul>

    <ul class="nav-right">
      <template v-if="!user">
        <li>
          <NuxtLink to="/login" class="btn btn-outline-dark" data-testid="nav-login">
            {{ t('login.login_title') }}
          </NuxtLink>
        </li>
        <li>
          <NuxtLink to="/user/register" class="btn btn-dark" data-testid="nav-join">
            {{ t('login.join_title_short') }}
          </NuxtLink>
        </li>
      </template>
      <template v-else>
        <li data-testid="nav-notifications">
          <AppNotifications />
        </li>

        <li class="nav-item dropdown">
          <button
            id="navbarDropdown"
            type="button"
            class="nav-link dropdown-toggle"
            aria-haspopup="true"
            :aria-expanded="menuOpen"
            :aria-label="t('client.nav.toggle_account_nav')"
            data-testid="nav-user-menu"
            @click="toggleMenu"
          >
            <img :src="avatarSrc" :alt="t('client.nav.avatar_alt', { name: user.name })" class="avatar">
          </button>

          <div
            id="account-nav"
            class="dropdown-menu navbar-dropdown"
            :class="{ show: menuOpen }"
            aria-labelledby="navbarDropdown"
          >
            <ul>
              <li v-if="isAdministrator" data-testid="nav-admin-menu">
                <span><IconAdmin /> {{ t('client.nav.administrator') }}</span>
                <ul>
                  <li>
                    <NuxtLink to="/brands" data-testid="nav-admin-brands" @click="closeMenu">
                      {{ t('client.nav.brands') }}
                    </NuxtLink>
                  </li>
                  <li>
                    <NuxtLink to="/skills" data-testid="nav-admin-skills" @click="closeMenu">
                      {{ t('client.nav.skills') }}
                    </NuxtLink>
                  </li>
                  <li>
                    <NuxtLink to="/tags" data-testid="nav-admin-tags" @click="closeMenu">
                      {{ t('client.nav.group_tags') }}
                    </NuxtLink>
                  </li>
                  <li>
                    <NuxtLink to="/category" data-testid="nav-admin-categories" @click="closeMenu">
                      {{ t('client.nav.categories') }}
                    </NuxtLink>
                  </li>
                  <li>
                    <NuxtLink to="/user/all" data-testid="nav-admin-users" @click="closeMenu">
                      {{ t('client.nav.users') }}
                    </NuxtLink>
                  </li>
                  <li>
                    <NuxtLink to="/role" data-testid="nav-admin-roles" @click="closeMenu">
                      {{ t('client.nav.roles') }}
                    </NuxtLink>
                  </li>
                  <li>
                    <NuxtLink to="/networks" data-testid="nav-admin-networks" @click="closeMenu">
                      {{ t('networks.general.networks') }}
                    </NuxtLink>
                  </li>
                </ul>
              </li>

              <li v-else-if="isNetworkCoordinator" data-testid="nav-network-coordinator-menu">
                <NuxtLink
                  :to="singleNetwork ? `/networks/${singleNetwork.id}` : '/networks'"
                  data-testid="nav-networks"
                  @click="closeMenu"
                >
                  {{ t('networks.general.networks') }}
                </NuxtLink>
              </li>

              <li>
                <ul>
                  <li>
                    <NuxtLink to="/dashboard" data-testid="nav-dashboard" @click="closeMenu">
                      {{ t('client.nav.dashboard') }}
                    </NuxtLink>
                  </li>
                  <li>
                    <NuxtLink :to="`/profile/edit/${user.id}`" data-testid="nav-profile" @click="closeMenu">
                      {{ t('general.profile') }}
                    </NuxtLink>
                  </li>
                  <li>
                    <NuxtLink
                      :to="`/profile/edit/${user.id}#change-password`"
                      data-testid="nav-change-password"
                      @click="closeMenu"
                    >
                      {{ t('auth.change_password') }}
                    </NuxtLink>
                  </li>
                  <li v-if="offlineStore.enabled">
                    <!-- Only in the app (the offline layer is on): what is
                         saved for use without signal, and what is waiting. The
                         status bar opens the same sheet, but it is hidden when
                         all is well, which is when a host checks before a
                         session. A link like its siblings, as "Logout" is; a
                         link answers Enter by itself, a button also Space. -->
                    <a
                      href="#"
                      role="button"
                      data-testid="nav-saved-on-phone"
                      @click.prevent="openSaved"
                      @keydown.space.prevent="openSaved"
                    >
                      {{ t('client.offline.sheet.title') }}
                    </a>
                  </li>
                  <li>
                    <!-- A link like its siblings (live: <a href="/logout">), not a
                         .btn-link button, which picked up button padding, size
                         and the teal link colour. -->
                    <a href="/logout" data-testid="nav-logout" @click.prevent="logout">
                      {{ t('general.logout') }}
                    </a>
                  </li>
                </ul>
              </li>
            </ul>
          </div>
        </li>
      </template>
    </ul>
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
      @stay="signOutFlow.stay"
    />
  </nav>
</template>
