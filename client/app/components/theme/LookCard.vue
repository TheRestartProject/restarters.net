<script setup>
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import ColourField from '~/components/theme/ColourField.vue'
import LookSample from '~/components/theme/LookSample.vue'
import { useGroupsStore } from '~/stores/groups.js'
import { useNetworksStore } from '~/stores/networks.js'
import {
  SURFACES,
  contrast,
  deriveTheme,
  isAcceptableAccent,
  isAcceptableHighlight,
  normaliseHex,
} from '~/utils/themeColours.js'

// The "Look" card on a group's and a network's edit page: the colours (and, for
// a network, the look its site starts in, whether it shows its own logo, and
// whether its groups' colours show), a live sample in both looks, and its own
// Save. The acceptance rules are the server's (utils/themeColours.js shares a
// fixture with it), so a colour that would be refused is said so before saving.
const props = defineProps({
  kind: { type: String, required: true, validator: (value) => ['group', 'network'].includes(value) },
  id: { type: Number, required: true },
  // The saved theme: { accent?, highlight?, preset?, logo?, groups? } or null.
  theme: { type: Object, default: null },
  // Whether the network has uploaded a logo (network only).
  hasLogo: { type: Boolean, default: false },
})

const { t } = useI18n()
const groupsStore = useGroupsStore()
const networksStore = useNetworksStore()

const isNetwork = computed(() => props.kind === 'network')

const DEFAULT_ACCENT = '#0394a6'
const DEFAULT_HIGHLIGHT = '#ffbe5f'

const accent = ref('')
const highlight = ref('')
const preset = ref('classic')
const useLogo = ref(false)
const groupsOwn = ref(true)

function reset() {
  accent.value = props.theme?.accent ?? ''
  highlight.value = props.theme?.highlight ?? ''
  preset.value = props.theme?.preset === 'modern' ? 'modern' : 'classic'
  useLogo.value = props.theme?.logo === true && props.hasLogo
  groupsOwn.value = props.theme?.groups !== false
}

reset()

// Typed text -> lower-case #rrggbb, or null while it is empty or not a colour.
// A missing # and the short form are forgiven; the server only ever sees six digits.
function toHex(text) {
  const trimmed = text.trim()

  return normaliseHex(/^[0-9a-f]{3}$|^[0-9a-f]{6}$/i.test(trimmed) ? `#${trimmed}` : trimmed)
}

const accentHex = computed(() => toHex(accent.value))
const highlightHex = computed(() => toHex(highlight.value))

function problem(text, hex, acceptable, pale) {
  if (text.trim() === '') {
    return ''
  }

  if (!hex) {
    return t('client.theme.look.hex_invalid')
  }

  return acceptable(hex) ? '' : pale
}

const accentError = computed(() => problem(accent.value, accentHex.value, isAcceptableAccent, t('client.theme.look.too_pale')))
const highlightError = computed(() => problem(highlight.value, highlightHex.value, isAcceptableHighlight, t('client.theme.look.too_pale')))

// What the card would save.
const draft = computed(() => {
  const out = { accent: accentHex.value, highlight: highlightHex.value }

  if (isNetwork.value) {
    out.preset = preset.value
    out.logo = props.hasLogo && useLogo.value
    out.groups = groupsOwn.value
  }

  return out
})

const saved = computed(() => {
  const out = { accent: toHex(props.theme?.accent ?? ''), highlight: toHex(props.theme?.highlight ?? '') }

  if (isNetwork.value) {
    out.preset = props.theme?.preset === 'modern' ? 'modern' : 'classic'
    out.logo = props.theme?.logo === true && props.hasLogo
    out.groups = props.theme?.groups !== false
  }

  return out
})

// A save (or a reload) hands back the stored theme; the fields follow it. Only a
// change in what is saved counts: the host replaces the object (and a logo upload
// flips hasLogo) without the colours changing, and that must not wipe a draft.
watch(() => JSON.stringify(saved.value), reset)

const dirty = computed(() => JSON.stringify(draft.value) !== JSON.stringify(saved.value))
const invalid = computed(() => !!accentError.value || !!highlightError.value)

// The sample uses only colours that would be accepted.
const sampleColours = computed(() => {
  const colours = {}

  if (accentHex.value && isAcceptableAccent(accentHex.value)) {
    colours.accent = accentHex.value
  }

  if (highlightHex.value && isAcceptableHighlight(highlightHex.value)) {
    colours.highlight = highlightHex.value
  }

  return colours
})

// Text on the main or highlight fill is only as readable as the fill allows.
const contrastWarnings = computed(() => {
  const found = new Set()

  for (const surface of Object.values(SURFACES)) {
    const d = deriveTheme(sampleColours.value, surface)

    for (const [fill, on, what] of [
      ['--rs-accent', '--rs-accent-on', 'contrast_main'],
      ['--rs-highlight', '--rs-highlight-on', 'contrast_highlight'],
    ]) {
      if (!d[fill]) {
        continue
      }

      const ratio = Math.round(contrast(d[on], d[fill]) * 10) / 10

      if (ratio < 4.5) {
        found.add(t('client.theme.look.contrast_low', { what: t(`client.theme.look.${what}`), ratio }))
      }
    }
  }

  return [...found]
})

// A saved message belongs to the values it was saved with.
watch(() => JSON.stringify(draft.value), () => { savedMessage.value = false })

const submitted = ref(false)
const saving = ref(false)
const savedMessage = ref(false)
const failures = ref([])

// The messages the server gave for a refused save, else a general one. With
// no signal nothing reached the server: say so, as the rest of the app does.
function messagesFrom(error) {
  if (error?.offline === true) {
    return [t('client.offline.needs_connection')]
  }

  const fields = Object.values(error?.data?.errors ?? {}).flat().filter((m) => typeof m === 'string')

  if (fields.length > 0) {
    return fields
  }

  return [error?.status === 422 && error?.message ? error.message : t('client.theme.look.failed')]
}

async function save() {
  submitted.value = true
  savedMessage.value = false
  failures.value = []

  if (invalid.value || !dirty.value || saving.value) {
    return
  }

  saving.value = true

  try {
    const store = isNetwork.value ? networksStore : groupsStore
    await store.updateTheme(props.id, { ...draft.value })
    savedMessage.value = true
    submitted.value = false
  } catch (error) {
    failures.value = messagesFrom(error)
  } finally {
    saving.value = false
  }
}

const logoHintId = computed(() => `look-${props.kind}-logo-hint`)
</script>

<template>
  <section :aria-labelledby="`look-${kind}-title`" class="look-card" :data-testid="`look-card-${kind}`">
    <h2 :id="`look-${kind}-title`" class="h4">{{ t('client.theme.look.title') }}</h2>
    <p>{{ t(`client.theme.look.intro_${kind}`) }}</p>

    <form novalidate @submit.prevent="save">
      <ColourField
        :id="`look-${kind}-accent`"
        v-model="accent"
        :label="t('client.theme.look.main_colour')"
        :hint="t('client.theme.look.main_hint')"
        :fallback="DEFAULT_ACCENT"
        :hex="accentHex"
        :error="accentError"
        :submitted="submitted"
      />
      <ColourField
        :id="`look-${kind}-highlight`"
        v-model="highlight"
        :label="t('client.theme.look.highlight_colour')"
        :hint="t('client.theme.look.highlight_hint')"
        :fallback="DEFAULT_HIGHLIGHT"
        :hex="highlightHex"
        :error="highlightError"
        :submitted="submitted"
      />

      <template v-if="isNetwork">
        <fieldset class="mb-3" data-testid="look-preset">
          <legend class="form-label fs-6">{{ t('client.theme.look.start_title') }}</legend>
          <!-- Each choice is a flex row: the site's check rows float the box,
               and a long label then drops under it on a phone. -->
          <div v-for="option in ['classic', 'modern']" :key="option" class="form-check d-flex align-items-start">
            <input
              :id="`look-${kind}-preset-${option}`"
              v-model="preset"
              type="radio"
              class="form-check-input flex-shrink-0 mt-1"
              :name="`look-${kind}-preset`"
              :value="option"
              :data-testid="`look-preset-${option}`"
            >
            <label class="form-check-label" :for="`look-${kind}-preset-${option}`">{{ t(`client.theme.look.preset_${option}`) }}</label>
          </div>
          <small class="form-text text-muted d-block">{{ t('client.theme.look.start_help') }}</small>
        </fieldset>

        <div class="form-check d-flex align-items-start mb-1">
          <input
            :id="`look-${kind}-logo`"
            v-model="useLogo"
            type="checkbox"
            class="form-check-input flex-shrink-0 mt-1"
            :disabled="!hasLogo"
            :aria-describedby="hasLogo ? undefined : logoHintId"
            data-testid="look-logo"
          >
          <label class="form-check-label" :for="`look-${kind}-logo`">{{ t('client.theme.look.show_logo') }}</label>
        </div>
        <small v-if="!hasLogo" :id="logoHintId" class="form-text text-muted d-block mb-3" data-testid="look-logo-hint">
          {{ t('client.theme.look.logo_hint') }}
        </small>

        <div class="form-check d-flex align-items-start mb-3 mt-2">
          <input
            :id="`look-${kind}-groups`"
            v-model="groupsOwn"
            type="checkbox"
            class="form-check-input flex-shrink-0 mt-1"
            data-testid="look-groups"
          >
          <label class="form-check-label" :for="`look-${kind}-groups`">{{ t('client.theme.look.groups_own') }}</label>
        </div>
      </template>

      <div class="mb-3" data-testid="look-sample">
        <h3 class="h6">{{ t('client.theme.look.sample_title') }}</h3>
        <div class="row g-3">
          <div class="col-md-6"><LookSample look="classic" :colours="sampleColours" /></div>
          <div class="col-md-6"><LookSample look="modern" :colours="sampleColours" /></div>
        </div>
        <p
          v-for="message in contrastWarnings"
          :key="message"
          class="text-muted mt-2 mb-0"
          data-testid="look-contrast"
        >
          {{ message }}
        </p>
      </div>

      <p v-if="isNetwork" class="text-muted" data-testid="look-network-help">{{ t('client.theme.look.network_help') }}</p>

      <BAlert v-if="savedMessage" :model-value="true" variant="success" class="mt-2" :data-testid="`look-${kind}-saved`">
        {{ t('client.theme.look.saved') }}
      </BAlert>
      <BAlert v-if="failures.length" :model-value="true" variant="danger" class="mt-2" :data-testid="`look-${kind}-failed`">
        <p v-for="message in failures" :key="message" class="mb-0">{{ message }}</p>
      </BAlert>

      <div class="mt-2">
        <BButton type="submit" variant="primary" :disabled="saving || !dirty" :data-testid="`look-${kind}-save`">
          {{ t('client.theme.look.save') }}
        </BButton>
      </div>
    </form>
  </section>
</template>

<style scoped>
/* The box of a choice that is not picked has to be seen as well. A box that
   is switched off stays faint. */
.look-card .form-check-input:not(:checked):not(:disabled) {
  border-color: var(--rs-muted);
}
</style>
