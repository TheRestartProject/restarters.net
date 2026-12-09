import type { CapacitorConfig } from '@capacitor/cli'

// The Android app is the same Nuxt SPA, generated to static files
// (.output/public) and served to the WebView from https://localhost. It talks
// to the Laravel API with a bearer token, exactly as the website does.
// Build it with scripts/build-android.sh.
const cleartext = process.env.CAP_CLEARTEXT === 'true'

const config: CapacitorConfig = {
  appId: 'net.restarters.app',
  appName: 'Restarters',
  webDir: '.output/public',

  // CAP_CLEARTEXT is set only by `build-android.sh --api http://...`, for a
  // build that talks to a local stack. The app is then served over http too,
  // or the WebView would refuse the API's images as mixed content. Any other
  // build is https only.
  server: {
    androidScheme: cleartext ? 'http' : 'https',
    cleartext,
  },
}

export default config
