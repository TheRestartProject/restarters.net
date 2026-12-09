import { onBeforeUnmount, toValue, watch } from 'vue'
import { useThemeStore } from '~/stores/theme.js'

let nextOwner = 0

// A group's own colours apply on that group's pages only. Call this from such
// a page with the group (a ref, getter or plain object): while the page is
// mounted and the group is loaded its `theme` is the theme store's group theme,
// and it is cleared when the group changes or the page is left.
export function useGroupTheme(group) {
  const theme = useThemeStore()
  // Two pages can overlap while navigating between them; the one being left
  // must not clear what the one arriving has just set.
  const owner = ++nextOwner

  watch(
    () => toValue(group)?.theme ?? null,
    (groupTheme) => {
      if (groupTheme) {
        theme.setGroup(groupTheme, owner)
      } else {
        theme.clearGroup(owner)
      }
    },
    { immediate: true, deep: true },
  )

  onBeforeUnmount(() => theme.clearGroup(owner))
}
