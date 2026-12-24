// Photos picked while there is no signal: shrunk to fit the server's limit,
// kept on the phone, uploaded later by the sync engine.

import APIError from '../api/APIError.js'
import { WrongShapeError } from './errors.js'

const MB = 1024 * 1024
const MAX_PICKED_BYTES = 40 * 1000 * 1000
const RESIZE_ON_DECODE_FROM = 1.5 * MB
const MAX_LONG_EDGE = 2048
// The server refuses anything over 2 MiB when a photo is attached.
const MAX_RESULT_BYTES = Math.floor(1.9 * MB)
const MIN_FREE_BYTES = 50 * MB
const MAX_KEPT_BYTES = 300 * MB
const READ_ATTEMPTS = 3
const STALL_MS = 30_000
const ESTIMATE_WAIT_MS = 3000
const ATTEMPTS_KEPT = 20

// Quality first, then a smaller picture.
const LADDER = [
  [MAX_LONG_EDGE, 0.8],
  [MAX_LONG_EDGE, 0.7],
  [MAX_LONG_EDGE, 0.6],
  [MAX_LONG_EDGE, 0.5],
  [1600, 0.5],
  [1280, 0.5],
]

/** The photo could not be kept on the phone. reason: 'space' | 'decode' | 'storage'. */
export class PhotoNotKeptError extends Error {
  constructor(reason = 'decode', message = 'The photo could not be kept') {
    super(message)
    this.name = 'PhotoNotKeptError'
    this.reason = reason
  }
}

/** The picked file is too large to even try to shrink. */
export class PhotoTooBigError extends PhotoNotKeptError {
  constructor() {
    super('space', 'The photo is too big')
    this.name = 'PhotoTooBigError'
  }
}

function dimensions(width, height, edge) {
  const long = Math.max(width, height)
  const scale = Math.min(1, edge / long)

  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))]
}

function makeCanvas(env, width, height) {
  if (typeof env.OffscreenCanvas === 'function') {
    const canvas = new env.OffscreenCanvas(width, height)

    return {
      context: canvas.getContext('2d'),
      resize(w, h) {
        canvas.width = w
        canvas.height = h
      },
      toBlob: (type, quality) => canvas.convertToBlob({ type, quality }),
    }
  }

  const canvas = env.document?.createElement?.('canvas')
  if (!canvas) {
    throw new Error('No canvas available')
  }
  canvas.width = width
  canvas.height = height

  return {
    context: canvas.getContext('2d'),
    resize(w, h) {
      canvas.width = w
      canvas.height = h
    },
    toBlob: (type, quality) =>
      new Promise((resolve) => canvas.toBlob(resolve, type, quality)),
  }
}

/**
 * Shrinks a picked picture to a JPEG of at most 1.9 MiB with a long edge of at
 * most 2048 px. The real decode and encode can only be checked on a device;
 * env is injectable so the control flow can be tested.
 */
export async function preparePhoto(file, env = globalThis) {
  if (file.size > MAX_PICKED_BYTES) {
    throw new PhotoTooBigError()
  }

  let bitmap = null
  try {
    // Chromium scales while decoding, so a 50-megapixel photo never needs
    // its full size in memory. Small files are decoded as they are, so they
    // are not blown up.
    const options =
      file.size >= RESIZE_ON_DECODE_FROM
        ? { resizeWidth: MAX_LONG_EDGE, resizeQuality: 'high', imageOrientation: 'from-image' }
        : { imageOrientation: 'from-image' }
    bitmap = await env.createImageBitmap(file, options)

    let canvas = null
    let last = null
    for (const [edge, quality] of LADDER) {
      const [width, height] = dimensions(bitmap.width, bitmap.height, edge)
      // A picture already smaller than this step would come out the same.
      if (last && last.width === width && last.height === height && quality >= last.quality) {
        continue
      }
      last = { width, height, quality }

      if (canvas) {
        canvas.resize(width, height)
      } else {
        canvas = makeCanvas(env, width, height)
      }
      // JPEG has no transparency: without this a transparent PNG goes black.
      canvas.context.fillStyle = '#fff'
      canvas.context.fillRect(0, 0, width, height)
      canvas.context.drawImage(bitmap, 0, 0, width, height)

      const blob = await canvas.toBlob('image/jpeg', quality)
      if (blob && blob.size > 0 && blob.size <= MAX_RESULT_BYTES) {
        return {
          bytes: await blob.arrayBuffer(),
          type: 'image/jpeg',
          width,
          height,
          size: blob.size,
        }
      }
    }

    throw new PhotoNotKeptError('decode', 'The photo could not be made small enough')
  } catch (e) {
    if (e instanceof PhotoNotKeptError) {
      throw e
    }
    throw new PhotoNotKeptError('decode', e?.message || 'The photo could not be read')
  } finally {
    bitmap?.close?.()
  }
}

/** Records a photo that could not be kept, newest first, so it can be listed. */
export async function recordPhotoAttempt(storage, entry) {
  await storage.transact(['kv'], 'readwrite', async (tx) => {
    const row = await tx.get('kv', 'photoAttempts')
    const list = Array.isArray(row?.value) ? row.value : []
    await tx.put('kv', {
      key: 'photoAttempts',
      value: [entry, ...list].slice(0, ATTEMPTS_KEPT),
    })
  })
}

export async function listPhotoAttempts(storage) {
  const list = await storage.kvGet('photoAttempts')

  return Array.isArray(list) ? list : []
}

function defaultCreateUpload(blob, options) {
  return import('tus-js-client').then((tus) => new tus.Upload(blob, options))
}

export function createPhotos({
  storage,
  prepare = preparePhoto,
  estimate = () => globalThis.navigator?.storage?.estimate?.(),
  createUpload = defaultCreateUpload,
  apiBase = '',
  newUuid,
  now = () => Date.now(),
  setTimeout: setTimer = (...a) => globalThis.setTimeout(...a),
  clearTimeout: clearTimer = (...a) => globalThis.clearTimeout(...a),
}) {
  async function keptBytes() {
    const all = await storage.all('photos')

    return all.reduce((sum, p) => sum + (p.size ?? p.bytes?.byteLength ?? 0), 0)
  }

  async function hasRoom() {
    if (typeof estimate === 'function') {
      let est
      let timer
      try {
        // A WebView whose estimate never answers must not freeze the add.
        est = await Promise.race([
          Promise.resolve(estimate()),
          new Promise((resolve) => {
            timer = setTimer(() => resolve(null), ESTIMATE_WAIT_MS)
          }),
        ])
      } catch {
        est = null
      } finally {
        clearTimer(timer)
      }
      if (est && Number.isFinite(est.quota) && Number.isFinite(est.usage)) {
        if (est.quota - est.usage < MIN_FREE_BYTES) {
          return false
        }
      }
    }

    return (await keptBytes()) <= MAX_KEPT_BYTES
  }

  async function add(file) {
    // Decoding is slow and a transaction cannot wait for it.
    let prepared
    try {
      prepared = await prepare(file)
    } catch (e) {
      throw e instanceof PhotoNotKeptError ? e : new PhotoNotKeptError('decode')
    }

    let room
    try {
      room = await hasRoom()
    } catch {
      throw new PhotoNotKeptError('storage')
    }
    if (!room) {
      throw new PhotoNotKeptError('space')
    }

    const id = newUuid()
    try {
      await storage.put('photos', {
        id,
        bytes: prepared.bytes,
        type: prepared.type,
        size: prepared.size,
        name: file.name,
        createdAt: now(),
      })
    } catch {
      throw new PhotoNotKeptError('storage')
    }

    return { id, size: prepared.size }
  }

  async function get(id) {
    for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
      try {
        const rec = await storage.get('photos', id)
        if (!rec) {
          return null
        }
        // A record with no bytes would otherwise upload as the text "undefined".
        if (!rec.bytes || !(rec.bytes.byteLength > 0 || rec.bytes.size > 0)) {
          return null
        }

        return {
          blob: new Blob([rec.bytes], { type: rec.type }),
          type: rec.type,
          size: rec.size,
        }
      } catch {
        // try again; after the last attempt the photo counts as unreadable
      }
    }

    return null
  }

  async function url(id) {
    const got = await get(id)

    return got ? URL.createObjectURL(got.blob) : null
  }

  const remove = (id) => storage.del('photos', id)

  async function usage() {
    const all = await storage.all('photos')

    return {
      count: all.length,
      bytes: all.reduce((sum, p) => sum + (p.size ?? p.bytes?.byteLength ?? 0), 0),
    }
  }

  async function reap(keepIds) {
    const keep = new Set(keepIds)
    await storage.transact(['photos'], 'readwrite', async (tx) => {
      for (const p of await tx.all('photos')) {
        if (!keep.has(p.id)) {
          await tx.del('photos', p.id)
        }
      }
    })
  }

  // One attempt, one file name: the server files an upload under the name the
  // client gives and appends to it when it sees the name again, so a retry
  // under the old name would glue two uploads together.
  async function upload(blob) {
    let timer = null
    let finished = false
    let handle = null
    let resolveOuter
    let rejectOuter

    const done = new Promise((resolve, reject) => {
      resolveOuter = resolve
      rejectOuter = reject
    })

    function settle(error, key) {
      if (finished) {
        return
      }
      finished = true
      clearTimer(timer)
      error ? rejectOuter(error) : resolveOuter(key)
    }

    function arm() {
      if (finished) {
        return
      }
      clearTimer(timer)
      timer = setTimer(() => {
        // Settle first: an abort() that throws must not leave the upload pending.
        settle(
          new APIError({
            status: null,
            data: undefined,
            path: '/api/tus',
            method: 'POST',
            cause: new DOMException('No progress for 30 seconds', 'TimeoutError'),
          }),
        )
        try {
          Promise.resolve(handle?.abort?.()).catch(() => {})
        } catch {
          // already settled; nothing more to do
        }
      }, STALL_MS)
    }

    try {
      handle = await createUpload(blob, {
        endpoint: `${apiBase}/api/tus`,
        metadata: { filename: `${newUuid()}.jpg`, filetype: 'image/jpeg' },
        storeFingerprintForResuming: false,
        retryDelays: null,
        chunkSize: Infinity,
        onProgress: arm,
        onSuccess: () => {
          const location = handle?.url
          if (!location) {
            settle(new WrongShapeError('The upload finished without an address'))

            return
          }
          // A proxy may add a trailing slash or a query string to the address.
          let key
          try {
            const path = new URL(location, apiBase || 'http://localhost').pathname
            key = path.replace(/\/+$/, '').split('/').pop()
          } catch {
            key = ''
          }
          if (!key || key === 'tus') {
            settle(new WrongShapeError('The upload address has no key'))

            return
          }
          settle(null, key)
        },
        onError: (error) => {
          const status = error?.originalResponse?.getStatus?.()
          // tus-js-client's own message is for developers; keep it out of ours.
          settle(
            new APIError({
              status: Number.isInteger(status) && status > 0 ? status : null,
              data: undefined,
              path: '/api/tus',
              method: 'POST',
              cause: error,
            }),
          )
        },
      })
      arm()
      handle.start()
    } catch (e) {
      settle(e)
    }

    return done
  }

  return { add, get, url, remove, usage, reap, upload }
}
