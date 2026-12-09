import { describe, expect, it } from 'vitest'
import { createMemoryStorage } from '../../app/offline/storage.js'
import { clearSession, loadSession, saveSession, tokenIdOf } from '../../app/offline/sessionCache.js'

describe('tokenIdOf', () => {
  it('is the part before the bar', () => {
    expect(tokenIdOf('12|abcdef')).toBe('12')
  })

  it.each([[null], [undefined], [''], ['nobar'], ['|x'], [5]])('is null for %s', (t) => {
    expect(tokenIdOf(t)).toBeNull()
  })
})

describe('session cache', () => {
  it('returns what was saved for the same token id', async () => {
    const s = createMemoryStorage()
    await saveSession(s, '12', { user: { id: 1 } })
    expect(await loadSession(s, '12')).toEqual({ user: { id: 1 } })
  })

  it('never returns a session saved for a different token id', async () => {
    const s = createMemoryStorage()
    await saveSession(s, '12', { user: { id: 1 } })
    expect(await loadSession(s, '13')).toBeNull()
  })

  it('returns null with nothing saved or no token id', async () => {
    const s = createMemoryStorage()
    expect(await loadSession(s, '12')).toBeNull()
    await saveSession(s, '12', { user: { id: 1 } })
    expect(await loadSession(s, null)).toBeNull()
  })

  it('a later save replaces the earlier one', async () => {
    const s = createMemoryStorage()
    await saveSession(s, '12', { user: { id: 1 } })
    await saveSession(s, '13', { user: { id: 2 } })
    expect(await loadSession(s, '12')).toBeNull()
    expect(await loadSession(s, '13')).toEqual({ user: { id: 2 } })
  })

  it('clears', async () => {
    const s = createMemoryStorage()
    await saveSession(s, '12', { user: { id: 1 } })
    await clearSession(s)
    expect(await loadSession(s, '12')).toBeNull()
  })
})

describe('loadSession shape', () => {
  it('returns null for a saved copy that names no user', async () => {
    const storage = createMemoryStorage()
    await saveSession(storage, '12', { old: true })
    expect(await loadSession(storage, '12')).toBeNull()
  })
})
