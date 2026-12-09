// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { BASE_COMMIT, baseCommitReachable } from '../../scripts/theme-proof/lib.mjs'
import { check } from '../../scripts/theme-proof/check.mjs'

// The partials, compiled through restarters.scss, must produce what BASE
// produces once every token is replaced by its classic value. The whole app
// (every component block too) is `npm run theme:check`.
describe('classic look', () => {
  it.skipIf(!baseCommitReachable())(`global stylesheet is unchanged from ${BASE_COMMIT}`, () => {
    const r = check({ files: ['app/assets/css/restarters.scss'] })
    expect(r.lines).toEqual([])
  }, 120000)
})
