import { WrongShapeError, hasNoAnswer } from './errors.js'
import { clearSession, loadSession, saveSession, tokenIdOf } from './sessionCache.js'

// Who is signed in when the app starts, or when the connection comes back.
// Only a definite "you are not signed in" answer signs the person out: having
// no signal must never delete the saved token.

const noAnswer = hasNoAnswer

// A saved copy that cannot be read or written must not stop the app starting.
async function quietly(fn, fallback = null) {
  try {
    return await fn()
  } catch {
    return fallback
  }
}

async function signOut({ services, auth }) {
  auth.clear()
  // Nobody is waiting for a session any more; a stale flag would make the
  // route guard skip role and consent checks for the next person to sign in.
  services.sessionPending = false
  await quietly(() => clearSession(services.storage))
}

async function remember({ services }, tokenId, data) {
  if (tokenId !== null) {
    await quietly(() => saveSession(services.storage, tokenId, data))
  }

}

// Told after the answer is saved, outside the try that handles a failed
// fetch: a throw here must not turn a live answer into an error.
function confirm({ services }, data) {
  services.sessionPending = false

  try {
    services.confirmSession?.(data.user.id)
  } catch {
    // The answer itself is good; confirmation is bookkeeping.
  }
}

// The saved copy says who is signed in; whatever was computed before that
// (the layer starts first) is computed again.
function restoreSaved({ services, session }, saved) {
  session.restore(saved)

  try {
    services.sessionChanged?.()?.catch?.(() => {})
  } catch {
    // Bookkeeping only.
  }
}

const isCurrent = ({ auth }, tokenId) => tokenIdOf(auth.token) === tokenId

// Only the site can say that nobody is signed in: a reply that is not a
// session (a hotspot's page, say) says nothing about it.
async function askSession({ fetchSession }) {
  const data = await fetchSession()

  if (data === null || typeof data !== 'object') {
    throw new WrongShapeError()
  }

  return data
}

/**
 * App start. Returns 'live' (answered and saved), 'restored' (the saved copy
 * for this token), 'pending' (token kept, nothing to show yet), 'signed-out'
 * or 'guest'. fetchSession() only returns the payload: it is applied to the
 * session store here, once we know the token is still the one that asked.
 */
export async function bootSession(deps) {
  const { services, auth, session, fetchSession } = deps

  if (!auth.token) {
    // A guest still needs the site's identity; nothing is ever restored.
    try {
      session.restore(await fetchSession())
    } catch {
      auth.clear()
    }

    return 'guest'
  }

  const tokenId = tokenIdOf(auth.token)
  let data

  try {
    data = await askSession(deps)

    if (!isCurrent(deps, tokenId)) {
      return 'unchanged'
    }

    if (!data.user) {
      await signOut(deps)
      return 'signed-out'
    }

    session.restore(data)
    await remember(deps, tokenId, data)

    if (!isCurrent(deps, tokenId)) {
      return 'unchanged'
    }
  } catch (error) {
    if (!isCurrent(deps, tokenId)) {
      return 'unchanged'
    }

    const saved = await quietly(() => loadSession(services.storage, tokenId))

    if (noAnswer(error)) {
      if (saved) {
        restoreSaved(deps, saved)
        return 'restored'
      }

      services.sessionPending = true
      return 'pending'
    }

    if (error?.status === 401) {
      await signOut(deps)
      return 'signed-out'
    }

    // Any other failure (a 5xx): trust the saved copy if there is one.
    if (saved) {
      restoreSaved(deps, saved)
      return 'restored'
    }

    auth.clear()
    return 'signed-out'
  }

  confirm(deps, data)
  return 'live'
}

/**
 * The connection is back and the session is still unconfirmed. Returns 'live',
 * 'signed-out' or 'unchanged' (no answer: stay as we are).
 */
export async function retrySession(deps) {
  const { auth, session } = deps

  if (!auth.token) {
    return 'unchanged'
  }

  const tokenId = tokenIdOf(auth.token)

  try {
    const data = await askSession(deps)

    if (!isCurrent(deps, tokenId)) {
      return 'unchanged'
    }

    if (!data.user) {
      await signOut(deps)
      return 'signed-out'
    }

    session.restore(data)
    await remember(deps, tokenId, data)

    if (!isCurrent(deps, tokenId)) {
      return 'unchanged'
    }

    confirm(deps, data)
    return 'live'
  } catch (error) {
    if (!isCurrent(deps, tokenId)) {
      return 'unchanged'
    }

    if (!noAnswer(error) && error?.status === 401) {
      await signOut(deps)
      return 'signed-out'
    }

    return 'unchanged'
  }
}
