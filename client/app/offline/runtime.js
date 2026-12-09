// Holder for the live offline services. The plugin registers them once at
// start-up; everything else asks here, so with the layer off every caller sees
// null and behaves exactly as the website does.
let services = null

export function setOffline(next) {
  services = next || null
}

export function getOffline() {
  return services
}

export function isOfflineEnabled() {
  return services !== null
}

/**
 * Decides whether the layer should start. configValue is
 * runtimeConfig.public.offline: 'on', 'optin' (test web builds: the person
 * must have set localStorage.restarters_offline to '1') or anything else (off).
 */
export function resolveOfflineMode({ configValue, localStorage } = {}) {
  if (configValue === 'on') {
    return true
  }

  if (configValue === 'optin') {
    try {
      return localStorage?.getItem?.('restarters_offline') === '1'
    } catch {
      // Storage can throw when it is blocked: treat that as "not opted in".
      return false
    }
  }

  return false
}
