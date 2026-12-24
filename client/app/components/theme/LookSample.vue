<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { themeProperties } from '~/utils/themeColours.js'

// A small picture of one look wearing the colours being edited: a main button,
// a secondary button, a link, a tab and a highlighted panel. It draws itself
// from fixed values plus the colours deriveTheme works out, on its own element
// (inline custom properties, data-rs-theme on the wrapper), so it previews
// without touching the page it sits on and shows its own look whichever look
// the page is in now.
const props = defineProps({
  look: { type: String, required: true },
  // Only the colours that are set and acceptable: { accent?, highlight? }.
  colours: { type: Object, default: () => ({}) },
})

const { t } = useI18n()

const LOOKS = {
  classic: {
    page: '#f5f7fa',
    ink: '#222222',
    accent: '#0394a6',
    link: '#0394a6',
    highlight: '#ffbe5f',
    highlightOn: '#222222',
    highlightWash: '#fff2de',
    font: 'Asap, sans-serif',
  },
  modern: {
    page: '#f4f6f5',
    ink: '#122b31',
    accent: '#006f80',
    // Brand teal marks the tab; the deep teal carries text and the main button.
    mark: '#0394a6',
    link: '#006f80',
    highlight: '#ffbe5f',
    highlightOn: '#122b31',
    highlightWash: '#fff2de',
    font: 'Asap, sans-serif',
  },
}

const base = computed(() => LOOKS[props.look] ?? LOOKS.classic)
const modern = computed(() => props.look === 'modern')
const derived = computed(() => themeProperties(props.colours, props.look))

// What each part is drawn with: ours from deriveTheme where the colour is set,
// the look's own default where it is not.
const parts = computed(() => {
  const d = derived.value
  const b = base.value
  const accent = d['--rs-accent'] ?? b.accent

  return {
    accent,
    accentOn: d['--rs-accent-on'] ?? '#ffffff',
    mark: d['--rs-accent'] ?? b.mark ?? b.accent,
    link: d['--rs-link'] ?? b.link,
    highlight: d['--rs-highlight'] ?? b.highlight,
    highlightOn: d['--rs-highlight-on'] ?? b.highlightOn,
    highlightWash: d['--rs-highlight-wash'] ?? b.highlightWash,
  }
})

// The same properties as would go on <html>, here on the sample's own element.
const rootStyle = computed(() => ({
  ...derived.value,
  background: base.value.page,
  color: base.value.ink,
  font: `400 14px/1.4 ${base.value.font}`,
  padding: '12px',
  borderRadius: modern.value ? '14px' : '0',
  border: modern.value ? '1px solid #d5e0e2' : '1px solid #222222',
}))

const buttonShape = computed(() => ({
  display: 'inline-block',
  padding: modern.value ? '8px 14px' : '6px 12px',
  font: `${modern.value ? 600 : 700} 13px/1.25 ${base.value.font}`,
  borderRadius: modern.value ? '8px' : '0',
  textTransform: modern.value ? 'none' : 'uppercase',
  letterSpacing: modern.value ? 'normal' : '1px',
}))

// Classic's main button is white with a black outline and hard shadow; the
// accent shows on its other parts. Modern's is filled with the accent.
const mainStyle = computed(() => ({
  ...buttonShape.value,
  background: modern.value ? parts.value.accent : '#ffffff',
  color: modern.value ? parts.value.accentOn : '#222222',
  border: modern.value ? '1px solid transparent' : '1px solid #222222',
  boxShadow: modern.value ? 'none' : '3px 3px 0 0 #222222',
}))

const secondaryStyle = computed(() => ({
  ...buttonShape.value,
  background: parts.value.highlight,
  color: parts.value.highlightOn,
  border: modern.value ? '1px solid rgba(18, 43, 49, 0.18)' : '1px solid #222222',
  boxShadow: modern.value ? 'none' : '3px 3px 0 0 #222222',
}))

const linkStyle = computed(() => ({ color: parts.value.link, textDecoration: 'underline' }))

const tabStyle = computed(() => ({
  display: 'inline-block',
  padding: '4px 10px',
  fontWeight: 600,
  borderBottom: `${modern.value ? 3 : 5}px solid ${parts.value.mark}`,
}))

const panelStyle = computed(() => ({
  background: parts.value.highlightWash,
  border: `1px solid ${parts.value.highlight}`,
  borderRadius: modern.value ? '14px' : '0',
  padding: '8px 10px',
}))
</script>

<template>
  <figure
    class="look-sample mb-0"
    :data-rs-theme="modern ? 'modern' : undefined"
    :data-testid="`look-sample-${look}`"
  >
    <figcaption class="look-sample__caption">{{ t(`client.theme.look.sample_${look}`) }}</figcaption>
    <div :style="rootStyle" class="look-sample__body" data-testid="look-sample-body">
      <div class="d-flex flex-wrap gap-2 mb-2">
        <span :style="mainStyle" data-testid="look-sample-main">{{ t('client.theme.look.sample_main') }}</span>
        <span :style="secondaryStyle" data-testid="look-sample-secondary">{{ t('client.theme.look.sample_secondary') }}</span>
      </div>
      <p class="mb-2"><span :style="linkStyle" data-testid="look-sample-link">{{ t('client.theme.look.sample_link') }}</span></p>
      <p class="mb-2"><span :style="tabStyle" data-testid="look-sample-tab">{{ t('client.theme.look.sample_tab') }}</span></p>
      <div :style="panelStyle" data-testid="look-sample-panel">{{ t('client.theme.look.sample_panel') }}</div>
    </div>
  </figure>
</template>

<style scoped>
.look-sample__caption {
  font-weight: 700;
  margin-bottom: 4px;
}
</style>
