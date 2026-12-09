import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import SyncSheet from '../../../app/components/offline/SyncSheet.vue'
import { useOfflineStore } from '../../../app/stores/offline.js'
import { AT_REST, STUBS, makeI18n } from './helpers.js'

const item = (over) => ({
  opId: 'op-1',
  eventId: 40,
  kind: 'device.create',
  label: 'Laptop, Acer',
  state: 'queued',
  code: null,
  photoCount: 0,
  ...over,
})

function mountSheet(state = {}, { locale = 'en', props = {} } = {}) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useOfflineStore()
  store.$patch({ ...AT_REST, ...state })
  store.sendNow = vi.fn().mockResolvedValue()
  store.retry = vi.fn().mockResolvedValue()
  store.discard = vi.fn().mockResolvedValue()
  store.refreshSaved = vi.fn().mockResolvedValue()

  const wrapper = mount(SyncSheet, {
    props: { modelValue: true, ...props },
    global: { plugins: [pinia, makeI18n(locale)], stubs: STUBS },
  })

  return { wrapper, store }
}

const tid = (wrapper, id) => wrapper.find(`[data-testid="${id}"]`)
const all = (wrapper, id) => wrapper.findAll(`[data-testid="${id}"]`)

const MIX = [
  item({ opId: 'w1', eventId: 40, kind: 'device.update', label: 'Kettle', state: 'queued' }),
  item({ opId: 'f1', eventId: 40, kind: 'device.create', label: 'Laptop, Acer', state: 'failed', code: 'invalid', photoCount: 2 }),
  item({ opId: 'w2', eventId: 41, kind: 'device.delete', label: 'Radio', state: 'sending' }),
  item({ opId: 'w3', eventId: 40, kind: 'photo.add', label: 'Kettle', state: 'queued' }),
]

describe('SyncSheet', () => {
  afterEach(() => vi.restoreAllMocks())

  it('is titled "Saved on this phone" and sends focus to that heading when it opens', () => {
    const { wrapper } = mountSheet()

    expect(tid(wrapper, 'offline-sheet-title').text()).toBe('Saved on this phone')
    expect(tid(wrapper, 'offline-sheet-title').attributes('tabindex')).toBe('-1')
    expect(wrapper.find('[role="dialog"]').attributes('data-focus')).toBe(`#${tid(wrapper, 'offline-sheet-title').attributes('id')}`)
  })

  it('says so when nothing is waiting', () => {
    expect(tid(mountSheet().wrapper, 'offline-sheet-empty').text()).toBe('Nothing is waiting to be sent.')
  })

  describe('with a mix of items', () => {
    const setup = () => mountSheet({ items: MIX, waiting: 3, failed: 1, sending: true, online: true })

    it('puts the not-sent items first, then the waiting ones, then sending, then what is saved', () => {
      const { wrapper } = setup()
      const order = ['offline-sheet-not-sent', 'offline-sheet-waiting', 'offline-sheet-send', 'offline-sheet-saved']
      const html = wrapper.html()
      const positions = order.map((id) => html.indexOf(`data-testid="${id}"`))

      expect(positions.every((p) => p >= 0)).toBe(true)
      expect([...positions].sort((a, b) => a - b)).toEqual(positions)
    })

    it('words each line from the kind and the label', () => {
      const { wrapper } = setup()
      const lines = wrapper.findAll('.offline-sheet__line').map((l) => l.text())

      expect(lines).toEqual(['Laptop, Acer — new item', 'Kettle — changed', 'Kettle — photo', 'Radio — removed'])
    })

    it('words a removed photo and an unnamed item', () => {
      const { wrapper } = mountSheet({
        items: [item({ opId: 'a', kind: 'photo.remove', label: 'Kettle' }), item({ opId: 'b', kind: 'device.update', label: '' })],
        waiting: 2,
      })

      expect(wrapper.findAll('.offline-sheet__line').map((l) => l.text())).toEqual(['Kettle — photo removed', 'Item — changed'])
    })

    it('groups waiting and sending items by event', () => {
      const { wrapper } = setup()
      const groups = all(wrapper, 'offline-event-group')

      expect(groups).toHaveLength(2)
      expect(groups[0].find('h4').text()).toBe('Event 40')
      expect(groups[0].findAll('[data-testid="offline-item"]')).toHaveLength(2)
      expect(groups[1].find('h4').text()).toBe('Event 41')
      expect(groups[1].text()).toContain('Radio — removed')
    })

    it('names the event when the item carries its name', () => {
      const { wrapper } = mountSheet({ items: [item({ eventName: 'Hall repair cafe', state: 'queued' })], waiting: 1 })

      expect(all(wrapper, 'offline-event-group')[0].find('h4').text()).toBe('Hall repair cafe')
    })

    it('shows Waiting, Sending… and the reason for a failed one', () => {
      const { wrapper } = setup()
      const states = all(wrapper, 'offline-item-state').map((s) => s.text())

      expect(states).toEqual([
        "Not sent: Something in this item isn't valid. Open it and check.",
        'Waiting',
        'Waiting',
        'Sending…',
      ])
    })

    it.each([
      ['no_permission', 'You can no longer change items at this event.'],
      ['event_gone', 'This event has been removed.'],
      ['item_gone', 'Someone else removed this item.'],
      ['invalid', "Something in this item isn't valid. Open it and check."],
      ['photo_refused', 'The photo is too big or not a picture.'],
      ['photo_unreadable', 'The photo could not be read from the phone. Add it again.'],
      ['server_error', 'The site could not save this. Try again later.'],
      ['something_new', 'It could not be sent. Try again.'],
    ])('gives the reason for %s', (code, reason) => {
      const { wrapper } = mountSheet({ items: [item({ state: 'failed', code })], failed: 1 })

      expect(tid(wrapper, 'offline-item-state').text()).toBe(`Not sent: ${reason}`)
    })

    it('gives a not-sent item Try again, Open the event and a Remove link, and calls the store', async () => {
      const { wrapper, store } = setup()
      const failed = tid(wrapper, 'offline-item-failed')

      expect(failed.find('[data-testid="offline-item-retry"]').text()).toBe('Try again')
      expect(failed.find('[data-testid="offline-item-open"]').text()).toBe('Open the event')
      expect(failed.find('[data-testid="offline-item-open"]').attributes('href')).toBe('/party/view/40')
      expect(failed.find('[data-testid="offline-item-remove"]').text()).toBe('Remove from this phone')

      await failed.find('[data-testid="offline-item-retry"]').trigger('click')
      expect(store.retry).toHaveBeenCalledWith('f1')
    })

    it('does not offer Try again or Remove on items that are only waiting', () => {
      const { wrapper } = setup()

      expect(all(wrapper, 'offline-item-retry')).toHaveLength(1)
      expect(all(wrapper, 'offline-item-remove')).toHaveLength(1)
    })
  })

  describe('removing an item from the phone', () => {
    const failedCreate = () =>
      mountSheet({ items: [item({ opId: 'f1', state: 'failed', code: 'invalid', photoCount: 2 })], failed: 1 })

    it('asks first, naming the item and its photos, with "Keep it" and a red "Remove"', async () => {
      const { wrapper, store } = failedCreate()

      await tid(wrapper, 'offline-item-remove').trigger('click')

      expect(tid(wrapper, 'offline-remove-confirm').find('h3').text()).toBe('Remove this item from the phone?')
      expect(tid(wrapper, 'offline-remove-text').text()).toBe(
        "Laptop, Acer and 2 photos will not be added to the event. This can't be undone.",
      )
      expect(tid(wrapper, 'offline-remove-keep').text()).toBe('Keep it')
      expect(tid(wrapper, 'offline-remove-keep').attributes('variant')).toBe('primary')
      expect(tid(wrapper, 'offline-remove-confirm-button').text()).toBe('Remove')
      expect(tid(wrapper, 'offline-remove-confirm-button').attributes('variant')).toBe('danger')
      expect(store.discard).not.toHaveBeenCalled()
    })

    it('sends focus to the question, not to a button, and back to the title afterwards', async () => {
      const pinia = createPinia()
      setActivePinia(pinia)
      const store = useOfflineStore()
      store.$patch({ ...AT_REST, items: [item({ opId: 'f1', state: 'failed', code: 'invalid' })], failed: 1 })
      store.discard = vi.fn().mockResolvedValue()
      const wrapper = mount(SyncSheet, {
        props: { modelValue: true },
        attachTo: document.body,
        global: { plugins: [pinia, makeI18n()], stubs: STUBS },
      })

      await tid(wrapper, 'offline-item-remove').trigger('click')
      await flushPromises()
      const question = tid(wrapper, 'offline-remove-confirm').find('h3')
      expect(question.attributes('tabindex')).toBe('-1')
      expect(document.activeElement).toBe(question.element)

      await tid(wrapper, 'offline-remove-keep').trigger('click')
      await flushPromises()
      expect(document.activeElement).toBe(tid(wrapper, 'offline-sheet-title').element)

      wrapper.unmount()
    })

    it('uses the singular for one photo and leaves photos out when there are none', async () => {
      const one = mountSheet({ items: [item({ state: 'failed', photoCount: 1 })], failed: 1 })
      await tid(one.wrapper, 'offline-item-remove').trigger('click')
      expect(tid(one.wrapper, 'offline-remove-text').text()).toBe(
        "Laptop, Acer and 1 photo will not be added to the event. This can't be undone.",
      )

      const none = mountSheet({ items: [item({ state: 'failed', photoCount: 0 })], failed: 1 })
      await tid(none.wrapper, 'offline-item-remove').trigger('click')
      expect(tid(none.wrapper, 'offline-remove-text').text()).toBe(
        "Laptop, Acer will not be added to the event. This can't be undone.",
      )
    })

    it('does not say "added to the event" about something that is already on the site', async () => {
      const { wrapper } = mountSheet({ items: [item({ kind: 'device.update', label: 'Kettle', state: 'failed' })], failed: 1 })
      await tid(wrapper, 'offline-item-remove').trigger('click')

      expect(tid(wrapper, 'offline-remove-text').text()).toBe("Nothing will be sent for Kettle. This can't be undone.")
    })

    it('keeps the item when "Keep it" is pressed', async () => {
      const { wrapper, store } = failedCreate()
      await tid(wrapper, 'offline-item-remove').trigger('click')
      await tid(wrapper, 'offline-remove-keep').trigger('click')

      expect(store.discard).not.toHaveBeenCalled()
      expect(tid(wrapper, 'offline-item-failed').exists()).toBe(true)
      expect(tid(wrapper, 'offline-remove-confirm').exists()).toBe(false)
    })

    it('discards the item when "Remove" is pressed', async () => {
      const { wrapper, store } = failedCreate()
      await tid(wrapper, 'offline-item-remove').trigger('click')
      await tid(wrapper, 'offline-remove-confirm-button').trigger('click')
      await flushPromises()

      expect(store.discard).toHaveBeenCalledWith('f1')
      expect(tid(wrapper, 'offline-remove-confirm').exists()).toBe(false)
    })
  })

  describe('Send now', () => {
    it('sends through the store', async () => {
      const { wrapper, store } = mountSheet({ items: [item()], waiting: 1 })

      expect(tid(wrapper, 'offline-send-now').text()).toBe('Send now')
      expect(tid(wrapper, 'offline-send-now').attributes('disabled')).toBeUndefined()

      await tid(wrapper, 'offline-send-now').trigger('click')
      expect(store.sendNow).toHaveBeenCalledTimes(1)
    })

    it('is disabled with the reason when there is no signal', () => {
      const { wrapper } = mountSheet({ items: [item()], waiting: 1, online: false })

      expect(tid(wrapper, 'offline-send-now').attributes('disabled')).toBeDefined()
      expect(tid(wrapper, 'offline-send-reason').text()).toBe('No signal')
      expect(tid(wrapper, 'offline-send-now').attributes('aria-describedby')).toBe(tid(wrapper, 'offline-send-reason').attributes('id'))
    })

    it('shows Sending… and is disabled while a send is running', () => {
      const { wrapper } = mountSheet({ items: [item({ state: 'sending' })], waiting: 1, sending: true })

      expect(tid(wrapper, 'offline-send-now').text()).toBe('Sending…')
      expect(tid(wrapper, 'offline-send-now').attributes('disabled')).toBeDefined()
    })

    it('says when the last send was', () => {
      const { wrapper } = mountSheet({ lastSentAt: new Date(2025, 11, 9, 10, 32).getTime() })

      expect(tid(wrapper, 'offline-last-sent').text()).toBe('Last sent on Tue 9 Dec at 10:32.')
      expect(tid(mountSheet().wrapper, 'offline-last-sent').exists()).toBe(false)
    })
  })

  describe('what is ready to use without signal', () => {
    const at = new Date(2025, 11, 9, 10, 32).getTime()

    it('counts groups and events and says when they were saved', () => {
      const { wrapper } = mountSheet({ prefetch: { state: 'done', groups: 3, events: 12, at } })

      expect(tid(wrapper, 'offline-ready').text()).toBe(
        'Ready to use without signal: 3 groups, 12 events. Updated on Tue 9 Dec at 10:32.',
      )
    })

    it('uses the singular for one of each', () => {
      const { wrapper } = mountSheet({ prefetch: { state: 'done', groups: 1, events: 1, at } })

      expect(tid(wrapper, 'offline-ready').text()).toContain('1 group, 1 event.')
    })

    it('says so when some could not be saved, and how to try again', () => {
      const { wrapper } = mountSheet({
        prefetch: { state: 'done', groups: 1, groupsWanted: 2, events: 7, eventsWanted: 9, complete: false, at },
      })

      expect(tid(wrapper, 'offline-ready').text()).toBe(
        'Ready to use without signal: 1 of 2 groups, 7 of 9 events. Updated on Tue 9 Dec at 10:32.',
      )
      expect(tid(wrapper, 'offline-incomplete').text()).toBe('Some could not be saved. Tap "Refresh my events" to try again.')
      expect(tid(wrapper, 'offline-incomplete').attributes('role')).toBe('status')
    })

    it('counts only the kind that is short as "of"', () => {
      const { wrapper } = mountSheet({
        prefetch: { state: 'done', groups: 2, groupsWanted: 2, events: 7, eventsWanted: 9, complete: false, at },
      })

      expect(tid(wrapper, 'offline-ready').text()).toContain('2 groups, 7 of 9 events.')
    })

    it('says nothing extra when everything wanted was saved, or when an older record has no totals', () => {
      const whole = mountSheet({ prefetch: { state: 'done', groups: 2, groupsWanted: 2, events: 7, eventsWanted: 7, complete: true, at } })
      expect(tid(whole.wrapper, 'offline-ready').text()).toContain('2 groups, 7 events.')
      expect(tid(whole.wrapper, 'offline-incomplete').exists()).toBe(false)

      const older = mountSheet({ prefetch: { state: 'done', groups: 2, events: 7, at } })
      expect(tid(older.wrapper, 'offline-ready').text()).toContain('2 groups, 7 events.')
      expect(tid(older.wrapper, 'offline-incomplete').exists()).toBe(false)
    })

    it('says it in French too', () => {
      const { wrapper } = mountSheet(
        { prefetch: { state: 'done', groups: 1, groupsWanted: 2, events: 7, eventsWanted: 9, complete: false, at } },
        { locale: 'fr' },
      )

      expect(tid(wrapper, 'offline-ready').text()).toContain('1 sur 2 groupes, 7 sur 9 événements.')
      expect(tid(wrapper, 'offline-incomplete').text()).toBe(
        "Certains n'ont pas pu être enregistrés. Touchez « Actualiser mes événements » pour réessayer.",
      )
    })

    it('says nothing is saved yet before the first save', () => {
      expect(tid(mountSheet().wrapper, 'offline-ready').text()).toBe('Nothing is saved for use without signal yet.')
    })

    it('refreshes through the store', async () => {
      const { wrapper, store } = mountSheet()

      expect(tid(wrapper, 'offline-refresh').text()).toBe('Refresh my events')
      await tid(wrapper, 'offline-refresh').trigger('click')
      expect(store.refreshSaved).toHaveBeenCalledTimes(1)
    })

    it('shows progress and cannot be pressed again while it runs', () => {
      const { wrapper } = mountSheet({ prefetch: { state: 'running', groups: 1, events: 2, at } })

      expect(tid(wrapper, 'offline-refresh').text()).toBe('Saving your events…')
      expect(tid(wrapper, 'offline-refresh').attributes('disabled')).toBeDefined()
      expect(tid(wrapper, 'offline-refresh').attributes('aria-busy')).toBe('true')
    })

    it('says so when a refresh failed', () => {
      const { wrapper } = mountSheet({ prefetch: { state: 'error', groups: 0, events: 0, at } })

      expect(tid(wrapper, 'offline-refresh-failed').text()).toBe('Your events could not be saved. Try again.')
      expect(tid(wrapper, 'offline-refresh-failed').attributes('role')).toBe('alert')
    })

    it('cannot refresh with no signal, and says why', () => {
      const { wrapper } = mountSheet({ online: false })

      expect(tid(wrapper, 'offline-refresh').attributes('disabled')).toBeDefined()
      expect(wrapper.find('#offline-refresh-reason').text()).toBe('No signal')
    })
  })

  it('lists photos that could not be kept, then the notice about another person', () => {
    const { wrapper } = mountSheet({
      photoAttempts: [{ eventId: 40, deviceLabel: 'Kettle', name: 'a.jpg', at: 1, reason: 'space' }],
      otherUsers: true,
    })

    expect(tid(wrapper, 'offline-photo-attempt').text()).toBe(
      'Photo for Kettle could not be kept on this phone. Add it again when you have signal.',
    )
    expect(tid(wrapper, 'offline-other-users').text()).toBe(
      'Items from another person are waiting on this phone. They are sent when that person signs in.',
    )
    const html = wrapper.html()
    expect(html.indexOf('offline-sheet-photos')).toBeLessThan(html.indexOf('offline-other-users'))
  })

  it('leaves out the notice about another person when there is none', () => {
    expect(tid(mountSheet().wrapper, 'offline-other-users').exists()).toBe(false)
  })

  it('closes from its own Close button', async () => {
    const { wrapper } = mountSheet()
    await tid(wrapper, 'offline-sheet-close').trigger('click')

    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
  })

  it('reads in French', () => {
    const { wrapper } = mountSheet({ items: [item({ state: 'failed', code: 'event_gone' })], failed: 1 }, { locale: 'fr' })

    expect(tid(wrapper, 'offline-sheet-title').text()).toBe('Enregistré sur ce téléphone')
    expect(tid(wrapper, 'offline-item-state').text()).toBe('Non envoyé : Cet événement a été supprimé.')
    expect(tid(wrapper, 'offline-item-retry').text()).toBe('Réessayer')
  })

  it('renders text only: a label made of markup is shown as text, and the source has no v-html', () => {
    const label = '<img src=x onerror=alert(1)>'
    const { wrapper } = mountSheet({ items: [item({ label, state: 'queued' })], waiting: 1 })

    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.text()).toContain(label)

    const dir = dirname(fileURLToPath(import.meta.url))
    for (const file of ['SyncSheet.vue', 'OfflineStatus.vue', 'SignOutDialog.vue']) {
      expect(readFileSync(join(dir, '../../../app/components/offline', file), 'utf8')).not.toContain('v-html')
    }
  })

  // The sheet sits over the page. A link in it that goes to another page has
  // to take the sheet away, or the person arrives with it still in front.
  describe('following a link out of the sheet', () => {
    it('"Open the event" closes the sheet', async () => {
      const { wrapper } = mountSheet({ items: [item({ opId: 'f1', state: 'failed', code: 'invalid' })], failed: 1 })

      await tid(wrapper, 'offline-item-open').trigger('click')

      expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
    })

    it('the sign-in link and the consent link close it too', async () => {
      const signIn = mountSheet({ needsSignIn: true, waiting: 1, waitingItems: 1, items: [item({})] })
      await tid(signIn.wrapper, 'offline-needs-link').trigger('click')
      expect(signIn.wrapper.emitted('update:modelValue')).toEqual([[false]])

      const consent = mountSheet({ needsConsent: true, waiting: 1, waitingItems: 1, items: [item({})] })
      await tid(consent.wrapper, 'offline-needs-link').trigger('click')
      expect(consent.wrapper.emitted('update:modelValue')).toEqual([[false]])
    })
  })

  describe('sign-in and consent', () => {
    it('says the sign-in has run out, links to the sign-in page and turns Send now off', async () => {
      const { wrapper } = mountSheet({ needsSignIn: true, waiting: 1, waitingItems: 1, items: [item({})] })

      expect(tid(wrapper, 'offline-needs-sign-in').text()).toContain('Your sign-in has run out. Sign in to send these items.')
      expect(tid(wrapper, 'offline-needs-link').attributes('href')).toMatch(/^\/login\?redirect=/)
      expect(tid(wrapper, 'offline-send-now').attributes('disabled')).toBeDefined()
      expect(tid(wrapper, 'offline-send-now').attributes('aria-describedby')).toBe('offline-needs-note')
    })

    it('links to the consent form when consent is outstanding', async () => {
      const { wrapper } = mountSheet({ needsConsent: true, waiting: 1, waitingItems: 1, items: [item({})] })

      expect(tid(wrapper, 'offline-needs-consent').text()).toContain('Finish the consent form to send these items.')
      expect(tid(wrapper, 'offline-needs-link').attributes('href')).toBe('/user/consent')
      expect(tid(wrapper, 'offline-send-now').attributes('disabled')).toBeDefined()
    })

    it('has the sign-in line in French', () => {
      const { wrapper } = mountSheet({ needsSignIn: true, waiting: 1, items: [item({})] }, { locale: 'fr' })

      expect(tid(wrapper, 'offline-needs-sign-in').text()).toContain('Votre connexion a expiré. Connectez-vous pour envoyer ces objets.')
    })
  })

  it('names the event on refused rows', () => {
    const { wrapper } = mountSheet({
      failed: 1,
      failedItems: 1,
      items: [item({ opId: 'f', eventId: 41, eventName: 'Repair Cafe Tuesday', state: 'failed', code: 'invalid' })],
    })

    expect(tid(wrapper, 'offline-item-failed').text()).toContain('Repair Cafe Tuesday')
  })
})
