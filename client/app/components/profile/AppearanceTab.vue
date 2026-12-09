<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useThemeStore } from '~/stores/theme.js'

// Profile & preferences > Appearance. The look is a per-device choice kept in
// localStorage (stores/theme.js), not an account setting, so there is no Save
// button and no API call: picking an option applies it at once.
const { t } = useI18n()
const themeStore = useThemeStore()

// 'site' is "no explicit choice": the site's own look applies.
const selected = computed({
  get: () => themeStore.choice ?? 'site',
  set: (value) => themeStore.setChoice(value === 'site' ? null : value),
})

const siteLook = computed(() => (themeStore.siteTheme?.preset === 'modern' ? 'modern' : 'classic'))

// Each sample is drawn from these fixed styles, not from the tokens, so it
// shows its own look whichever look the page is in now.
const SAMPLES = {
  classic: {
    ground: { background: '#f5f7fa' },
    button: {
      background: '#fff',
      border: '1px solid #222',
      boxShadow: '4px 4px 0 0 #222',
      borderRadius: 0,
      padding: '8px 14px',
      font: '700 14px/1.13 Asap, sans-serif',
      letterSpacing: '1.2px',
      textTransform: 'uppercase',
      color: '#222',
    },
    text: { font: '400 15px/1.4 Asap, sans-serif', color: '#222' },
  },
  modern: {
    ground: { background: '#f4f6f5' },
    button: {
      background: '#006f80',
      border: '1px solid transparent',
      boxShadow: 'none',
      borderRadius: '8px',
      padding: '9px 16px',
      font: '600 14px/1.25 Asap, sans-serif',
      letterSpacing: 'normal',
      textTransform: 'none',
      color: '#fff',
    },
    text: { font: '400 15px/1.4 Asap, sans-serif', color: '#122b31' },
  },
}

const options = computed(() => [
  { id: 'site', look: siteLook.value },
  { id: 'classic', look: 'classic' },
  { id: 'modern', look: 'modern' },
])
</script>

<template>
  <div class="edit-panel" data-testid="appearance-tab">
    <h4>{{ t('client.theme.appearance.title') }}</h4>
    <p data-testid="appearance-device-note">{{ t('client.theme.appearance.intro') }}</p>

    <div role="radiogroup" :aria-label="t('client.theme.appearance.title')" data-testid="appearance-options">
      <div v-for="option in options" :key="option.id" class="form-check appearance-option">
        <input
          :id="`appearance-${option.id}`"
          v-model="selected"
          type="radio"
          class="form-check-input"
          name="appearance"
          :value="option.id"
          :data-testid="`appearance-option-${option.id}`"
        >
        <label class="form-check-label" :for="`appearance-${option.id}`">
          <strong>{{ t(`client.theme.appearance.${option.id}`) }}</strong>
          <span class="d-block text-muted fw-normal">{{ t(`client.theme.appearance.${option.id}_description`) }}</span>
        </label>
        <div
          class="appearance-sample"
          aria-hidden="true"
          :style="SAMPLES[option.look].ground"
          :data-sample-look="option.look"
          :data-testid="`appearance-sample-${option.id}`"
        >
          <span class="appearance-sample__button" :style="SAMPLES[option.look].button">{{ t('client.theme.appearance.sample_button') }}</span>
          <span :style="SAMPLES[option.look].text">{{ t('client.theme.appearance.sample_text') }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* A radio, with its name and description beside it and the sample under
   them. A grid, because the site's check rows float the box and let a long
   label drop underneath it, which on a phone left each radio on a line of
   its own. */
.appearance-option {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  align-items: start;
  margin-bottom: 20px;
}

.appearance-option .form-check-input {
  float: none;
  margin: 3px 10px 0 0;
}

/* The box of a choice that is not picked has to be seen as well. */
.appearance-option .form-check-input:not(:checked) {
  border-color: var(--rs-muted);
}

.appearance-sample {
  grid-column: 2;
  display: flex;
  align-items: center;
  gap: 16px;
  margin: 8px 0 0;
  padding: 14px 16px;
  max-width: 340px;
}

.appearance-sample__button {
  display: inline-block;
  flex: none;
}
</style>
