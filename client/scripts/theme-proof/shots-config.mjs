// Settings of the screenshot tools, all read from the environment. The defaults
// match the documented local Docker stack, so nothing needs setting there.
const env = (name, fallback) => (process.env[name] ? process.env[name] : fallback)

// The Laravel API the builds are generated against and the captures sign in to.
// Both must use the same address, or the two kinds of page disagree.
export const API = env('THEME_SHOTS_API', 'http://localhost:8001').replace(/\/+$/, '')

export const PASSWORD = env('THEME_SHOTS_PASSWORD', 'passw0rd')
export const USERS = {
  host: env('THEME_SHOTS_HOST', 'host@test.net'),
  admin: env('THEME_SHOTS_ADMIN', 'jane@bloggs.net'),
  volunteer: env('THEME_SHOTS_VOLUNTEER', 'volunteer@test.net'),
}

// Records the page list points at: they must exist in the seeded data.
export const RECORDS = {
  group: env('THEME_SHOTS_GROUP', '1'),
  eventLive: env('THEME_SHOTS_EVENT_LIVE', '41'), // in progress, with items
  eventPast: env('THEME_SHOTS_EVENT_PAST', '8'), // finished, with statistics
  eventNext: env('THEME_SHOTS_EVENT_NEXT', '42'), // upcoming
  network: env('THEME_SHOTS_NETWORK', '1'),
}

// Environment for `nuxi generate`, so a build talks to the API the captures use.
export const buildEnv = () => ({ ...process.env, NUXT_PUBLIC_API_BASE: API })
