import { createI18n } from 'vue-i18n'
import en from '../../../i18n/locales/en.json'
import fr from '../../../i18n/locales/fr.json'
import clientEn from '../../../i18n/locales/client-en.json'
import clientFr from '../../../i18n/locales/client-fr.json'
import { BButtonStub } from '../../helpers/stubs.js'

export function makeI18n(locale = 'en') {
  return createI18n({
    legacy: false,
    locale,
    fallbackLocale: 'en',
    messages: { en: { ...en, ...clientEn }, fr: { ...fr, ...clientFr } },
  })
}

// Like the shared BModal stub, but also renders the title the way the real
// modal does, so a test can see what the sheet is called.
export const TitledModalStub = {
  props: ['modelValue', 'title', 'focus'],
  emits: ['hide', 'hidden'],
  template:
    '<div v-if="modelValue" role="dialog" :data-focus="focus"><h2><slot name="title">{{ title }}</slot></h2><slot /><slot name="footer" /></div>',
}

export const NuxtLinkStub = { props: ['to'], template: '<a :href="to" v-bind="$attrs"><slot /></a>' }

export const STUBS = { BModal: TitledModalStub, BButton: BButtonStub, NuxtLink: NuxtLinkStub }

// The store fields the offline screens read, at rest.
export const AT_REST = {
  enabled: true,
  unavailable: false,
  online: true,
  waiting: 0,
  sending: false,
  failed: 0,
  waitingItems: 0,
  failedItems: 0,
  unsentItems: 0,
  otherUsers: false,
  needsSignIn: false,
  needsConsent: false,
  lastSentAt: null,
  allSentAt: null,
  servedFromCache: null,
  notSaved: false,
  items: [],
  prefetch: { state: 'idle', groups: 0, events: 0, at: null },
  photoAttempts: [],
}
