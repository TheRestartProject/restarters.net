import { describe, expect, it } from 'vitest'
import APIError from '../../app/api/APIError.js'
import { WrongShapeError, classify, hasNoAnswer, isNoResponse } from '../../app/offline/errors.js'

const http = (status, data = null) =>
  new APIError({ status, data, path: '/x', method: 'POST' })
const none = () => new APIError({ status: null, data: null, path: '/x', method: 'POST', cause: new TypeError('Failed to fetch') })

describe('isNoResponse', () => {
  it('is true for failures that got no HTTP answer', () => {
    expect(isNoResponse(none())).toBe(true)
    expect(isNoResponse(new TypeError('Failed to fetch'))).toBe(true)
    expect(isNoResponse(new DOMException('aborted', 'AbortError'))).toBe(true)
    expect(isNoResponse(new DOMException('slow', 'TimeoutError'))).toBe(true)
    const fetchError = new Error('x')
    fetchError.name = 'FetchError'
    expect(isNoResponse(fetchError)).toBe(true)
  })

  it('is false when the server answered, and for non-errors', () => {
    expect(isNoResponse(http(500))).toBe(false)
    expect(isNoResponse(http(404))).toBe(false)
    const withResponse = new Error('x')
    withResponse.name = 'FetchError'
    withResponse.response = { status: 500 }
    expect(isNoResponse(withResponse)).toBe(false)
    expect(isNoResponse(new Error('plain'))).toBe(false)
    expect(isNoResponse(null)).toBe(false)
    expect(isNoResponse(undefined)).toBe(false)
  })
})

const ALL = ['device.create', 'device.update', 'device.delete', 'photo.add', 'photo.remove']
const consent = http(403, { message: 'Data consent is required before making changes.', reason: 'consent_required' })

const rows = [
  ['no response', () => none(), ALL, { action: 'retry-later-stop', code: null }],
  ['timeout', () => new DOMException('slow', 'TimeoutError'), ALL, { action: 'retry-later-stop', code: null }],
  ['2xx with the wrong shape', () => new WrongShapeError(), ALL, { action: 'retry-later-stop', code: null }],
  ['401', () => http(401), ALL, { action: 'needs-sign-in', code: null }],
  ['403 consent_required', () => consent, ALL, { action: 'needs-consent', code: null }],
  ['403 other reason', () => http(403, { reason: 'something_else' }), ALL, { action: 'refused', code: 'no_permission' }],
  ['403 with no body', () => http(403), ALL, { action: 'refused', code: 'no_permission' }],
  ['404', () => http(404), ['device.create'], { action: 'refused', code: 'event_gone' }],
  ['404', () => http(404), ['device.update', 'photo.add'], { action: 'refused', code: 'item_gone' }],
  ['404', () => http(404), ['device.delete', 'photo.remove'], { action: 'success', code: null }],
  ['409', () => http(409), ALL, { action: 'retry-later', code: null }],
  ['425', () => http(425), ALL, { action: 'retry-later', code: null }],
  ['422', () => http(422, { errors: {} }), ['device.create', 'device.update', 'device.delete', 'photo.remove'], { action: 'refused', code: 'invalid' }],
  ['422', () => http(422, { errors: {} }), ['photo.add'], { action: 'refused', code: 'photo_refused' }],
  ['429', () => http(429), ALL, { action: 'rate-limited', code: null }],
  ['408', () => http(408), ALL, { action: 'server-refusal', code: null }],
  ['500', () => http(500), ALL, { action: 'server-refusal', code: null }],
  ['502', () => http(502), ALL, { action: 'server-refusal', code: null }],
  ['503', () => http(503), ALL, { action: 'server-refusal', code: null }],
]

describe('classify', () => {
  for (const [label, make, kinds, expected] of rows) {
    for (const kind of kinds) {
      it(`${kind} with ${label} is ${expected.action}${expected.code ? ` (${expected.code})` : ''}`, () => {
        expect(classify(kind, make())).toEqual(expected)
      })
    }
  }

  it('refuses other definite 4xx answers rather than retrying them forever', () => {
    expect(classify('device.create', http(400))).toEqual({ action: 'refused', code: 'invalid' })
    expect(classify('photo.add', http(413))).toEqual({ action: 'refused', code: 'photo_refused' })
  })

  it('keeps work for later when the failure is not understood', () => {
    expect(classify('device.update', new Error('weird'))).toEqual({ action: 'retry-later-stop', code: null })
  })
})

describe('hasNoAnswer', () => {
  it('covers no reply and a reply that is not the site\'s, nothing else', () => {
    expect(hasNoAnswer(none())).toBe(true)
    expect(hasNoAnswer(new WrongShapeError())).toBe(true)
    expect(hasNoAnswer(http(500))).toBe(false)
  })
})
