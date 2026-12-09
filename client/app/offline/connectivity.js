// One "online" truth for the app. On a phone navigator.onLine stays true in
// airplane mode, so the truth comes from requests: any HTTP answer means
// online; a request with no answer only triggers a probe, and only a failed
// probe flips to offline (a proxy error without CORS headers looks the same
// as no network). OS signals and app lifecycle events are hints that trigger
// a probe too, never a decision.

const PROBE_DELAYS = [15000, 30000, 60000]
const HINT_DEBOUNCE_MS = 500

/**
 * probe() resolves true when the server answered properly, and false (or
 * rejects) when it did not.
 */
export function createConnectivity({
  probe,
  onChange = () => {},
  setTimeout: setTimer = (...a) => globalThis.setTimeout(...a),
  clearTimeout: clearTimer = (...a) => globalThis.clearTimeout(...a),
  isVisible = () => true,
} = {}) {
  let online = true
  let running = false
  let stopped = false
  let evidence = 0
  let step = 0
  let retryTimer = null
  let hintTimer = null
  let hintPending = false
  let failedProbes = 0
  let current = null

  function cancelRetry() {
    if (retryTimer !== null) {
      clearTimer(retryTimer)
      retryTimer = null
    }
  }

  function setOnline(value) {
    if (online === value) {
      return
    }
    online = value
    try {
      onChange(value)
    } catch {
      // A broken listener must not stop the retry timer or probe loop.
    }
  }

  function scheduleRetry() {
    cancelRetry()
    if (stopped || online || !isVisible()) {
      return
    }
    const delay = PROBE_DELAYS[Math.min(step, PROBE_DELAYS.length - 1)]
    step += 1
    retryTimer = setTimer(() => {
      retryTimer = null
      // Hidden pages do not probe; hint('visible') does it when they return.
      if (isVisible()) {
        runProbe()
      }
    }, delay)
  }

  function runProbe() {
    if (running || stopped) {
      return current ?? Promise.resolve()
    }
    current = probeOnce().finally(() => {
      current = null
    })

    return current
  }

  async function probeOnce() {
    running = true
    cancelRetry()
    const before = evidence

    let ok
    try {
      ok = (await probe()) === true
    } catch {
      ok = false
    }
    running = false

    if (stopped) {
      return
    }

    if (ok) {
      step = 0
      failedProbes = 0
      setOnline(true)

      return
    }
    failedProbes += 1

    // An answer that arrived while the probe was in flight is newer proof
    // that the network works than the probe's failure.
    if (evidence === before) {
      setOnline(false)
    }
    scheduleRetry()
  }

  function startHintWindow() {
    hintTimer = setTimer(() => {
      hintTimer = null
      if (hintPending && !stopped) {
        hintPending = false
        startHintWindow()
        runProbe()
      }
    }, HINT_DEBOUNCE_MS)
  }

  return {
    get online() {
      return online
    },

    // How many probes in a row have failed: a probe that keeps failing while
    // the site is reachable must not hold the sender back for ever.
    get failedProbes() {
      return failedProbes
    },

    // Probes now (joining one already running) and says what it found.
    async check() {
      if (stopped) {
        return online
      }
      await runProbe()

      return online
    },

    reportResponse() {
      if (stopped) {
        return
      }
      evidence += 1
      step = 0
      failedProbes = 0
      cancelRetry()
      setOnline(true)
    },

    reportNoResponse() {
      // While offline the retry timer is already probing.
      if (stopped || !online) {
        return
      }
      runProbe()
    },

    hint() {
      if (stopped) {
        return
      }
      if (hintTimer !== null) {
        // Part of a burst: no probe now, but the latest state still gets one.
        hintPending = true

        return
      }
      // Leading edge: the first hint probes at once, the burst that follows
      // (the OS often fires several events per change) is coalesced into one
      // trailing probe.
      startHintWindow()
      runProbe()
    },

    start() {
      stopped = false
      runProbe()
    },

    stop() {
      stopped = true
      cancelRetry()
      if (hintTimer !== null) {
        clearTimer(hintTimer)
        hintTimer = null
      }
      hintPending = false
    },
  }
}
