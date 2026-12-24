import { ofetch } from 'ofetch'
import APIError from './APIError.js'
import { WrongShapeError } from '../offline/errors.js'

/**
 * Base class for API resource classes (SessionAPI, AuthAPI, ...).
 *
 * Construction is decoupled from Pinia/i18n so it can be unit-tested without
 * a Nuxt app context: the plugin (plugins/api.ts) supplies live getters for
 * the token/locale/unauthorized-callback, and tests can supply stub ones.
 *
 * config:
 *   base            - API base URL (runtimeConfig.public.apiBase)
 *   getToken()      - returns the current auth token, or null/undefined
 *   getLocale()     - returns the current i18n locale code, or null/undefined
 *   onUnauthorized() - called when a 401 comes back from /session (see §4.4
 *                      client conventions: a 401 elsewhere must NOT log out)
 *   offline()       - the live offline services, or null when the layer is
 *                      off (then requests behave exactly as on the website)
 *   requestTimeout  - ms; only with the layer on, and only for an instance
 *                      made for the sender (see offline/index.js): its
 *                      requests give up after this long instead of hanging
 */
export default class BaseAPI {
  constructor(config = {}) {
    this.base = config.base
    this.getToken = config.getToken || (() => null)
    this.getLocale = config.getLocale || (() => null)
    this.onUnauthorized = config.onUnauthorized || (() => {})
    this.offline = config.offline || (() => null)
    this.requestTimeout = config.requestTimeout
  }

  async $request(method, path, { params, body } = {}) {
    const token = this.getToken()
    const locale = this.getLocale()

    // Every API call carries the locale so the server's APISetLocale
    // middleware can localize response strings (design.md §4 conventions).
    const query = { ...(params || {}) }
    if (locale) {
      query.locale = locale
    }

    const headers = {}
    if (token) {
      headers.Authorization = `Bearer ${token}`
    }

    const services = this.offline()
    // Who is signed in as the request starts: the answer is saved for that
    // person only, even if someone else signs in before it arrives.
    const requestOwner = services !== null ? services.cache.owner() : null
    const cacheable =
      services !== null &&
      method === 'GET' &&
      services.cache.isCacheable(method, path)

    // A saved copy is looked up first: it decides the timeout, and when the
    // phone already knows it is offline it is the answer.
    let saved = null
    if (cacheable) {
      try {
        saved = await services.cache.read(path, params)
      } catch {
        saved = null
      }

      if (saved && services.connectivity.online === false) {
        services.noteServedFromCache(path, saved.savedAt)

        return saved.body
      }
    }

    const options = {
      baseURL: this.base,
      method,
      query,
      body,
      headers,
    }

    if (services !== null) {
      // ofetch re-sends a failed GET once by itself; the layer decides what
      // to do about a failure, and a repeated write is not always safe.
      options.retry = 0

      if (method === 'GET') {
        options.timeout = saved ? 8000 : 20000
      }

      if (this.requestTimeout) {
        options.timeout = this.requestTimeout
      }
    }

    try {
      const result = await ofetch(path, options)

      if (services !== null) {
        // The API answers in JSON. Text is somebody else's page, usually a
        // hotspot asking for a sign-in: handled below as no answer at all.
        if (typeof result === 'string' && result !== '') {
          throw new WrongShapeError()
        }

        services.connectivity.reportResponse()
        // Any success counts for "something else worked", which is what turns
        // an item the site keeps refusing into one the person is told about.
        services.sync?.noteSuccess?.()

        if (cacheable && result !== null && typeof result === 'object') {
          this._saveCopy(services, path, params, result, requestOwner)
        }
      }

      return result
    } catch (error) {
      let status = error?.response?.status ?? error?.statusCode ?? null

      // "Network authentication required": the hotspot speaking, not the site.
      if (services !== null && status === 511) {
        status = null
      }

      const data = error?.response?._data ?? error?.data ?? null

      // Only /session's 401 means "you are no longer logged in" - a 401 on
      // any other endpoint leaves the session intact (design.md §4.4).
      if (status === 401 && this._isSessionPath(path)) {
        this.onUnauthorized()
      }

      if (services !== null) {
        if (status === null) {
          services.connectivity.reportNoResponse()

          // The server never answered, so what the phone saved is the best
          // answer there is. An HTTP error is a real answer: never masked.
          if (cacheable && saved) {
            services.noteServedFromCache(path, saved.savedAt)

            return saved.body
          }

          if (cacheable) {
            services.noteNotSaved(path)
          }
        } else {
          services.connectivity.reportResponse()
        }
      }

      throw new APIError({ status, data, path, method, cause: error })
    }
  }

  // Fire and forget: a copy that cannot be saved must not fail the request.
  _saveCopy(services, path, params, body, requestOwner) {
    try {
      Promise.resolve(services.cache.write(path, params, body, requestOwner)).catch(() => {})
    } catch {
      // Nothing to do: the answer has already been returned to the caller.
    }
  }

  _isSessionPath(path) {
    return path === '/api/v2/session' || path.startsWith('/api/v2/session?')
  }

  $get(path, params) {
    return this.$request('GET', path, { params })
  }

  $post(path, body) {
    return this.$request('POST', path, { body })
  }

  $patch(path, body) {
    return this.$request('PATCH', path, { body })
  }

  $put(path, body) {
    return this.$request('PUT', path, { body })
  }

  $del(path, body) {
    return this.$request('DELETE', path, { body })
  }
}
