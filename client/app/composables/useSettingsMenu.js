import { ref } from 'vue'

// The settings menu, which phones fold behind one button (the profile and the
// notifications pages). Closing it hides whatever had the focus, so the focus
// goes back to the button. On wider screens it is never open in this sense.
export function useSettingsMenu() {
  const menuOpen = ref(false)
  const menuToggle = ref(null)

  function closeMenu() {
    if (!menuOpen.value) {
      return
    }

    menuOpen.value = false
    menuToggle.value?.focus()
  }

  return { menuOpen, menuToggle, closeMenu }
}
