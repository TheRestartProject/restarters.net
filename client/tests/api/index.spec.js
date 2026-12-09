import { beforeEach, describe, expect, it, vi } from 'vitest'
import createApi, { createRawApi } from '../../app/api/index.js'

const ofetchMock = vi.fn()
vi.mock('ofetch', () => ({ ofetch: (...args) => ofetchMock(...args) }))

// What BaseAPI needs of the layer, plus the wrapper under test.
function layer(deviceApi) {
  return {
    deviceApi,
    connectivity: { online: true, reportResponse: vi.fn(), reportNoResponse: vi.fn() },
    cache: { owner: () => 'tok1', isCacheable: () => false },
    noteServedFromCache: vi.fn(),
    noteNotSaved: vi.fn(),
  }
}

describe('api/index: the offline layer decides per call', () => {
  let services

  function build() {
    return createApi({ base: 'http://x', offline: () => services })
  }

  beforeEach(() => {
    ofetchMock.mockReset()
    ofetchMock.mockResolvedValue({ data: 'plain' })
    services = null
  })

  it('uses the plain requests when the layer is off', async () => {
    const api = build()

    const reply = await api.device.create({ a: 1 })

    expect(reply).toEqual({ data: 'plain' })
    expect(ofetchMock.mock.calls[0][0]).toBe('/api/v2/devices')
    expect(ofetchMock.mock.calls[0][1].method).toBe('POST')
  })

  it('sends device calls and the event device list to the wrapper once the layer is registered', async () => {
    const api = build()
    const deviceApi = {
      create: vi.fn(async () => 'wrapped create'),
      update: vi.fn(async () => 'wrapped update'),
      del: vi.fn(async () => 'wrapped del'),
      devices: vi.fn(async () => 'wrapped list'),
      options: vi.fn(async () => 'wrapped options'),
    }

    // Registered after the object was built, and decided on every call.
    services = layer(deviceApi)

    expect(await api.device.create({ a: 1 })).toBe('wrapped create')
    expect(await api.device.update(3, { a: 1 })).toBe('wrapped update')
    expect(await api.device.del(3)).toBe('wrapped del')
    expect(await api.device.options()).toBe('wrapped options')
    expect(await api.event.devices(9)).toBe('wrapped list')
    expect(deviceApi.create).toHaveBeenCalledWith({ a: 1 })
    expect(deviceApi.devices).toHaveBeenCalledWith(9)
    expect(ofetchMock).not.toHaveBeenCalled()

    // And back to the plain requests when it is switched off again.
    services = null
    expect(await api.event.devices(9)).toEqual({ data: 'plain' })
    expect(ofetchMock.mock.calls[0][0]).toBe('/api/v2/events/9/devices')
  })

  it('leaves every other method alone while the layer is on', async () => {
    const api = build()
    services = layer({ create: vi.fn(), devices: vi.fn() })

    await api.event.get(4)
    await api.group.get(2)
    await api.device.update(1, {})

    expect(ofetchMock.mock.calls.map((c) => c[0])).toEqual(['/api/v2/events/4', '/api/v2/groups/2', '/api/v2/devices/1'])
  })

  it('falls back to the plain method for a wrapper that lacks it', async () => {
    const api = build()
    services = layer({})

    await api.device.brands()

    expect(ofetchMock.mock.calls[0][0]).toBe('/api/v2/brands')
  })

  it('gives the raw instances to a caller that must not be wrapped', async () => {
    const config = { base: 'http://x', offline: () => layer({ create: vi.fn(async () => 'wrapped') }) }
    const raw = createRawApi(config)

    expect(await raw.device.create({})).toEqual({ data: 'plain' })
    expect(createApi(config, raw).event.get).toBeTypeOf('function')
  })
})
