// What a failed request means for queued work.

/** A 2xx answer whose body is not what the endpoint returns (a captive portal page, say). Treated like no answer. */
export class WrongShapeError extends Error {
  constructor(message = 'Unexpected response shape') {
    super(message)
    this.name = 'WrongShapeError'
  }
}

/** True when the request got no HTTP answer at all. */
export function isNoResponse(error) {
  if (!error) {
    return false
  }

  if (error.name === 'APIError') {
    return error.status === null || error.status === undefined
  }

  if (error.name === 'AbortError' || error.name === 'TimeoutError') {
    return true
  }

  if (error.name === 'FetchError') {
    return !error.response
  }

  return error instanceof TypeError
}

// One definition of "the server did not answer": no reply at all, or a reply
// that is not the server's (a sign-in page from a hotspot, say).
export const hasNoAnswer = (error) => error instanceof WrongShapeError || isNoResponse(error)

const STOP = { action: 'retry-later-stop', code: null }

/**
 * Maps a failure to what the sync engine should do.
 * kind: 'device.create' | 'device.update' | 'device.delete' | 'photo.add' | 'photo.remove'
 * action: 'retry-later-stop' | 'needs-sign-in' | 'needs-consent' | 'refused' (with code)
 *   | 'success' | 'retry-later' | 'rate-limited' | 'server-refusal'
 * For photo.add a 422 is reported as refused 'photo_refused': the engine
 * tries one fresh upload first and uses that code only if it fails again.
 */
export function classify(kind, error) {
  if (hasNoAnswer(error)) {
    return STOP
  }

  const status = error?.status

  if (status === 401) {
    return { action: 'needs-sign-in', code: null }
  }

  if (status === 403) {
    return error.data?.reason === 'consent_required'
      ? { action: 'needs-consent', code: null }
      : { action: 'refused', code: 'no_permission' }
  }

  if (status === 404) {
    if (kind === 'device.delete' || kind === 'photo.remove') {
      return { action: 'success', code: null }
    }

    return {
      action: 'refused',
      code: kind === 'device.create' ? 'event_gone' : 'item_gone',
    }
  }

  if (status === 409 || status === 425) {
    return { action: 'retry-later', code: null }
  }

  if (status === 429) {
    return { action: 'rate-limited', code: null }
  }

  if (status === 408 || status >= 500) {
    return { action: 'server-refusal', code: null }
  }

  if (status >= 400) {
    // 422 and any other definite refusal of this request.
    return {
      action: 'refused',
      code: kind === 'photo.add' ? 'photo_refused' : 'invalid',
    }
  }

  // No status we understand: do not lose the work, try again later.
  return STOP
}
