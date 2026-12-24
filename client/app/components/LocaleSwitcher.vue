<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '~/stores/auth.js'
import { useSessionStore } from '~/stores/session.js'

// Live's language menu (config/laravellocalization.php order; nuxt.config.ts
// i18n.locales). Native names are not translated (a French speaker still
// needs to see "Français" while browsing in English to find it).
const LOCALES = [
  { code: 'de', native: 'Deutsch' },
  { code: 'en', native: 'English' },
  { code: 'es', native: 'Español' },
  { code: 'fr', native: 'Français' },
  { code: 'fr-BE', native: 'Français (Belgique)' },
  { code: 'it', native: 'Italiano' },
  { code: 'nl', native: 'Nederlands' },
  { code: 'nl-BE', native: 'Nederlands (België)' },
]

// @nuxtjs/i18n extends the shared vue-i18n composer returned by useI18n()
// with setLocale()/locale (design.md §7) at runtime inside a real Nuxt
// app - `import { useI18n } from 'vue-i18n'` resolves to that same
// extended composer there. In Vitest, components mount against a bare
// vue-i18n instance (tests/setup.ts) with no such extension, so
// locale-*switching* goes through useNuxtApp().$i18n instead - the same
// escape hatch app/plugins/api.ts already uses for its getLocale() -
// which keeps this testable via the existing
// vi.stubGlobal('useNuxtApp', ...) convention. t() still comes from
// vue-i18n directly like every other component.
const { t } = useI18n()
const authStore = useAuthStore()
const sessionStore = useSessionStore()

const nuxtApp = useNuxtApp()

const current = computed(() => nuxtApp.$i18n?.locale?.value ?? 'en')
const currentLabel = computed(() => LOCALES.find((l) => l.code === current.value)?.native ?? current.value)

const open = ref(false)

function toggle() {
  open.value = !open.value
}

function close() {
  open.value = false
}

// As Bootstrap's dropdown on live: a click anywhere else, or Escape, closes the menu.
const root = ref(null)

function onDocumentClick(event) {
  if (open.value && root.value && !root.value.contains(event.target)) {
    close()
  }
}

function onKeydown(event) {
  if (open.value && event.key === 'Escape') {
    close()
  }
}

onMounted(() => {
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('click', onDocumentClick)
  document.removeEventListener('keydown', onKeydown)
})

async function choose(code) {
  close()

  if (code === current.value) {
    return
  }

  if (nuxtApp.$i18n?.setLocale) {
    await nuxtApp.$i18n.setLocale(code)
  }

  // PATCH /api/v2/session persists the choice to the account (auth
  // required server-side - SessionController@patchSessionv2) - guests
  // just keep the client-side switch + its cookie (nuxt.config.ts
  // detectBrowserLanguage.useCookie).
  if (authStore.loggedIn) {
    try {
      await sessionStore.saveLocale(code)
    } catch {
      // Best-effort: the UI has already switched locale regardless.
    }
  }
}
</script>

<template>
  <div ref="root" class="language-bar" :class="{ show: open }" data-testid="locale-switcher">
    <div class="d-none" data-testid="locale-current">{{ current }}</div>

    <button
      type="button"
      class="btn btn-outline-secondary dropdown-toggle"
      :aria-label="t('client.locale_switcher.label')"
      aria-haspopup="true"
      :aria-expanded="open"
      data-testid="locale-toggle"
      @click="toggle"
    >
      <svg width="17" height="17" viewBox="0 0 71 71" xmlns="http://www.w3.org/2000/svg" fill-rule="evenodd" clip-rule="evenodd" stroke-linecap="round" stroke-linejoin="round" stroke-miterlimit="10" aria-hidden="true" focusable="false">
        <path d="M9.295 56.098C4.481 50.294 1.666 42.8 1.666 34.658 1.666 15.529 17.195 0 36.323 0c19.129 0 34.658 15.529 34.658 34.658 0 19.128-15.529 34.657-34.658 34.657-6.388 0-12.375-1.732-17.312-4.804l2.914-1.816-11.063-11.182-1.567 4.585z" fill="#0394a6"/><path d="M9.295 56.098c2.66 3.447 5.964 6.355 9.716 8.413-4.997 3.043-10.844 4.514-17.345 4.804 3.723-3.808 6.285-8.163 7.629-13.217z" fill="#0394a6"/><path d="M9.439 54.438l.105.012.103.019.102.026.1.031.098.039.095.044.093.05.089.056.086.061.081.066.077.072.072.076.067.081.246.314.243.304.246.3.248.294.254.294.256.29.26.286.262.283.266.279.269.276.273.272.276.27.276.263.283.261.285.258.287.253.292.25.292.245.296.241.3.238.301.232.306.229.307.226.309.22.312.215.316.211.318.208.321.203.323.198.324.193.328.188.341.19.091.055.087.06.083.065.079.071.074.076.07.08.063.084.059.088.053.092.047.095.041.098.034.1.028.102.021.104.015.104.009.106.001.106-.005.105-.012.106-.019.104-.025.103-.032.101-.038.098-.044.097-.05.093-.056.089-.062.087-.066.082-.072.077-.077.073-.081.068-.086.062-.089.057-.484.289-.503.287-.509.278-.514.267-.516.258-.524.249-.527.239-.532.23-.537.221-.54.211-.546.203-.552.194-.555.184-.558.176-.562.166-.567.159-.572.15-.575.141-.579.132-.582.125-.587.116-.591.109-.596.1-.598.092-.602.084-.606.077-.608.068-.615.062-.615.053-.621.047-.623.039-.617.031-.105.002-.104-.005-.105-.011-.103-.017-.102-.024-.1-.031-.098-.037-.095-.042-.093-.049-.09-.054-.086-.06-.081-.065-.078-.071-.073-.074-.068-.08-.064-.083-.057-.088-.053-.091-.046-.093-.04-.097-.035-.099-.028-.101-.021-.102-.016-.104-.008-.104L0 69.295l.005-.104.01-.104.018-.104.024-.101.031-.101.036-.098.043-.096.049-.092.054-.09.06-.085.065-.083.07-.077.337-.35.323-.346.317-.347.308-.349.302-.353.294-.355.289-.359.281-.361.277-.366.267-.365.261-.371.256-.376.249-.376.241-.378.234-.383.23-.389.221-.388.214-.393.211-.399.201-.398.194-.403.19-.408.181-.41.177-.415.167-.416.163-.425.157-.426.148-.427.143-.434.135-.435.128-.442.127-.462.032-.1.037-.099.043-.096.05-.092.055-.09.061-.086.066-.081.071-.078.076-.073.08-.068.085-.062.088-.058.091-.051.095-.046.097-.04.1-.033.102-.027.103-.021.104-.014.105-.007.105-.001.105.006zm-.273 2.132l-.137.467-.144.464-.151.46-.158.455-.165.452-.172.448-.179.444-.187.44-.193.436-.2.432-.208.429-.215.424-.221.421-.228.418-.236.414-.242.41-.249.406-.256.403-.264.399-.27.396-.277.392-.284.389-.29.385-.298.382-.305.378-.311.376-.319.371-.325.369-.332.365-.339.362-.345.358.607-.03.604-.038.6-.045.596-.052.592-.059.587-.066.584-.074.58-.081.576-.089.571-.096.567-.104.563-.111.559-.12.555-.127.55-.135.545-.143.542-.151.537-.159.532-.168.528-.175.524-.185.518-.192.514-.201.51-.209.505-.219.5-.226.495-.236.49-.245.486-.253.481-.263.476-.271.471-.281-.351-.195-.347-.201-.346-.205-.342-.21-.339-.215-.337-.219-.334-.224-.331-.229-.328-.233-.325-.238-.323-.242-.319-.246-.316-.251-.313-.255-.31-.259-.306-.263-.304-.268-.3-.271-.298-.275-.293-.28-.29-.283-.287-.287-.284-.29-.28-.295-.277-.297-.273-.302-.27-.305-.266-.308-.262-.312-.258-.315-.255-.318-.252-.322-.129.472z" fill="#0394a6"/><path d="M54.77 21.779c0-.792-.641-1.433-1.431-1.433H19.308c-.79 0-1.431.641-1.431 1.433v2.863c0 .787.641 1.429 1.431 1.429h34.031c.79 0 1.431-.642 1.431-1.429v-2.863zM54.77 32.663c0-.788-.641-1.43-1.431-1.43H19.308c-.79 0-1.431.642-1.431 1.43v2.862c0 .792.641 1.429 1.431 1.429h34.031c.79 0 1.431-.637 1.431-1.429v-2.862zM54.77 44.675c0-.792-.641-1.429-1.431-1.429H19.308c-.79 0-1.431.637-1.431 1.429v2.863c0 .787.641 1.429 1.431 1.429h34.031c.79 0 1.431-.642 1.431-1.429v-2.863z" fill="#fff"/><path d="M9.295 56.098l1.567-4.585 11.063 11.182-2.914 1.816c-3.799-2.169-7.126-5.021-9.716-8.413z" fill="#0394a6"/><path d="M10.989 49.85l.182.025.089.021.088.025.087.029.085.033.083.038.081.043.078.047.076.052.073.055.069.06.066.063L23.11 61.523l.062.066.058.069.055.073.05.075.046.078.042.08.038.083.033.084.028.086.023.088.02.088.013.09.009.09.005.09-.001.091-.006.09-.01.09-.015.089-.021.089-.025.087-.029.085-.035.084-.039.082-.043.08-.047.077-.052.074-.055.072-.06.068-.063.065-.066.062-.07.058-.073.054-.075.05-2.914 1.816-.078.045-.08.042-.083.037-.084.032-.085.028-.087.023-.089.018-.089.014-.09.009-.09.004-.09-.001-.09-.006-.089-.011-.089-.015-.088-.02-.087-.025-.085-.03-.083-.035-.082-.038-.079-.043-.363-.21-.37-.22-.365-.224-.363-.227-.36-.232-.358-.236-.353-.241-.349-.243-.349-.248-.345-.253-.34-.257-.335-.258-.335-.264-.331-.269-.326-.272-.325-.276-.319-.28-.313-.281-.314-.287-.308-.292-.306-.294-.3-.299-.296-.301-.294-.307-.287-.309-.285-.313-.279-.316-.277-.32-.272-.324-.267-.326-.264-.332-.252-.326-.054-.074-.05-.077-.045-.079-.041-.082-.036-.083-.032-.086-.027-.087-.023-.089-.017-.09-.012-.09-.008-.091-.002-.092.002-.091.008-.091.012-.09.018-.09.022-.088.027-.088 1.567-4.584.031-.086.037-.084.041-.082.046-.079.05-.077.054-.074.058-.071.061-.067.066-.064.069-.061.072-.056.075-.052.077-.049.081-.043.082-.038.085-.038.087-.029.088-.025.089-.021.09-.017.091-.008.091-.008h.092l.091.004zm-1.694 6.248l.245.317.249.313.254.31.257.307.262.303.266.3.269.297.275.294.277.29.282.287.285.283.289.28.294.276.296.273.301.269.304.266.307.263.311.258.314.255.318.251.321.248.325.244.327.24.332.237.333.232.338.229.34.225.343.221.346.217.349.214.352.209.355.205 2.914-1.816-11.063-11.182-1.567 4.585z" fill="#0394a6"/><path d="M2.133 67.702c0 .07.14.021.211.019.076-.001.152-.003.228-.01.413-.039.807-.167 1.198-.301.031-.01-.047.045-.074.062-.126.075-.124.058-.257.108-.287.109-.582.215-.855.357-.046.023-.091.048-.136.073-.035.02-.143.075-.107.057.091-.046.094-.182.152-.267.087-.125.131-.186.238-.279.26-.227.562-.331.822-.523.379-.279.685-.695.958-1.071.149-.204.379-.487.396-.755 0-.014-.015.022-.021.034a3.548 3.548 0 0 0-.072.157 3.6 3.6 0 0 0-.102.286c-.092.293-.17.695-.395.923-.648.655-1.422 1.169-1.993 1.903-.1.127-.185.268-.283.397-.001.001-.154.222-.101.253.026.014.14-.007.159-.008.318-.027.313-.033.627-.056.622-.045 1.248-.075 1.865-.174 1.009-.161 1.996-.525 2.982-.788.736-.196 1.488-.255 2.215-.506.957-.33 1.834-.857 2.788-1.193.508-.178 1.056-.248 1.581-.35a20.272 20.272 0 0 0 2.031-.532c.185-.056.18-.055.365-.119.372-.129.679-.307 1.004-.516.083-.053.362-.185.182-.258M6.527 64.676c0-.105-.129-.113-.18-.14M5.578 64.49c0-.082.075-.145.119-.213.209-.32.223-.302.42-.631.621-1.04 1.177-2.116 1.754-3.179.293-.539.64-1.04.961-1.562.078-.127.153-.257.22-.39.033-.064.14-.143.091-.195-.023-.025-.233.097-.211.138M22.928 63.252c-.009-.019-.118-.052-.125-.055-.164-.065-.334-.11-.499-.172-.582-.216-1.185-.42-1.72-.743-.439-.265-.409-.707-.573-1.155-.159-.438-.435-.809-.577-1.245M9.913 53.82c0 .048.016-.093.026-.139.013-.068.023-.136.04-.203.007-.029.099-.324.116-.373.072-.204.08-.195.158-.392.039-.098.072-.198.108-.298.028-.077.078-.227.105-.307l.064-.189c.032-.091.271-.544.432-.427.286.206.53.498.763.759.45.502.89 1.022 1.36 1.504.977 1.001 2.089 1.862 3.042 2.888.425.457.735.956 1.11 1.447.193.255.453.462.684.681.057.054.067.169.127.227M13.212 58.766c-.957.478-1.958.785-2.988 1.065-.159.043-.316.088-.48.1-.049.004-.135.035-.146-.013-.019-.085.272-.323.308-.356.446-.405 1.021-.684 1.549-.963.228-.121.471-.255.717-.341a.951.951 0 0 1 .371-.043c.004 0 .124.001.119.036-.001.004-.207-.064-.21-.064-.122-.037-.189-.051-.329-.085a12.316 12.316 0 0 1-1.862-.609c-.17-.071-.329-.159-.418-.327-.028-.052-.052-.106-.083-.156-.016-.029-.086-.089-.054-.082.034.007.149.125.156.132.198.199.394.416.585.62.782.835 1.48 1.749 2.135 2.685.17.243.345.5.545.72.033.037.067.072.102.107.027.028.056.055.084.082.071.068.062-.011.059-.113" fill="none" stroke="#0394a6" stroke-width="1.67"/><path d="M16.039 62.288c.032.04.163.009.199.003.182-.03.354-.062.532-.111.207-.057.414-.115.619-.177.107-.032.213-.067.318-.102.359-.121.701-.259 1.081-.291.119-.009.292-.036.389.057.134.128.097.405.097.563.001.515-.2.825-.722.927a3.741 3.741 0 0 1-.319.047c-.564.024-1.158.025-1.72-.039-.553-.063-1.148-.013-1.693-.13-.497-.105-.997-.434-1.258-.877-.154-.263-.25-.562-.364-.843-.264-.655-.471-1.325-.711-1.987a3.865 3.865 0 0 0-.563-1.035 9.726 9.726 0 0 1-.242-.333c-.01-.015-.102-.117-.102-.141" fill="none" stroke="#0394a6" stroke-width="1.67"/>
      </svg>
      {{ currentLabel }}
    </button>

    <div v-if="open" class="dropdown-menu show" data-testid="locale-menu">
      <button
        v-for="loc in LOCALES"
        :key="loc.code"
        type="button"
        class="dropdown-item"
        :data-testid="`locale-option-${loc.code}`"
        @click="choose(loc.code)"
      >
        {{ loc.native }}
      </button>
    </div>
  </div>
</template>

<style scoped lang="scss">
// Ported from resources/sass/_languages.scss's .language-bar (develop's
// footer language dropdown) - Bootstrap's real .btn-outline-secondary/
// .dropdown-toggle/.dropdown-menu/.dropdown-item classes provide the base
// look (globally imported, see assets/css/restarters.scss), these rules
// only carry the legacy overrides on top. media-breakpoint-up(lg) has no
// mixin available in a component-scoped stylesheet, so it's inlined as the
// bootstrap default lg breakpoint (992px).
.language-bar {
  position: relative;
  z-index: 1;
  background: var(--rs-nav-bg);
  border-top: 2px solid var(--rs-line);
  display: flex;
  align-content: center;
  justify-content: flex-start;
  flex-flow: row wrap;
  width: 100%;

  @media (min-width: 992px) {
    justify-content: flex-end;
  }

  .dropdown-menu {
    border: 0;
    width: 100%;
    border-radius: 0;
    margin: 0;
    padding: 0;
    box-shadow: var(--rs-shadow-sheet);
    background: transparent;
    bottom: 64px;
    transform: none !important;
    top: auto !important;

    @media (min-width: 992px) {
      left: auto !important;
      right: 0 !important;
      width: 190px;
    }

    // Above the bar, so the whole menu is on screen and the toggle stays
    // visible to close it again.
    &.show {
      bottom: 100%;
    }
  }

  .dropdown-item {
    font-weight: 600;
    padding: 5px 30px;
    display: block;
    width: 100%;
    text-align: left;
    background: var(--rs-paper);
    border: 0;
    color: inherit;

    @media (min-width: 992px) {
      padding: 5px 20px;
    }

    &:first-child {
      padding-top: 10px;
    }

    &:last-child {
      padding-bottom: 10px;
    }

    &:hover,
    &:focus {
      text-decoration: underline;
    }
  }

  button.dropdown-toggle {
    color: var(--rs-black);
    background: transparent;
    border: 0;
    border-radius: 0;
    padding: 22px 20px;
    display: block;

    @media (min-width: 992px) {
      border-left: 1px solid var(--rs-line) !important;
      padding-left: 50px;
      padding-right: 50px;
    }

    &:hover,
    &:focus,
    &:active {
      background-color: var(--rs-nav-bg) !important;
      color: var(--rs-black);
      box-shadow: none !important;
      border: 0;
      outline: 0;
    }

    &::after {
      transition: all ease-in-out 0.2s;
      position: relative;
      z-index: 1;
      right: -2px;
    }

    svg {
      position: relative;
      z-index: 1;
      left: -2px;
    }
  }

  &.show {
    > .btn-outline-secondary.dropdown-toggle {
      background-color: var(--rs-nav-bg) !important;
      color: var(--rs-black);
    }

    button.dropdown-toggle::after {
      transform: rotate(180deg);
    }
  }
}
</style>
