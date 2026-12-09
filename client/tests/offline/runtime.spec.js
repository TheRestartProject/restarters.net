import { afterEach, describe, expect, it } from 'vitest'
import {
  getOffline,
  isOfflineEnabled,
  resolveOfflineMode,
  setOffline,
} from '../../app/offline/runtime.js'

const store = (value) => ({ getItem: (k) => (k === 'restarters_offline' ? value : null) })

afterEach(() => setOffline(null))

describe('holder', () => {
  it('is empty until services are registered', () => {
    expect(getOffline()).toBeNull()
    expect(isOfflineEnabled()).toBe(false)
  })

  it('returns the registered services and can be cleared', () => {
    const services = { name: 'live' }
    setOffline(services)
    expect(getOffline()).toBe(services)
    expect(isOfflineEnabled()).toBe(true)
    setOffline(null)
    expect(getOffline()).toBeNull()
    expect(isOfflineEnabled()).toBe(false)
  })
})

describe('resolveOfflineMode', () => {
  it('is on for "on" whatever localStorage says', () => {
    expect(resolveOfflineMode({ configValue: 'on', localStorage: store(null) })).toBe(true)
    expect(resolveOfflineMode({ configValue: 'on' })).toBe(true)
  })

  it('is off for "off", empty and unknown values, even when opted in', () => {
    for (const configValue of ['off', '', undefined, null, 'yes', true]) {
      expect(resolveOfflineMode({ configValue, localStorage: store('1') })).toBe(false)
    }
  })

  it('needs restarters_offline === "1" for "optin"', () => {
    expect(resolveOfflineMode({ configValue: 'optin', localStorage: store('1') })).toBe(true)
    expect(resolveOfflineMode({ configValue: 'optin', localStorage: store('0') })).toBe(false)
    expect(resolveOfflineMode({ configValue: 'optin', localStorage: store(null) })).toBe(false)
    expect(resolveOfflineMode({ configValue: 'optin' })).toBe(false)
  })

  it('treats a throwing localStorage as not opted in', () => {
    const blocked = {
      getItem() {
        throw new Error('denied')
      },
    }
    expect(resolveOfflineMode({ configValue: 'optin', localStorage: blocked })).toBe(false)
  })
})
