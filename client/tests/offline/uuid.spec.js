import { afterEach, describe, expect, it, vi } from 'vitest'
import { newUuid } from '../../app/offline/uuid.js'

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

globalThis.__realCrypto = globalThis.crypto

afterEach(() => vi.unstubAllGlobals())

describe('newUuid', () => {
  it('returns a v4 uuid using crypto.randomUUID when present', () => {
    const randomUUID = vi.fn(() => '11111111-2222-4333-8444-555555555555')
    vi.stubGlobal('crypto', { randomUUID, getRandomValues: () => {} })
    expect(newUuid()).toBe('11111111-2222-4333-8444-555555555555')
    expect(randomUUID).toHaveBeenCalled()
  })

  it('builds a valid, unique v4 uuid when randomUUID is missing', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: (a) => globalThis.__realCrypto.getRandomValues(a),
    })
    const ids = new Set(Array.from({ length: 500 }, newUuid))
    expect(ids.size).toBe(500)
    for (const id of ids) {
      expect(id).toMatch(V4)
    }
  })

  it('sets version and variant bits whatever the random bytes are', () => {
    for (const fill of [0x00, 0xff]) {
      vi.stubGlobal('crypto', { getRandomValues: (a) => a.fill(fill) })
      expect(newUuid()).toMatch(V4)
    }
  })

  it('is valid and unique with the real crypto.randomUUID', () => {
    const ids = new Set(Array.from({ length: 200 }, newUuid))
    expect(ids.size).toBe(200)
    for (const id of ids) {
      expect(id).toMatch(V4)
    }
  })
})
