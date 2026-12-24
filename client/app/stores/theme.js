import { defineStore } from 'pinia'
import { effectiveTheme } from '~/utils/effectiveTheme.js'
import { themeProperties } from '~/utils/themeColours.js'

// The look and colours the page is in. Three inputs: the person's explicit
// choice on this device, the site's theme (from the session) and the open
// group's theme (set by useGroupTheme); utils/effectiveTheme.js decides.
//
// localStorage is used directly rather than the persisted-state plugin: on the
// web that plugin writes cookies, and the first-paint script in the page head
// (utils/themeBootScript.js) can only read localStorage.

export const CHOICE_KEY = 'restarters_theme'
export const SITE_THEME_KEY = 'restarters_site_theme'

function storage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function readChoice() {
  const value = storage()?.getItem(CHOICE_KEY)
  return value === 'classic' || value === 'modern' ? value : null
}

// The last site theme this device saw, so the store agrees with what the
// first-paint script applied before the session has loaded.
function readSavedSite() {
  try {
    const saved = JSON.parse(storage()?.getItem(SITE_THEME_KEY))
    return saved && typeof saved === 'object' && saved.theme && typeof saved.theme === 'object' ? saved : null
  } catch {
    return null
  }
}

export const useThemeStore = defineStore('theme', {
  state: () => {
    const saved = readSavedSite()

    return {
      // null until the person picks one; then 'classic' | 'modern'.
      choice: readChoice(),
      siteTheme: saved?.theme ?? null,
      siteLogo: typeof saved?.logo === 'string' ? saved.logo : null,
      // The open group's { accent, highlight }; never persisted.
      groupTheme: null,
      // Who set it, so a page that is being left cannot clear the theme of the
      // page that has just opened.
      groupOwner: null,
    }
  },

  getters: {
    effective: (state) => effectiveTheme({
      choice: state.choice,
      site: { theme: state.siteTheme, logo: state.siteLogo },
      group: state.groupTheme,
    }),

    look() {
      return this.effective.look
    },

    colours() {
      return this.effective.colours
    },

    logo() {
      return this.effective.logo
    },

    // The custom properties for the colours that apply, in the current look.
    customProperties() {
      return themeProperties(this.colours, this.look)
    },

    hasCustomColours() {
      return Object.keys(this.customProperties).length > 0
    },
  },

  actions: {
    // value: 'classic' | 'modern', or null to follow the site again (which
    // removes the key: it exists only after an explicit choice).
    setChoice(value) {
      const store = storage()

      if (value === 'classic' || value === 'modern') {
        this.choice = value
        store?.setItem(CHOICE_KEY, value)
      } else {
        this.choice = null
        store?.removeItem(CHOICE_KEY)
      }
    },

    // site: the session's site block, or null. The site's colours are saved
    // already worked out, in the look the site starts in, for the first-paint
    // script (which does no colour maths); a group's never are.
    setSite(site) {
      const theme = site?.theme && typeof site.theme === 'object' ? site.theme : null

      this.siteTheme = theme
      this.siteLogo = typeof site?.logo === 'string' && site.logo !== '' ? site.logo : null

      const store = storage()

      if (!theme) {
        store?.removeItem(SITE_THEME_KEY)
        return
      }

      const own = effectiveTheme({ site: { theme } })

      store?.setItem(SITE_THEME_KEY, JSON.stringify({
        theme,
        logo: this.siteLogo,
        properties: themeProperties(own.colours, own.look),
      }))
    },

    setGroup(theme, owner = null) {
      this.groupTheme = theme && typeof theme === 'object' ? { ...theme } : null
      this.groupOwner = this.groupTheme ? owner : null
    },

    // Clears the group theme, unless another page has set one since.
    clearGroup(owner = null) {
      if (owner === null || this.groupOwner === owner) {
        this.groupTheme = null
        this.groupOwner = null
      }
    },
  },
})
