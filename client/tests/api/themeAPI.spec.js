import { beforeEach, describe, expect, it, vi } from 'vitest'

const ofetchMock = vi.fn()
vi.mock('ofetch', () => ({
  ofetch: (...args) => ofetchMock(...args),
}))

const { default: GroupAPI } = await import('../../app/api/GroupAPI.js')
const { default: NetworkAPI } = await import('../../app/api/NetworkAPI.js')

const options = { base: 'http://localhost:8001', getToken: () => 'tok', getLocale: () => null }

describe('theme endpoints', () => {
  beforeEach(() => {
    ofetchMock.mockReset()
    ofetchMock.mockResolvedValue({ data: { theme: null } })
  })

  it('GroupAPI.updateTheme PATCHes the colours to /groups/{id}/theme', async () => {
    const reply = await new GroupAPI(options).updateTheme(5, { accent: '#c2410c', highlight: null })

    expect(ofetchMock).toHaveBeenCalledWith(
      '/api/v2/groups/5/theme',
      expect.objectContaining({ method: 'PATCH', body: { accent: '#c2410c', highlight: null } }),
    )
    expect(reply).toEqual({ data: { theme: null } })
  })

  it('NetworkAPI.updateTheme PATCHes the look to /networks/{id}/theme', async () => {
    const theme = { preset: 'modern', accent: '#c2410c', highlight: null, logo: true, groups: false }

    await new NetworkAPI(options).updateTheme(2, theme)

    expect(ofetchMock).toHaveBeenCalledWith(
      '/api/v2/networks/2/theme',
      expect.objectContaining({ method: 'PATCH', body: theme }),
    )
  })
})
