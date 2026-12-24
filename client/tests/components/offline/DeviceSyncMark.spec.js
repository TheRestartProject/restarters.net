import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import DeviceSyncMark from '../../../app/components/offline/DeviceSyncMark.vue'
import clientEn from '../../../i18n/locales/client-en.json'
import clientFr from '../../../i18n/locales/client-fr.json'
import { makeI18n } from './helpers.js'

function mountMark(props, locale = 'en') {
  return mount(DeviceSyncMark, { props, global: { plugins: [makeI18n(locale)] } })
}

describe('components/offline/DeviceSyncMark', () => {
  it('renders nothing for a row with no sync state', () => {
    expect(mountMark({ sync: null }).find('[data-testid="device-sync-mark"]').exists()).toBe(false)
    expect(mountMark({ sync: 'unknown' }).find('[data-testid="device-sync-mark"]').exists()).toBe(false)
  })

  it.each([
    ['queued', 'Waiting to send'],
    ['sending', 'Sending…'],
    ['failed', 'Not sent'],
  ])('%s: an icon and the words "%s"', (sync, words) => {
    const wrapper = mountMark({ sync })

    expect(wrapper.find('[data-testid="device-sync-mark-text"]').text()).toBe(words)
    const icon = wrapper.find('svg')
    expect(icon.exists()).toBe(true)
    expect(icon.attributes('aria-hidden')).toBe('true')
    expect(icon.attributes('data-icon')).toBe(sync)
  })

  it('is readable text, not hidden from a screen reader or marked live', () => {
    const root = mountMark({ sync: 'queued' }).find('[data-testid="device-sync-mark"]')

    expect(root.attributes('aria-hidden')).toBeUndefined()
    expect(root.attributes('aria-live')).toBeUndefined()
    expect(root.text()).toContain('Waiting to send')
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
  ])('not sent with code %s gives its reason on a second line', (error, reason) => {
    const wrapper = mountMark({ sync: 'failed', error })

    expect(wrapper.find('[data-testid="device-sync-mark-reason"]').text()).toBe(reason)
  })

  it('gives no reason for waiting or sending rows, even if an old code is left', () => {
    expect(mountMark({ sync: 'queued', error: 'invalid' }).find('[data-testid="device-sync-mark-reason"]').exists()).toBe(false)
    expect(mountMark({ sync: 'sending', error: 'invalid' }).find('[data-testid="device-sync-mark-reason"]').exists()).toBe(false)
  })

  it('has no button: the status bar opens the sheet', () => {
    expect(mountMark({ sync: 'failed', error: 'invalid' }).find('button, a').exists()).toBe(false)
  })

  it('speaks French', () => {
    const wrapper = mountMark({ sync: 'failed', error: 'item_gone' }, 'fr')

    expect(wrapper.text()).toContain(clientFr.client.offline.mark.not_sent)
    expect(wrapper.text()).toContain(clientFr.client.offline.reason.item_gone)
    expect(clientFr.client.offline.mark.not_sent).not.toBe(clientEn.client.offline.mark.not_sent)
  })
})
