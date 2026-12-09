import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createPhotos,
  preparePhoto,
  PhotoTooBigError,
  PhotoNotKeptError,
  recordPhotoAttempt,
  listPhotoAttempts,
} from '../../app/offline/photos.js'
import { createMemoryStorage } from '../../app/offline/storage.js'
import { isNoResponse, classify, WrongShapeError } from '../../app/offline/errors.js'

const MB = 1024 * 1024

function bytesOf(n, fill = 1) {
  return new Uint8Array(n).fill(fill).buffer
}

function makePhotos(over = {}) {
  let n = 0
  const storage = over.storage || createMemoryStorage()
  const photos = createPhotos({
    storage,
    prepare: async (file) => ({
      bytes: bytesOf(file.size || 10),
      type: 'image/jpeg',
      width: 10,
      height: 10,
      size: file.size || 10,
    }),
    estimate: async () => ({ quota: 10_000 * MB, usage: 0 }),
    createUpload: () => {
      throw new Error('no upload expected')
    },
    apiBase: 'https://api.test',
    newUuid: () => `id-${++n}`,
    now: () => 1000,
    setTimeout,
    clearTimeout,
    ...over,
  })

  return { photos, storage }
}

describe('photos store', () => {
  it('stores a prepared photo and reads it back', async () => {
    const { photos, storage } = makePhotos()
    const r = await photos.add({ name: 'a.jpg', size: 20 })
    expect(r).toEqual({ id: 'id-1', size: 20 })
    const rec = (await storage.all('photos'))[0]
    expect(rec).toMatchObject({ id: 'id-1', type: 'image/jpeg', size: 20, name: 'a.jpg', createdAt: 1000 })
    expect(rec.bytes.byteLength).toBe(20)
    const got = await photos.get('id-1')
    expect(got.type).toBe('image/jpeg')
    expect(got.size).toBe(20)
    expect(got.blob.size).toBe(20)
    expect(await photos.get('nope')).toBeNull()
  })

  it('wraps a prepare failure and stores nothing', async () => {
    const { photos, storage } = makePhotos({
      prepare: async () => {
        throw new Error('boom')
      },
    })
    await expect(photos.add({ name: 'a', size: 1 })).rejects.toMatchObject({
      name: 'PhotoNotKeptError',
      reason: 'decode',
    })
    expect(await storage.all('photos')).toEqual([])
  })

  it('lets a too-big error through as a not-kept error', async () => {
    const { photos } = makePhotos({
      prepare: async () => {
        throw new PhotoTooBigError()
      },
    })
    const e = await photos.add({ name: 'a', size: 1 }).catch((x) => x)
    expect(e).toBeInstanceOf(PhotoTooBigError)
    expect(e).toBeInstanceOf(PhotoNotKeptError)
  })

  it('prepares before opening any transaction', async () => {
    const storage = createMemoryStorage()
    const transact = vi.spyOn(storage, 'transact')
    let calledAtPrepare = -1
    const { photos } = makePhotos({
      storage,
      prepare: async () => {
        calledAtPrepare = transact.mock.calls.length
        return { bytes: bytesOf(5), type: 'image/jpeg', width: 1, height: 1, size: 5 }
      },
    })
    await photos.add({ name: 'a', size: 5 })
    expect(calledAtPrepare).toBe(0)
  })

  it('refuses when less than 50 MB of quota is left', async () => {
    const { photos, storage } = makePhotos({
      estimate: async () => ({ quota: 100 * MB, usage: 51 * MB }),
    })
    await expect(photos.add({ name: 'a', size: 5 })).rejects.toMatchObject({ reason: 'space' })
    expect(await storage.all('photos')).toEqual([])
  })

  it('skips the quota check when estimate is missing or throws', async () => {
    for (const estimate of [undefined, async () => { throw new Error('x') }]) {
      const { photos } = makePhotos({ estimate })
      await expect(photos.add({ name: 'a', size: 5 })).resolves.toMatchObject({ size: 5 })
    }
  })

  it('refuses when kept photos already total over 300 MB', async () => {
    const storage = createMemoryStorage()
    await storage.put('photos', { id: 'big', bytes: new ArrayBuffer(301 * MB), type: 'image/jpeg', size: 301 * MB, name: 'b', createdAt: 1 })
    const { photos } = makePhotos({ storage })
    await expect(photos.add({ name: 'a', size: 5 })).rejects.toMatchObject({ reason: 'space' })
  })

  it('reports a storage failure as not kept', async () => {
    const storage = createMemoryStorage()
    storage.put = async () => {
      throw new Error('QuotaExceededError')
    }
    const { photos } = makePhotos({ storage })
    await expect(photos.add({ name: 'a', size: 5 })).rejects.toMatchObject({ reason: 'storage' })
  })

  it('retries a failing read twice, then reports null', async () => {
    const { photos, storage } = makePhotos()
    await photos.add({ name: 'a', size: 5 })
    const get = vi.spyOn(storage, 'get').mockRejectedValue(new Error('io'))
    expect(await photos.get('id-1')).toBeNull()
    expect(get).toHaveBeenCalledTimes(3)
    get.mockReset()
    get.mockRejectedValueOnce(new Error('io')).mockImplementation(async () => ({
      id: 'id-1', bytes: bytesOf(5), type: 'image/jpeg', size: 5,
    }))
    expect((await photos.get('id-1')).size).toBe(5)
  })

  it('keeps a photo when the storage estimate never answers', async () => {
    vi.useFakeTimers()
    try {
      const { photos } = makePhotos({ estimate: () => new Promise(() => {}) })
      const p = photos.add({ name: 'a', size: 5 })
      await vi.advanceTimersByTimeAsync(3500)
      await expect(p).resolves.toMatchObject({ size: 5 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports a stored record without bytes as unreadable', async () => {
    const { photos, storage } = makePhotos()
    await storage.put('photos', { id: 'a', type: 'image/jpeg', size: 5 })
    expect(await photos.get('a')).toBeNull()
    await storage.put('photos', { id: 'b', bytes: new ArrayBuffer(0), type: 'image/jpeg', size: 5 })
    expect(await photos.get('b')).toBeNull()
  })

  it('hands out an object url', async () => {
    const create = vi.fn(() => 'blob:x')
    vi.stubGlobal('URL', Object.assign(function () {}, { createObjectURL: create }))
    const { photos } = makePhotos()
    await photos.add({ name: 'a', size: 5 })
    expect(await photos.url('id-1')).toBe('blob:x')
    expect(await photos.url('missing')).toBeNull()
    vi.unstubAllGlobals()
  })

  it('removes, counts and reaps', async () => {
    const { photos } = makePhotos()
    await photos.add({ name: 'a', size: 5 })
    await photos.add({ name: 'b', size: 7 })
    await photos.add({ name: 'c', size: 9 })
    expect(await photos.usage()).toEqual({ count: 3, bytes: 21 })
    await photos.remove('id-1')
    expect(await photos.usage()).toEqual({ count: 2, bytes: 16 })
    await photos.reap(['id-3'])
    expect(await photos.usage()).toEqual({ count: 1, bytes: 9 })
    expect(await photos.get('id-3')).not.toBeNull()
  })
})

describe('photo attempts', () => {
  it('keeps the newest 20, newest first', async () => {
    const storage = createMemoryStorage()
    expect(await listPhotoAttempts(storage)).toEqual([])
    for (let i = 0; i < 25; i++) {
      await recordPhotoAttempt(storage, { eventId: 1, name: `p${i}`, at: i, reason: 'space' })
    }
    const list = await listPhotoAttempts(storage)
    expect(list).toHaveLength(20)
    expect(list[0].name).toBe('p24')
    expect(list[19].name).toBe('p5')
  })
})

// ---- upload -------------------------------------------------------------

function fakeUploads() {
  const made = []
  const createUpload = (blob, options) => {
    const u = {
      blob,
      options,
      url: null,
      started: false,
      aborted: false,
      start() {
        this.started = true
      },
      abort() {
        this.aborted = true
        return Promise.resolve()
      },
    }
    made.push(u)
    return u
  }

  return { made, createUpload }
}

const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
  }
}

const response = (status) => ({ getStatus: () => status })

describe('upload', () => {
  afterEach(() => vi.useRealTimers())

  it('uploads with tus options and resolves the key', async () => {
    const { made, createUpload } = fakeUploads()
    const { photos } = makePhotos({ createUpload })
    const blob = new Blob(['x'])
    const p = photos.upload(blob)
    await flush()
    const u = made[0]
    expect(u.started).toBe(true)
    expect(u.blob).toBe(blob)
    expect(u.options).toMatchObject({
      endpoint: 'https://api.test/api/tus',
      storeFingerprintForResuming: false,
      retryDelays: null,
      chunkSize: Infinity,
    })
    expect(u.options.metadata.filetype).toBe('image/jpeg')
    expect(u.options.metadata.filename).toMatch(/^id-\d+\.jpg$/)
    u.url = 'https://api.test/api/tus/abc123'
    u.options.onSuccess()
    await expect(p).resolves.toBe('abc123')
  })

  it('uses a fresh file name for every attempt of the same blob', async () => {
    const { made, createUpload } = fakeUploads()
    const { photos } = makePhotos({ createUpload })
    const blob = new Blob(['x'])
    const a = photos.upload(blob)
    await flush()
    made[0].url = 'u/1'
    made[0].options.onSuccess()
    await a
    const b = photos.upload(blob)
    await flush()
    made[1].url = 'u/2'
    made[1].options.onSuccess()
    await b
    expect(made[0].options.metadata.filename).not.toBe(made[1].options.metadata.filename)
  })

  it('rejects with the status when the server answered with an error', async () => {
    const { made, createUpload } = fakeUploads()
    const { photos } = makePhotos({ createUpload })
    const p = photos.upload(new Blob(['x']))
    await flush()
    made[0].options.onError(Object.assign(new Error('tus: unexpected response'), { originalResponse: response(413) }))
    const e = await p.catch((x) => x)
    expect(e.name).toBe('APIError')
    expect(e.status).toBe(413)
    expect(isNoResponse(e)).toBe(false)
    expect(classify('photo.add', e).action).toBe('refused')
    expect(e.message).not.toMatch(/unexpected response/)
  })

  it('treats an error with no response as no response', async () => {
    const { made, createUpload } = fakeUploads()
    const { photos } = makePhotos({ createUpload })
    const p = photos.upload(new Blob(['x']))
    await flush()
    made[0].options.onError(Object.assign(new Error('network'), { originalResponse: null }))
    const e = await p.catch((x) => x)
    expect(isNoResponse(e)).toBe(true)
    expect(classify('photo.add', e).action).toBe('retry-later-stop')
  })

  it('aborts and reports no response after 30 s without progress', async () => {
    vi.useFakeTimers()
    const { made, createUpload } = fakeUploads()
    const { photos } = makePhotos({
      createUpload,
      setTimeout: (...a) => setTimeout(...a),
      clearTimeout: (...a) => clearTimeout(...a),
    })
    const p = photos.upload(new Blob(['x']))
    await flush()
    const caught = p.catch((x) => x)
    vi.advanceTimersByTime(29_999)
    expect(made[0].aborted).toBe(false)
    vi.advanceTimersByTime(2)
    const e = await caught
    expect(made[0].aborted).toBe(true)
    expect(isNoResponse(e)).toBe(true)
  })

  it('restarts the stall timer on progress', async () => {
    vi.useFakeTimers()
    const { made, createUpload } = fakeUploads()
    const { photos } = makePhotos({
      createUpload,
      setTimeout: (...a) => setTimeout(...a),
      clearTimeout: (...a) => clearTimeout(...a),
    })
    const p = photos.upload(new Blob(['x']))
    await flush()
    vi.advanceTimersByTime(25_000)
    made[0].options.onProgress(10, 100)
    vi.advanceTimersByTime(25_000)
    expect(made[0].aborted).toBe(false)
    made[0].url = 'u/key'
    made[0].options.onSuccess()
    await expect(p).resolves.toBe('key')
    vi.advanceTimersByTime(60_000)
    expect(made[0].aborted).toBe(false)
  })

  it('rejects when start throws', async () => {
    const { photos } = makePhotos({
      createUpload: () => ({
        start() {
          throw new TypeError('nope')
        },
        abort() {},
      }),
    })
    await expect(photos.upload(new Blob(['x']))).rejects.toBeInstanceOf(TypeError)
  })

  it('settles even when abort throws synchronously on a stall', async () => {
    vi.useFakeTimers()
    const { made, createUpload } = fakeUploads()
    const { photos } = makePhotos({ createUpload })
    const p = photos.upload(new Blob(['x']))
    const settled = p.catch((x) => x)
    await vi.advanceTimersByTimeAsync(0)
    made[0].abort = () => {
      throw new Error('x')
    }
    made[0].options.onProgress()
    await vi.advanceTimersByTimeAsync(31_000)
    expect(isNoResponse(await settled)).toBe(true)
  })

  it.each([
    ['https://api.test/api/tus/abc/', 'abc'],
    ['https://api.test/api/tus/abc?x=1', 'abc'],
    ['/api/tus/abc', 'abc'],
  ])('reads the key from %s', async (url, key) => {
    const { made, createUpload } = fakeUploads()
    const { photos } = makePhotos({ createUpload })
    const p = photos.upload(new Blob(['x']))
    await flush()
    made[0].url = url
    made[0].options.onSuccess()
    await expect(p).resolves.toBe(key)
  })

  it('treats a Location with no key as a wrong shape', async () => {
    const { made, createUpload } = fakeUploads()
    const { photos } = makePhotos({ createUpload })
    const p = photos.upload(new Blob(['x']))
    await flush()
    made[0].url = 'https://api.test/'
    made[0].options.onSuccess()
    const e = await p.catch((x) => x)
    expect(e).toBeInstanceOf(WrongShapeError)
  })

  it('treats a success with no url as no response', async () => {
    const { made, createUpload } = fakeUploads()
    const { photos } = makePhotos({ createUpload })
    const p = photos.upload(new Blob(['x']))
    await flush()
    made[0].options.onSuccess()
    const e = await p.catch((x) => x)
    expect(classify('photo.add', e).action).toBe('retry-later-stop')
  })
})

// ---- preparePhoto -------------------------------------------------------

function fakeEnv({ width = 4000, height = 3000, sizes = [], decodeFails = false, offscreen = true } = {}) {
  const calls = { bitmapArgs: null, closed: 0, toBlob: [], canvasSizes: [] }
  const queue = [...sizes]
  const next = (type) => {
    const size = queue.length ? queue.shift() : 100
    calls.toBlob.push({ type })
    return new Blob([new Uint8Array(size)], { type })
  }
  const ctx = { drawImage: vi.fn(), fillRect: vi.fn(), fillStyle: '' }
  const env = {
    createImageBitmap: vi.fn(async (file, options) => {
      calls.bitmapArgs = { file, options }
      if (decodeFails) {
        throw new Error('cannot decode')
      }
      return { width, height, close: () => calls.closed++ }
    }),
  }
  if (offscreen) {
    env.OffscreenCanvas = class {
      constructor(w, h) {
        this.width = w
        this.height = h
        calls.canvasSizes.push([w, h])
      }
      getContext() {
        return ctx
      }
      async convertToBlob({ type, quality }) {
        const b = next(type)
        calls.toBlob[calls.toBlob.length - 1].quality = quality
        calls.toBlob[calls.toBlob.length - 1].size = [this.width, this.height]
        return b
      }
    }
  } else {
    env.document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx,
        toBlob(cb, type, quality) {
          const b = next(type)
          calls.toBlob[calls.toBlob.length - 1].quality = quality
          calls.toBlob[calls.toBlob.length - 1].size = [this.width, this.height]
          cb(b)
        },
      }),
    }
  }

  return { env, calls, ctx }
}

const file = (size, name = 'p.jpg') => ({ name, size, type: 'image/jpeg' })

describe('preparePhoto', () => {
  it('refuses files over 40 MB before decoding', async () => {
    const { env } = fakeEnv()
    await expect(preparePhoto(file(40 * MB + 1), env)).rejects.toBeInstanceOf(PhotoTooBigError)
    expect(env.createImageBitmap).not.toHaveBeenCalled()
  })

  it('asks the decoder to scale a large file while decoding', async () => {
    const { env, calls } = fakeEnv()
    await preparePhoto(file(5 * MB), env)
    expect(calls.bitmapArgs.options).toEqual({
      resizeWidth: 2048,
      resizeQuality: 'high',
      imageOrientation: 'from-image',
    })
  })

  it('decodes a small file at its own size', async () => {
    const { env, calls } = fakeEnv({ width: 800, height: 600 })
    await preparePhoto(file(1 * MB), env)
    expect(calls.bitmapArgs.options).toEqual({ imageOrientation: 'from-image' })
  })

  it('draws at most 2048 on the long edge and never upscales', async () => {
    const big = fakeEnv({ width: 4000, height: 3000 })
    const r = await preparePhoto(file(5 * MB), big.env)
    expect(big.calls.canvasSizes[0]).toEqual([2048, 1536])
    expect(r).toMatchObject({ type: 'image/jpeg', width: 2048, height: 1536 })

    const small = fakeEnv({ width: 800, height: 600 })
    const s = await preparePhoto(file(1 * MB), small.env)
    expect(small.calls.canvasSizes[0]).toEqual([800, 600])
    expect(s).toMatchObject({ width: 800, height: 600 })

    const tall = fakeEnv({ width: 3000, height: 4000 })
    await preparePhoto(file(5 * MB), tall.env)
    expect(tall.calls.canvasSizes[0]).toEqual([1536, 2048])
  })

  it('returns the bytes and size of the first blob that fits', async () => {
    const { env, calls } = fakeEnv({ sizes: [123] })
    const r = await preparePhoto(file(5 * MB), env)
    expect(calls.toBlob).toHaveLength(1)
    expect(calls.toBlob[0]).toMatchObject({ type: 'image/jpeg', quality: 0.8 })
    expect(r.size).toBe(123)
    expect(r.bytes.byteLength).toBe(123)
    expect(r.bytes).toBeInstanceOf(ArrayBuffer)
  })

  it('walks quality then size until the result is at most 1.9 MiB', async () => {
    const over = Math.floor(1.9 * MB) + 1
    const { env, calls } = fakeEnv({ sizes: [over, over, over, over, over, 500] })
    const r = await preparePhoto(file(5 * MB), env)
    expect(calls.toBlob.map((c) => [c.quality, Math.max(...c.size)])).toEqual([
      [0.8, 2048],
      [0.7, 2048],
      [0.6, 2048],
      [0.5, 2048],
      [0.5, 1600],
      [0.5, 1280],
    ])
    expect(r.size).toBe(500)
  })

  it('accepts exactly 1.9 MiB', async () => {
    const { env, calls } = fakeEnv({ sizes: [Math.floor(1.9 * MB)] })
    await preparePhoto(file(5 * MB), env)
    expect(calls.toBlob).toHaveLength(1)
  })

  it('gives up with a not-kept error when nothing fits', async () => {
    const over = 3 * MB
    const { env, calls } = fakeEnv({ sizes: Array(10).fill(over) })
    await expect(preparePhoto(file(5 * MB), env)).rejects.toMatchObject({ name: 'PhotoNotKeptError', reason: 'decode' })
    expect(calls.closed).toBe(1)
  })

  it('closes the bitmap on success', async () => {
    const { env, calls } = fakeEnv()
    await preparePhoto(file(5 * MB), env)
    expect(calls.closed).toBe(1)
  })

  it('closes the bitmap when encoding fails', async () => {
    const { env, calls } = fakeEnv()
    env.OffscreenCanvas = class {
      getContext() {
        return { drawImage() {}, fillRect() {} }
      }
      async convertToBlob() {
        throw new Error('encode')
      }
    }
    await expect(preparePhoto(file(5 * MB), env)).rejects.toMatchObject({ reason: 'decode' })
    expect(calls.closed).toBe(1)
  })

  it('turns a decode failure into PhotoNotKeptError(decode)', async () => {
    const { env } = fakeEnv({ decodeFails: true })
    const e = await preparePhoto(file(5 * MB), env).catch((x) => x)
    expect(e).toBeInstanceOf(PhotoNotKeptError)
    expect(e.reason).toBe('decode')
  })

  it('falls back to a document canvas with toBlob', async () => {
    const { env, calls } = fakeEnv({ offscreen: false, sizes: [321] })
    const r = await preparePhoto(file(5 * MB), env)
    expect(r.size).toBe(321)
    expect(calls.toBlob[0].quality).toBe(0.8)
    expect(calls.closed).toBe(1)
  })

  it('fails cleanly when there is no way to decode or draw', async () => {
    await expect(preparePhoto(file(5), {})).rejects.toMatchObject({ reason: 'decode' })
  })
})
