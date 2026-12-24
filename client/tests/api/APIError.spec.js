import { describe, expect, it } from 'vitest'
import APIError from '../../app/api/APIError.js'

describe('APIError', () => {
  it('keeps the message format for errors with a response', () => {
    const error = new APIError({ status: 500, data: null, path: '/x', method: 'GET' })
    expect(error.message).toBe('API request failed: GET /x (500)')
    expect(error.offline).toBe(false)
  })

  it('prefers the server message for errors with a response', () => {
    const error = new APIError({ status: 422, data: { message: 'Bad' }, path: '/x', method: 'POST' })
    expect(error.message).toBe('Bad')
    expect(error.offline).toBe(false)
  })

  it('keeps today\'s message for an error with no response, and flags it offline', () => {
    const cause = new TypeError('Failed to fetch')
    const error = new APIError({ status: null, data: null, path: '/x', method: 'GET', cause })
    expect(error.message).toBe('API request failed: GET /x (null)')
    expect(error.offline).toBe(true)
    expect(error.cause).toBe(cause)
  })

  it('has no cause unless one is given', () => {
    const error = new APIError({ status: 404, data: null, path: '/x', method: 'GET' })
    expect(error.cause).toBeUndefined()
  })
})
