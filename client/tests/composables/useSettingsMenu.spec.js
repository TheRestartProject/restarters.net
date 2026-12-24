import { describe, expect, it, vi } from 'vitest'
import { useSettingsMenu } from '../../app/composables/useSettingsMenu.js'

describe('useSettingsMenu', () => {
  it('gives the focus back to its button when it closes', () => {
    const { menuOpen, menuToggle, closeMenu } = useSettingsMenu()
    menuToggle.value = { focus: vi.fn() }
    menuOpen.value = true

    closeMenu()

    expect(menuOpen.value).toBe(false)
    expect(menuToggle.value.focus).toHaveBeenCalledTimes(1)
  })

  it('leaves the focus alone when it was not open, as on wider screens', () => {
    const { menuToggle, closeMenu } = useSettingsMenu()
    menuToggle.value = { focus: vi.fn() }

    closeMenu()

    expect(menuToggle.value.focus).not.toHaveBeenCalled()
  })
})
