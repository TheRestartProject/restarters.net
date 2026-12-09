// The last good /session answer, kept per token so the app can open with no
// signal and still show who is signed in. It is for display only: the server
// decides every permission.
const KEY = 'session'

/** The part of a bearer token before '|' (Sanctum's token id), or null. */
export function tokenIdOf(token) {
  if (typeof token !== 'string') {
    return null
  }

  const at = token.indexOf('|')

  return at > 0 ? token.slice(0, at) : null
}

export async function saveSession(storage, tokenId, data) {
  await storage.kvSet(KEY, { tokenId: String(tokenId), savedAt: Date.now(), data })
}

/** The saved session, but only when it was saved for this same token id. */
export async function loadSession(storage, tokenId) {
  if (tokenId === null || tokenId === undefined) {
    return null
  }

  const saved = await storage.kvGet(KEY)

  if (!saved || saved.tokenId !== String(tokenId) || !saved.data?.user?.id) {
    return null
  }

  return saved.data
}

export async function clearSession(storage) {
  await storage.kvDel(KEY)
}
