import { beforeEach, describe, expect, it, vi } from 'vitest'

const ofetchMock = vi.fn()
vi.mock('ofetch', () => ({
  ofetch: (...args) => ofetchMock(...args),
}))

const { default: BaseAPI } = await import('../../app/api/BaseAPI.js')
const { default: APIError } = await import('../../app/api/APIError.js')

describe('BaseAPI', () => {
  it('injects the Authorization header when a token is present', async () => {
    ofetchMock.mockResolvedValueOnce({ data: 'ok' })

    const api = new BaseAPI({
      base: 'http://localhost:8001',
      getToken: () => 'abc123',
      getLocale: () => null,
    })

    await api.$get('/api/v2/session')

    expect(ofetchMock).toHaveBeenCalledWith(
      '/api/v2/session',
      expect.objectContaining({
        headers: { Authorization: 'Bearer abc123' },
      })
    )
  })

  it('omits the Authorization header when there is no token', async () => {
    ofetchMock.mockResolvedValueOnce({ data: 'ok' })

    const api = new BaseAPI({
      base: 'http://localhost:8001',
      getToken: () => null,
      getLocale: () => null,
    })

    await api.$get('/api/v2/session')

    expect(ofetchMock).toHaveBeenCalledWith(
      '/api/v2/session',
      expect.objectContaining({ headers: {} })
    )
  })

  it('injects the locale as a query param on every call', async () => {
    ofetchMock.mockResolvedValueOnce({ data: 'ok' })

    const api = new BaseAPI({
      base: 'http://localhost:8001',
      getToken: () => null,
      getLocale: () => 'fr',
    })

    await api.$get('/api/v2/groups', { page: 1 })

    expect(ofetchMock).toHaveBeenCalledWith(
      '/api/v2/groups',
      expect.objectContaining({
        query: { page: 1, locale: 'fr' },
      })
    )
  })

  it('throws an APIError with status/data/path/method on failure', async () => {
    ofetchMock.mockRejectedValueOnce({
      response: { status: 422, _data: { message: 'Bad', errors: {} } },
    })

    const api = new BaseAPI({ base: 'http://localhost:8001' })

    await expect(api.$post('/api/v2/auth/login', {})).rejects.toMatchObject({
      status: 422,
      data: { message: 'Bad', errors: {} },
      path: '/api/v2/auth/login',
      method: 'POST',
    })

    ofetchMock.mockRejectedValueOnce({
      response: { status: 422, _data: { message: 'Bad', errors: {} } },
    })
    await expect(api.$post('/api/v2/auth/login', {})).rejects.toBeInstanceOf(
      APIError
    )
  })

  it('calls onUnauthorized only when a 401 comes from /session', async () => {
    const onUnauthorized = vi.fn()
    const api = new BaseAPI({ base: 'http://localhost:8001', onUnauthorized })

    ofetchMock.mockRejectedValueOnce({ response: { status: 401, _data: {} } })
    await expect(api.$get('/api/v2/session')).rejects.toBeInstanceOf(APIError)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)

    onUnauthorized.mockClear()

    ofetchMock.mockRejectedValueOnce({ response: { status: 401, _data: {} } })
    await expect(api.$get('/api/v2/groups/1')).rejects.toBeInstanceOf(
      APIError
    )
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('marks a failure with no response as offline and keeps the cause', async () => {
    const failure = new TypeError('Failed to fetch')
    ofetchMock.mockRejectedValueOnce(failure)

    const api = new BaseAPI({ base: 'http://localhost:8001' })
    const error = await api.$get('/api/v2/groups').catch((e) => e)

    expect(error).toBeInstanceOf(APIError)
    expect(error.status).toBeNull()
    expect(error.offline).toBe(true)
    expect(error.cause).toBe(failure)
  })

  it('does not mark a failure with a response as offline', async () => {
    const failure = { response: { status: 500, _data: {} } }
    ofetchMock.mockRejectedValueOnce(failure)

    const api = new BaseAPI({ base: 'http://localhost:8001' })
    const error = await api.$get('/api/v2/groups').catch((e) => e)

    expect(error.offline).toBe(false)
    expect(error.status).toBe(500)
    expect(error.cause).toBe(failure)
  })
})

describe('BaseAPI with the offline layer', () => {
  beforeEach(() => {
    ofetchMock.mockReset()
  })

  function setup({ saved = null, online = true, cacheable = true, writeImpl } = {}) {
    const services = {
      connectivity: {
        online,
        reportResponse: vi.fn(),
        reportNoResponse: vi.fn(),
      },
      sync: { noteSuccess: vi.fn() },
      cache: {
        isCacheable: vi.fn(() => cacheable),
        read: vi.fn(async () => saved),
        write: vi.fn(writeImpl || (async () => true)),
        owner: vi.fn(() => 'tok1'),
      },
      noteServedFromCache: vi.fn(),
      noteNotSaved: vi.fn(),
    }
    const api = new BaseAPI({
      base: 'http://localhost:8001',
      getToken: () => 'tok',
      getLocale: () => 'fr',
      offline: () => services,
    })

    return { api, services }
  }

  const savedCopy = { body: { data: 'old' }, savedAt: 123 }

  it('passes exactly today\'s ofetch options when the layer is off', async () => {
    ofetchMock.mockResolvedValueOnce({ data: 1 })
    const api = new BaseAPI({
      base: 'http://x',
      getToken: () => 'tok',
      getLocale: () => 'fr',
      offline: () => null,
    })

    await api.$get('/api/v2/groups', { page: 1 })

    expect(ofetchMock).toHaveBeenCalledWith('/api/v2/groups', {
      baseURL: 'http://x',
      method: 'GET',
      query: { page: 1, locale: 'fr' },
      body: undefined,
      headers: { Authorization: 'Bearer tok' },
    })
  })

  it('sends retry 0 and a 20 s timeout on a GET with no saved copy', async () => {
    ofetchMock.mockResolvedValueOnce({ data: 1 })
    const { api } = setup()

    await api.$get('/api/v2/groups')

    expect(ofetchMock.mock.calls[0][1]).toMatchObject({ retry: 0, timeout: 20000 })
  })

  it('hands the owner from when the request started to the cache write', async () => {
    const { api, services } = setup()
    let current = 'A'
    services.cache.owner.mockImplementation(() => current)
    ofetchMock.mockImplementationOnce(async () => {
      current = 'B'

      return { secret: 'A-data' }
    })

    await api.$get('/api/v2/users/me')

    expect(services.cache.write).toHaveBeenCalledWith(
      '/api/v2/users/me',
      undefined,
      { secret: 'A-data' },
      'A'
    )
  })

  it('uses an 8 s timeout when a saved copy exists', async () => {
    ofetchMock.mockResolvedValueOnce({ data: 1 })
    const { api } = setup({ saved: savedCopy })

    await api.$get('/api/v2/groups')

    expect(ofetchMock.mock.calls[0][1]).toMatchObject({ retry: 0, timeout: 8000 })
  })

  it.each([
    ['$post', 'POST'],
    ['$patch', 'PATCH'],
    ['$put', 'PUT'],
    ['$del', 'DELETE'],
  ])('%s has retry 0 and no timeout', async (fn, method) => {
    ofetchMock.mockResolvedValueOnce({})
    const { api } = setup()

    await api[fn]('/api/v2/groups/1', { a: 1 })

    const options = ofetchMock.mock.calls[0][1]
    expect(options.method).toBe(method)
    expect(options.retry).toBe(0)
    expect('timeout' in options).toBe(false)
  })

  it('gives a write from an instance with a request timeout that timeout, and a GET too', async () => {
    ofetchMock.mockResolvedValue({})
    const { api } = setup()
    api.requestTimeout = 20000

    await api.$post('/api/v2/devices', { a: 1 })
    await api.$get('/api/v2/events/1')

    expect(ofetchMock.mock.calls[0][1]).toMatchObject({ retry: 0, timeout: 20000 })
    expect(ofetchMock.mock.calls[1][1]).toMatchObject({ retry: 0, timeout: 20000 })
  })

  it('ignores a request timeout when the layer is off', async () => {
    ofetchMock.mockResolvedValueOnce({})
    const api = new BaseAPI({ base: 'http://localhost:8001', requestTimeout: 20000 })

    await api.$post('/api/v2/devices', {})

    expect('timeout' in ofetchMock.mock.calls[0][1]).toBe(false)
  })

  it('reports a response on success and on an HTTP error', async () => {
    const { api, services } = setup()

    ofetchMock.mockResolvedValueOnce({ data: 1 })
    await api.$get('/api/v2/groups')
    expect(services.connectivity.reportResponse).toHaveBeenCalledTimes(1)

    ofetchMock.mockRejectedValueOnce({ response: { status: 500, _data: {} } })
    await expect(api.$get('/api/v2/groups')).rejects.toBeInstanceOf(APIError)
    expect(services.connectivity.reportResponse).toHaveBeenCalledTimes(2)
    expect(services.connectivity.reportNoResponse).not.toHaveBeenCalled()
  })

  it('tells the sender about a successful request, not about an HTTP error', async () => {
    const { api, services } = setup()

    ofetchMock.mockRejectedValueOnce({ response: { status: 500, _data: {} } })
    await expect(api.$get('/api/v2/groups')).rejects.toBeInstanceOf(APIError)
    expect(services.sync.noteSuccess).not.toHaveBeenCalled()

    ofetchMock.mockResolvedValueOnce({ data: 1 })
    await api.$get('/api/v2/groups')
    expect(services.sync.noteSuccess).toHaveBeenCalledTimes(1)
  })

  it('reports no response when nothing came back', async () => {
    ofetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const { api, services } = setup()

    await expect(api.$post('/api/v2/groups', {})).rejects.toMatchObject({
      offline: true,
    })
    expect(services.connectivity.reportNoResponse).toHaveBeenCalledTimes(1)
    expect(services.connectivity.reportResponse).not.toHaveBeenCalled()
  })

  it('writes a cacheable GET answer without waiting and with the original params', async () => {
    ofetchMock.mockResolvedValueOnce({ data: 1 })
    let release
    const { api, services } = setup({
      writeImpl: () => new Promise((resolve) => (release = resolve)),
    })

    const result = await api.$get('/api/v2/groups', { page: 2 })

    expect(result).toEqual({ data: 1 })
    expect(services.cache.write).toHaveBeenCalledWith(
      '/api/v2/groups',
      { page: 2 },
      { data: 1 },
      'tok1'
    )
    release()
  })

  it('a failing write does not fail the request', async () => {
    ofetchMock.mockResolvedValueOnce({ data: 1 })
    const { api } = setup({
      writeImpl: async () => {
        throw new Error('quota')
      },
    })

    await expect(api.$get('/api/v2/groups')).resolves.toEqual({ data: 1 })
  })

  it('a write that throws at once does not fail the request', async () => {
    ofetchMock.mockResolvedValueOnce({ data: 1 })
    const { api } = setup({
      writeImpl: () => {
        throw new Error('sync boom')
      },
    })

    await expect(api.$get('/api/v2/groups')).resolves.toEqual({ data: 1 })
  })

  it('serves the saved copy without calling ofetch when known offline', async () => {
    const { api, services } = setup({ saved: savedCopy, online: false })

    const result = await api.$get('/api/v2/groups')

    expect(result).toEqual({ data: 'old' })
    expect(ofetchMock).not.toHaveBeenCalled()
    expect(services.noteServedFromCache).toHaveBeenCalledWith('/api/v2/groups', 123)
  })

  it('tries the network when offline is believed but nothing is saved', async () => {
    ofetchMock.mockResolvedValueOnce({ data: 'fresh' })
    const { api } = setup({ online: false })

    await expect(api.$get('/api/v2/groups')).resolves.toEqual({ data: 'fresh' })
    expect(ofetchMock).toHaveBeenCalledTimes(1)
  })

  it('returns the saved copy when there is no response', async () => {
    ofetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const { api, services } = setup({ saved: savedCopy })

    await expect(api.$get('/api/v2/groups')).resolves.toEqual({ data: 'old' })
    expect(ofetchMock).toHaveBeenCalledTimes(1)
    expect(services.noteServedFromCache).toHaveBeenCalledWith('/api/v2/groups', 123)
    expect(services.connectivity.reportNoResponse).toHaveBeenCalled()
  })

  it('throws an offline APIError and notes it when there is no response and nothing saved', async () => {
    ofetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const { api, services } = setup()

    const error = await api.$get('/api/v2/groups').catch((e) => e)

    expect(error).toBeInstanceOf(APIError)
    expect(error.offline).toBe(true)
    expect(ofetchMock).toHaveBeenCalledTimes(1)
    expect(services.noteNotSaved).toHaveBeenCalledWith('/api/v2/groups')
  })

  it.each([500, 404])('throws an HTTP %s and does not use the saved copy', async (status) => {
    ofetchMock.mockRejectedValueOnce({ response: { status, _data: {} } })
    const { api, services } = setup({ saved: savedCopy })

    await expect(api.$get('/api/v2/groups')).rejects.toMatchObject({
      status,
      offline: false,
    })
    expect(services.noteServedFromCache).not.toHaveBeenCalled()
    expect(services.noteNotSaved).not.toHaveBeenCalled()
  })

  it('never touches the cache for a non-cacheable GET', async () => {
    ofetchMock.mockResolvedValueOnce({ data: 1 })
    const { api, services } = setup({ cacheable: false, saved: savedCopy, online: false })

    await expect(api.$get('/api/v2/session')).resolves.toEqual({ data: 1 })
    expect(services.cache.read).not.toHaveBeenCalled()
    expect(services.cache.write).not.toHaveBeenCalled()

    ofetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(api.$get('/api/v2/session')).rejects.toMatchObject({ offline: true })
    expect(services.noteNotSaved).not.toHaveBeenCalled()
    expect(services.noteServedFromCache).not.toHaveBeenCalled()
  })

  it('never reads or writes the cache for a write request', async () => {
    ofetchMock.mockResolvedValueOnce({ data: 1 })
    const { api, services } = setup()

    await api.$post('/api/v2/groups', {})

    expect(services.cache.isCacheable).not.toHaveBeenCalled()
    expect(services.cache.write).not.toHaveBeenCalled()
  })

  describe("a hotspot's sign-in page in place of the answer", () => {
    const page = '<html>Sign in to the hall Wi-Fi</html>'

    it('is no answer: the saved copy is shown, and the page is neither kept nor counted as being online', async () => {
      ofetchMock.mockResolvedValueOnce(page)
      const { api, services } = setup({ saved: savedCopy })

      await expect(api.$get('/api/v2/groups')).resolves.toEqual(savedCopy.body)
      expect(services.cache.write).not.toHaveBeenCalled()
      expect(services.connectivity.reportResponse).not.toHaveBeenCalled()
      expect(services.connectivity.reportNoResponse).toHaveBeenCalledTimes(1)
      expect(services.sync.noteSuccess).not.toHaveBeenCalled()
    })

    it('is no answer either when it comes with status 511', async () => {
      ofetchMock.mockRejectedValueOnce({ response: { status: 511, _data: page } })
      const { api, services } = setup({ saved: savedCopy })

      await expect(api.$get('/api/v2/groups')).resolves.toEqual(savedCopy.body)
      expect(services.connectivity.reportResponse).not.toHaveBeenCalled()
    })

    it('fails like a lost connection when nothing is saved, for a write as well', async () => {
      const { api } = setup()

      for (const call of [() => api.$get('/api/v2/groups'), () => api.$post('/api/v2/devices', {})]) {
        ofetchMock.mockResolvedValueOnce(page)
        const error = await call().catch((e) => e)

        expect(error).toBeInstanceOf(APIError)
        expect(error.offline).toBe(true)
      }
    })

    it('changes nothing on the website, where the layer is off', async () => {
      ofetchMock.mockResolvedValueOnce(page)

      await expect(new BaseAPI({ base: 'http://localhost:8001' }).$get('/api/v2/groups')).resolves.toBe(page)
    })
  })

  it('an answer with no body is still an answer', async () => {
    ofetchMock.mockResolvedValueOnce(undefined)
    const { api, services } = setup()

    await expect(api.$del('/api/v2/devices/1')).resolves.toBeUndefined()
    expect(services.connectivity.reportResponse).toHaveBeenCalledTimes(1)
  })

  it('still signs out on a 401 from /session with the layer on', async () => {
    ofetchMock.mockRejectedValueOnce({ response: { status: 401, _data: {} } })
    const onUnauthorized = vi.fn()
    const { services } = setup({ cacheable: false })
    const api = new BaseAPI({ base: 'x', onUnauthorized, offline: () => services })

    await expect(api.$get('/api/v2/session')).rejects.toBeInstanceOf(APIError)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })
})
