import { beforeEach, describe, expect, it, vi } from 'vitest'
import APIError from '../../app/api/APIError.js'
import { createMemoryStorage } from '../../app/offline/storage.js'
import { bootSession, retrySession } from '../../app/offline/sessionBoot.js'
import { loadSession, saveSession } from '../../app/offline/sessionCache.js'

const DATA = { user: { id: 7, name: 'Jane' }, config: {}, flags: {}, site: null }
const noResponse = () => new APIError({ status: null, path: '/api/v2/session', method: 'GET', cause: new TypeError('Failed to fetch') })
const http = (status) => new APIError({ status, path: '/api/v2/session', method: 'GET' })

let storage, services, auth, session, fetchSession

function deps() {
  return { services, auth, session, fetchSession }
}

beforeEach(() => {
  storage = createMemoryStorage()
  services = { storage, sessionPending: false, confirmSession: vi.fn(), sessionChanged: vi.fn() }
  auth = { token: '12|secret', clear: vi.fn(function () { this.token = null }) }
  session = { restore: vi.fn() }
  fetchSession = vi.fn().mockResolvedValue(DATA)
})

describe('bootSession with a token', () => {
  it('live success: saves and confirms', async () => {
    expect(await bootSession(deps())).toBe('live')
    expect(await loadSession(storage, '12')).toEqual(DATA)
    expect(services.confirmSession).toHaveBeenCalledWith(7)
    expect(auth.clear).not.toHaveBeenCalled()
  })

  it('no response with a saved session: restores it, keeps the token, confirms nothing', async () => {
    await saveSession(storage, '12', DATA)
    fetchSession.mockRejectedValue(noResponse())
    expect(await bootSession(deps())).toBe('restored')
    expect(session.restore).toHaveBeenCalledWith(DATA)
    expect(auth.token).toBe('12|secret')
    expect(services.confirmSession).not.toHaveBeenCalled()
    expect(services.sessionChanged).toHaveBeenCalledTimes(1)
  })

  it('a session restored from a later 5xx answer also tells the layer who is signed in', async () => {
    await saveSession(storage, '12', DATA)
    fetchSession.mockRejectedValue(http(503))
    expect(await bootSession(deps())).toBe('restored')
    expect(services.sessionChanged).toHaveBeenCalledTimes(1)
  })

  it('no response with nothing saved: keeps the token and marks the session pending', async () => {
    fetchSession.mockRejectedValue(noResponse())
    expect(await bootSession(deps())).toBe('pending')
    expect(services.sessionPending).toBe(true)
    expect(auth.clear).not.toHaveBeenCalled()
    expect(session.restore).not.toHaveBeenCalled()
  })

  it('a session saved for a different token is never restored', async () => {
    await saveSession(storage, '99', DATA)
    fetchSession.mockRejectedValue(noResponse())
    expect(await bootSession(deps())).toBe('pending')
    expect(session.restore).not.toHaveBeenCalled()
  })

  it('a token with no id has nothing to restore and nothing is saved', async () => {
    auth.token = 'plain'
    await saveSession(storage, '12', DATA)
    fetchSession.mockRejectedValue(noResponse())
    expect(await bootSession(deps())).toBe('pending')
    fetchSession.mockResolvedValue(DATA)
    await storage.kvDel('session')
    expect(await bootSession(deps())).toBe('live')
    expect(await storage.kvGet('session')).toBeUndefined()
  })

  it('401: signs out and clears the saved session', async () => {
    await saveSession(storage, '12', DATA)
    fetchSession.mockRejectedValue(http(401))
    expect(await bootSession(deps())).toBe('signed-out')
    expect(auth.clear).toHaveBeenCalled()
    expect(await loadSession(storage, '12')).toBeNull()
  })

  it('200 with no user: signs out and clears the saved session', async () => {
    await saveSession(storage, '12', DATA)
    fetchSession.mockResolvedValue({ user: null, config: {}, flags: {} })
    expect(await bootSession(deps())).toBe('signed-out')
    expect(auth.clear).toHaveBeenCalled()
    expect(await loadSession(storage, '12')).toBeNull()
    expect(services.confirmSession).not.toHaveBeenCalled()
  })

  it.each([['a page of HTML', undefined], ['a bare string', 'Welcome'], ['null', null]])(
    '200 with %s where the session should be is no answer: nobody is signed out',
    async (_, answer) => {
      await saveSession(storage, '12', DATA)
      fetchSession.mockResolvedValue(answer)

      expect(await bootSession(deps())).toBe('restored')
      expect(await retrySession(deps())).toBe('unchanged')
      expect(auth.clear).not.toHaveBeenCalled()
      expect(await loadSession(storage, '12')).toEqual(DATA)
    },
  )

  it('5xx with a saved session: restores it', async () => {
    await saveSession(storage, '12', DATA)
    fetchSession.mockRejectedValue(http(503))
    expect(await bootSession(deps())).toBe('restored')
    expect(session.restore).toHaveBeenCalledWith(DATA)
    expect(auth.clear).not.toHaveBeenCalled()
  })

  it('5xx with nothing saved: clears as before', async () => {
    fetchSession.mockRejectedValue(http(500))
    expect(await bootSession(deps())).toBe('signed-out')
    expect(auth.clear).toHaveBeenCalled()
  })

  it('still starts when the saved copy cannot be read', async () => {
    storage.kvGet = vi.fn().mockRejectedValue(new Error('idb'))
    fetchSession.mockRejectedValue(noResponse())
    expect(await bootSession(deps())).toBe('pending')
  })
})

describe('bootSession as a guest', () => {
  beforeEach(() => {
    auth.token = null
  })

  it('fetches as today and never restores', async () => {
    await saveSession(storage, '12', DATA)
    fetchSession.mockRejectedValue(noResponse())
    expect(await bootSession(deps())).toBe('guest')
    expect(session.restore).not.toHaveBeenCalled()
    expect(services.sessionPending).toBe(false)
  })

  it('a successful guest fetch saves nothing', async () => {
    fetchSession.mockResolvedValue({ user: null, config: {}, flags: {} })
    expect(await bootSession(deps())).toBe('guest')
    expect(await storage.kvGet('session')).toBeUndefined()
    expect(services.confirmSession).not.toHaveBeenCalled()
  })
})

describe('retrySession', () => {
  it('a live answer saves and confirms', async () => {
    expect(await retrySession(deps())).toBe('live')
    expect(await loadSession(storage, '12')).toEqual(DATA)
    expect(services.confirmSession).toHaveBeenCalledWith(7)
  })

  it.each([
    ['401', () => http(401)],
  ])('%s signs out and clears the saved session', async (_n, make) => {
    await saveSession(storage, '12', DATA)
    fetchSession.mockRejectedValue(make())
    expect(await retrySession(deps())).toBe('signed-out')
    expect(auth.clear).toHaveBeenCalled()
    expect(await loadSession(storage, '12')).toBeNull()
  })

  it('no user signs out', async () => {
    await saveSession(storage, '12', DATA)
    fetchSession.mockResolvedValue({ user: null })
    expect(await retrySession(deps())).toBe('signed-out')
    expect(await loadSession(storage, '12')).toBeNull()
  })

  it.each([['no response', noResponse], ['5xx', () => http(500)]])('%s leaves everything as it is', async (_n, make) => {
    await saveSession(storage, '12', DATA)
    fetchSession.mockRejectedValue(make())
    expect(await retrySession(deps())).toBe('unchanged')
    expect(auth.clear).not.toHaveBeenCalled()
    expect(await loadSession(storage, '12')).toEqual(DATA)
  })

  it('does nothing without a token', async () => {
    auth.token = null
    expect(await retrySession(deps())).toBe('unchanged')
    expect(fetchSession).not.toHaveBeenCalled()
  })
})

describe('a slow answer after the person changed', () => {
  // The answer is held until the test lets it go.
  function slow() {
    let release, fail
    fetchSession.mockReturnValue(new Promise((resolve, reject) => { release = resolve; fail = reject }))
    return { release, fail }
  }

  beforeEach(() => {
    auth.user = null
    session.restore = vi.fn((data) => { auth.user = data.user })
  })

  it('an answer arriving after sign-out is not applied, saved or confirmed', async () => {
    const held = slow()
    const done = retrySession(deps())
    auth.clear()
    held.release(DATA)
    expect(await done).toBe('unchanged')
    expect(session.restore).not.toHaveBeenCalled()
    expect(auth.user).toBeNull()
    expect(services.confirmSession).not.toHaveBeenCalled()
    expect(await loadSession(storage, '12')).toBeNull()
  })

  it('a 401 for the old token does not sign out the next person', async () => {
    const held = slow()
    await saveSession(storage, '2', { ...DATA, user: { id: 2 } })
    const done = retrySession(deps())
    auth.token = '2|b'
    held.fail(http(401))
    expect(await done).toBe('unchanged')
    expect(auth.token).toBe('2|b')
    expect(await loadSession(storage, '2')).toEqual({ ...DATA, user: { id: 2 } })
  })

  it('boot: an error for the old token leaves the new one alone', async () => {
    const held = slow()
    const done = bootSession(deps())
    auth.token = '2|b'
    held.fail(http(401))
    expect(await done).toBe('unchanged')
    expect(auth.token).toBe('2|b')
  })

  it('boot: an answer after sign-out is not applied', async () => {
    const held = slow()
    const done = bootSession(deps())
    auth.clear()
    held.release(DATA)
    expect(await done).toBe('unchanged')
    expect(session.restore).not.toHaveBeenCalled()
  })
})

describe('sessionPending', () => {
  it('is cleared when a retry ends in sign-out', async () => {
    services.sessionPending = true
    fetchSession.mockRejectedValue(http(401))
    await retrySession(deps())
    expect(services.sessionPending).toBe(false)
  })

  it('is cleared when boot ends in sign-out', async () => {
    services.sessionPending = true
    fetchSession.mockResolvedValue({ user: null })
    await bootSession(deps())
    expect(services.sessionPending).toBe(false)
  })

  it('is cleared by a live answer even if confirmSession is missing', async () => {
    services.sessionPending = true
    delete services.confirmSession
    expect(await retrySession(deps())).toBe('live')
    expect(services.sessionPending).toBe(false)
  })
})

describe('bookkeeping after a live answer', () => {
  it('a throwing confirmSession does not turn it into a failed fetch', async () => {
    await saveSession(storage, '12', { ...DATA, user: { id: 99 } })
    services.confirmSession.mockImplementation(() => { throw new Error('x') })
    expect(await bootSession(deps())).toBe('live')
    expect(auth.clear).not.toHaveBeenCalled()
  })

  it('a saved copy with no user is not restored', async () => {
    await storage.kvSet('session', { tokenId: '12', savedAt: 1, data: { old: true } })
    fetchSession.mockRejectedValue(noResponse())
    expect(await bootSession(deps())).toBe('pending')
    expect(session.restore).not.toHaveBeenCalled()
    expect(services.sessionPending).toBe(true)
  })
})
