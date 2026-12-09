import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createConnectivity } from '../../app/offline/connectivity.js'

// A probe the test settles by hand, so "a probe is running" can be observed.
function setup({ visible = true } = {}) {
  const state = { visible, pending: [] }
  const probe = vi.fn(
    () =>
      new Promise((resolve) => {
        state.pending.push(resolve)
      })
  )
  const onChange = vi.fn()
  const c = createConnectivity({ probe, onChange, isVisible: () => state.visible })
  const settle = async (value) => {
    state.pending.shift()(value)
    await vi.advanceTimersByTimeAsync(0)
  }

  return { c, probe, onChange, state, settle }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('createConnectivity', () => {
  it('starts online and does nothing until told', () => {
    const { c, probe } = setup()
    expect(c.online).toBe(true)
    expect(probe).not.toHaveBeenCalled()
  })

  it('probes once at start', () => {
    const { c, probe } = setup()
    c.start()
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it('runs ONE probe for many no-response reports, and only a failed probe flips offline', async () => {
    const { c, probe, onChange, settle } = setup()

    c.reportNoResponse()
    c.reportNoResponse()
    c.reportNoResponse()
    expect(probe).toHaveBeenCalledTimes(1)
    expect(c.online).toBe(true)
    expect(onChange).not.toHaveBeenCalled()

    await settle(false)
    expect(c.online).toBe(false)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('stays online when the probe succeeds after a no-response report', async () => {
    const { c, onChange, settle } = setup()
    c.reportNoResponse()
    await settle(true)
    expect(c.online).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('treats a probe that throws as a failure', async () => {
    const onChange = vi.fn()
    const c = createConnectivity({
      probe: () => Promise.reject(new Error('x')),
      onChange,
    })
    c.reportNoResponse()
    await vi.advanceTimersByTimeAsync(0)
    expect(c.online).toBe(false)
    c.stop()
  })

  it('flips back online at once on a response and calls onChange once', async () => {
    const { c, onChange, settle } = setup()
    c.reportNoResponse()
    await settle(false)
    onChange.mockClear()

    c.reportResponse()
    c.reportResponse()
    expect(c.online).toBe(true)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(true)
  })

  it('does not call onChange for a response while already online', () => {
    const { c, onChange } = setup()
    c.reportResponse()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('does not go offline when an answer arrived while the probe was running', async () => {
    const { c, onChange, settle } = setup()
    c.reportNoResponse()
    c.reportResponse()
    await settle(false)
    expect(c.online).toBe(true)
    expect(onChange).not.toHaveBeenCalled()
    c.stop()
  })

  it('while offline and visible probes at 15 s, 30 s, 60 s, 60 s', async () => {
    const { c, probe, settle } = setup()
    c.reportNoResponse()
    await settle(false)
    expect(probe).toHaveBeenCalledTimes(1)

    for (const [i, wait] of [15000, 30000, 60000, 60000].entries()) {
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(probe).toHaveBeenCalledTimes(i + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(probe).toHaveBeenCalledTimes(i + 2)
      await settle(false)
    }
    c.stop()
  })

  it('starts the schedule again from 15 s after coming back online and going offline again', async () => {
    const { c, probe, settle } = setup()
    c.reportNoResponse()
    await settle(false)
    await vi.advanceTimersByTimeAsync(15000)
    await settle(false)
    c.reportResponse()
    c.reportNoResponse()
    await settle(false)
    const before = probe.mock.calls.length
    await vi.advanceTimersByTimeAsync(15000)
    expect(probe).toHaveBeenCalledTimes(before + 1)
    c.stop()
  })

  it('stops probing once a retry succeeds', async () => {
    const { c, probe, settle } = setup()
    c.reportNoResponse()
    await settle(false)
    await vi.advanceTimersByTimeAsync(15000)
    await settle(true)
    expect(c.online).toBe(true)
    await vi.advanceTimersByTimeAsync(300000)
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('stops probing when hidden and probes at once on hint("visible")', async () => {
    const { c, probe, state, settle } = setup()
    c.reportNoResponse()
    await settle(false)

    state.visible = false
    await vi.advanceTimersByTimeAsync(15000)
    await vi.advanceTimersByTimeAsync(300000)
    // The pending retry found the page hidden and did not probe or reschedule.
    expect(probe).toHaveBeenCalledTimes(1)

    state.visible = true
    c.hint('visible')
    expect(probe).toHaveBeenCalledTimes(2)
    await settle(true)
    expect(c.online).toBe(true)
  })

  it('does not schedule a retry when the failing probe finishes while hidden', async () => {
    const { c, probe, state, settle } = setup()
    c.reportNoResponse()
    state.visible = false
    await settle(false)
    expect(c.online).toBe(false)
    await vi.advanceTimersByTimeAsync(300000)
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it('debounces hints', async () => {
    const { c, probe, settle } = setup()
    c.hint('online')
    c.hint('online')
    c.hint('resume')
    expect(probe).toHaveBeenCalledTimes(1)
    await settle(true)

    await vi.advanceTimersByTimeAsync(499)
    c.hint('online')
    expect(probe).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1)
    c.hint('online')
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('probes once more when a hint arrives inside the debounce window', async () => {
    const { c, probe, settle } = setup()
    c.hint('online')
    await settle(true)
    await vi.advanceTimersByTimeAsync(100)
    c.hint('offline')
    expect(probe).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(400)
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('does not probe again after a quiet window', async () => {
    const { c, probe, settle } = setup()
    c.hint('online')
    await settle(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it('keeps retrying, with no unhandled rejection, when onChange throws', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const probe = vi.fn(() => Promise.resolve(false))
      const onChange = vi.fn(() => {
        throw new Error('listener broke')
      })
      const c = createConnectivity({ probe, onChange })
      c.reportNoResponse()
      await vi.advanceTimersByTimeAsync(0)

      expect(c.online).toBe(false)
      expect(vi.getTimerCount()).toBeGreaterThan(0)
      await vi.advanceTimersByTimeAsync(15000)
      expect(probe).toHaveBeenCalledTimes(2)
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('does not probe again for a hint while a probe is running', () => {
    const { c, probe } = setup()
    c.reportNoResponse()
    c.hint('visible')
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it('stop() clears timers and ignores later events', async () => {
    const { c, probe, onChange, settle } = setup()
    c.reportNoResponse()
    await settle(false)
    expect(vi.getTimerCount()).toBeGreaterThan(0)

    c.stop()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(300000)
    expect(probe).toHaveBeenCalledTimes(1)

    onChange.mockClear()
    c.reportResponse()
    c.hint('online')
    expect(onChange).not.toHaveBeenCalled()
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it('stop() discards the result of a probe still running', async () => {
    const { c, onChange, settle } = setup()
    c.reportNoResponse()
    c.stop()
    await settle(false)
    expect(onChange).not.toHaveBeenCalled()
    expect(c.online).toBe(true)
  })

  it('can be started again after stop()', () => {
    const { c, probe } = setup()
    c.start()
    c.stop()
    c.start()
    // the first probe is still pending, so only one has been run
    expect(probe).toHaveBeenCalledTimes(1)
  })
})

describe('check', () => {
  it('probes now and says whether the app is online', async () => {
    const c = createConnectivity({ probe: async () => true })
    c.reportNoResponse()
    expect(await c.check()).toBe(true)
  })

  it('counts failed probes in a row and clears the count on an answer', async () => {
    const c = createConnectivity({ probe: async () => false })
    await c.check()
    await c.check()
    expect(c.failedProbes).toBe(2)
    c.reportResponse()
    expect(c.failedProbes).toBe(0)
  })
})
