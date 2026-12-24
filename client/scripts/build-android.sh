#!/usr/bin/env bash
# One-shot Android build of the Restarters app: one command, no prompts.
#
#   client/scripts/build-android.sh                    debug APK for https://restarters.net
#   client/scripts/build-android.sh --api URL          ...for another API (http:// allowed, for a local stack)
#   client/scripts/build-android.sh --release          signed release APK + AAB (needs the ANDROID_KEYSTORE_* variables)
#   client/scripts/build-android.sh --docker           build in a container (no JDK or Android SDK needed on this machine)
#
# The app build sets NUXT_PUBLIC_IS_APP=true and NUXT_PUBLIC_OFFLINE=on (working
# without signal) for the generate step, in Docker as well.
#
# Steps: npm ci -> nuxt generate (static SPA) -> cap sync -> gradle.
# Output: client/dist-android/. Needs Node 22, JDK 21 and an Android SDK; when
# the JDK or SDK is missing it runs itself in Docker instead.
#
# Release signing (never committed):
#   ANDROID_KEYSTORE_FILE, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS, ANDROID_KEY_PASSWORD
# Maps: NUXT_PUBLIC_CARTO_API_KEY (without it the map tiles are watermarked).
# Version: ANDROID_VERSION_CODE (default: number of commits), ANDROID_VERSION_NAME (default: 1.0.<code>).
set -euo pipefail

API=https://restarters.net
RELEASE=false
DOCKER=false
DOCKER_IMAGE=${ANDROID_BUILD_IMAGE:-cimg/android:2025.10.1-node}

while [ $# -gt 0 ]; do
  case "$1" in
    --api) API=${2:?--api needs a URL}; shift 2 ;;
    --release) RELEASE=true; shift ;;
    --docker) DOCKER=true; shift ;;
    -h|--help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

case "$API" in
  https://*) CLEARTEXT=false ;;
  http://*) CLEARTEXT=true ;;
  *) echo "--api must be an http(s) URL, got: $API" >&2; exit 2 ;;
esac
API=${API%/}

if $RELEASE && $CLEARTEXT; then
  echo "A release build must use an https API." >&2
  exit 2
fi

CLIENT=$(cd "$(dirname "$0")/.." && pwd)
REPO=$(cd "$CLIENT/.." && pwd)
cd "$CLIENT"

if [ -z "${ANDROID_VERSION_CODE:-}" ]; then
  ANDROID_VERSION_CODE=$(git -C "$REPO" rev-list --count HEAD 2>/dev/null || echo 1)
fi
ANDROID_VERSION_NAME=${ANDROID_VERSION_NAME:-1.0.$ANDROID_VERSION_CODE}
export ANDROID_VERSION_CODE ANDROID_VERSION_NAME

# Find the SDK where Android Studio or the command-line tools usually put it.
if [ -z "${ANDROID_HOME:-}" ]; then
  for dir in "${ANDROID_SDK_ROOT:-}" "$HOME/Android/Sdk" "$HOME/android-sdk" "$HOME/Library/Android/sdk" /opt/android/sdk; do
    if [ -n "$dir" ] && [ -d "$dir/platforms" ]; then
      ANDROID_HOME=$dir
      break
    fi
  done
fi

java_major() {
  java -version 2>&1 | sed -n '1s/.*version "\([0-9]*\).*/\1/p'
}

if ! $DOCKER && [ -z "${IN_ANDROID_BUILD_CONTAINER:-}" ]; then
  if [ -z "${ANDROID_HOME:-}" ]; then
    echo "No Android SDK found: building in Docker."
    DOCKER=true
  elif ! command -v java >/dev/null || [ "$(java_major)" -lt 21 ]; then
    echo "JDK 21 or newer not found: building in Docker."
    DOCKER=true
  fi
fi

if $DOCKER; then
  args=(--api "$API")
  if $RELEASE; then
    args+=(--release)
  fi
  keystore=()
  if [ -n "${ANDROID_KEYSTORE_FILE:-}" ]; then
    keystore=(-v "$(realpath "$ANDROID_KEYSTORE_FILE"):/keystore.jks:ro" -e ANDROID_KEYSTORE_FILE=/keystore.jks)
  fi
  # Gradle and npm caches are kept in ~/.cache/restarters-android so the second
  # build is fast. The image's SDK belongs to its own user, so the build runs
  # as root in the container and hands every file back to you when it ends.
  # It reinstalls node_modules for Linux: on another OS, run `npm ci` afterwards.
  CACHE=${XDG_CACHE_HOME:-$HOME/.cache}/restarters-android
  mkdir -p "$CACHE"
  exec docker run --rm \
    -u 0:0 -e HOME=/tmp/home \
    -e IN_ANDROID_BUILD_CONTAINER=1 -e HOST_OWNER="$(id -u):$(id -g)" \
    -e ANDROID_VERSION_CODE -e ANDROID_VERSION_NAME \
    -e ANDROID_KEYSTORE_PASSWORD -e ANDROID_KEY_ALIAS -e ANDROID_KEY_PASSWORD \
    -e NUXT_PUBLIC_CARTO_API_KEY -e NUXT_PUBLIC_SENTRY_ENVIRONMENT \
    ${keystore[@]+"${keystore[@]}"} \
    -v "$CACHE:/tmp/home" \
    -v "$REPO:/repo" \
    -w /repo/client \
    "$DOCKER_IMAGE" \
    bash scripts/build-android.sh "${args[@]}"
fi

if [ -n "${IN_ANDROID_BUILD_CONTAINER:-}" ] && [ -n "${HOST_OWNER:-}" ]; then
  trap 'cd "$CLIENT" && chown -R "$HOST_OWNER" node_modules .nuxt .output android dist-android "$HOME" 2>/dev/null || true' EXIT
fi

export ANDROID_HOME
echo "== Restarters Android $ANDROID_VERSION_NAME ($ANDROID_VERSION_CODE), API $API, SDK $ANDROID_HOME"

echo "== 1/4 npm ci"
# Packages' install scripts are not run: the signing passwords are in this
# environment, and the build needs nothing from them.
npm ci --no-audit --no-fund --ignore-scripts

echo "== 2/4 nuxt generate"
rm -rf .output
NUXT_PUBLIC_IS_APP=true \
NUXT_PUBLIC_OFFLINE=on \
NUXT_PUBLIC_API_BASE="$API" \
NUXT_PUBLIC_SENTRY_ENVIRONMENT="${NUXT_PUBLIC_SENTRY_ENVIRONMENT:-}" \
  node_modules/.bin/nuxi generate

echo "== 3/4 cap sync"
export CAP_CLEARTEXT=$CLEARTEXT
node_modules/.bin/cap sync android

echo "== 4/4 gradle"
OUT="$CLIENT/dist-android"
rm -rf "$OUT"
mkdir -p "$OUT"
cd android
if $RELEASE; then
  for var in ANDROID_KEYSTORE_FILE ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_ALIAS ANDROID_KEY_PASSWORD; do
    if [ -z "${!var:-}" ]; then
      echo "A release build needs $var." >&2
      exit 2
    fi
  done
  ANDROID_KEYSTORE_FILE=$(realpath "$ANDROID_KEYSTORE_FILE")
  export ANDROID_KEYSTORE_FILE
  ./gradlew --no-daemon --console=plain assembleRelease bundleRelease
  cp app/build/outputs/apk/release/app-release.apk "$OUT/restarters-$ANDROID_VERSION_NAME.apk"
  cp app/build/outputs/bundle/release/app-release.aab "$OUT/restarters-$ANDROID_VERSION_NAME.aab"
else
  ./gradlew --no-daemon --console=plain assembleDebug
  cp app/build/outputs/apk/debug/app-debug.apk "$OUT/restarters-debug.apk"
fi

echo
echo "Built:"
ls -lh "$OUT"
