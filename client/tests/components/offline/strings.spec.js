import { readFileSync, globSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import clientEn from '../../../i18n/locales/client-en.json'
import clientFr from '../../../i18n/locales/client-fr.json'
import clientFrBE from '../../../i18n/locales/client-fr-BE.json'

const APP = join(dirname(fileURLToPath(import.meta.url)), '../../../app')

function flatten(object, prefix = '') {
  return Object.entries(object).flatMap(([key, value]) =>
    value && typeof value === 'object' ? flatten(value, `${prefix}${key}.`) : [[`${prefix}${key}`, value]],
  )
}

const english = Object.fromEntries(flatten(clientEn.client.offline))
const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
const forms = (text) => text.split('|').length

describe('client.offline strings', () => {
  it.each([
    ['fr', clientFr],
    ['fr-BE', clientFrBE],
  ])('%s has every key, translated, with the same placeholders and plural forms', (code, file) => {
    const translated = Object.fromEntries(flatten(file.client.offline))

    expect(Object.keys(translated).sort()).toEqual(Object.keys(english).sort())

    for (const [key, text] of Object.entries(english)) {
      expect(typeof translated[key], `${code} ${key}`).toBe('string')
      expect(translated[key].trim(), `${code} ${key}`).not.toBe('')
      expect(placeholders(translated[key]), `${code} ${key} placeholders`).toEqual(placeholders(text))
      expect(forms(translated[key]), `${code} ${key} plural forms`).toBe(forms(text))

      // Anything with real words has to differ from the English.
      if (/[a-z]{4}/i.test(text) && !['sheet.event_unnamed', 'item.photo'].includes(key)) {
        expect(translated[key], `${code} ${key} is still English`).not.toBe(text)
      }
    }
  })

  it('keeps French for Belgium identical to French unless a difference is deliberate', () => {
    expect(clientFrBE.client.offline).toEqual(clientFr.client.offline)
  })

  it('keeps the bar strings short enough for two lines at 360 px (34 characters a line)', () => {
    const when = 'le mar. 9 déc. à 10:32'
    const bar = flatten(clientFr.client.offline.bar)

    for (const [key, text] of bar) {
      for (const form of text.split('|')) {
        const shown = form.replace('{n}', '12').replace('{when}', when).trim()
        expect(shown.length, `${key}: ${shown}`).toBeLessThanOrEqual(68)
      }
    }
  })

  it('uses every key the components read, and no word the volunteers should not see', () => {
    const files = globSync('components/offline/*.{vue,js}', { cwd: APP })
    const used = new Set()

    for (const rel of files) {
      for (const m of readFileSync(join(APP, rel), 'utf8').matchAll(/\bt\(\s*'client\.offline\.([a-zA-Z0-9_.]+)'/g)) {
        used.add(m[1])
      }
    }

    // Keys for screens built elsewhere are allowed to be unused here.
    const elsewhere = /^(event_notice|mark\.|photo\.(take|choose|count|limit_reached|preparing|waiting|remove)|toast_saved|first_save|save_incomplete|map_needs_connection|needs_connection)/
    const unused = Object.keys(english).filter((key) => !used.has(key) && !elsewhere.test(key))

    expect(unused).toEqual([])

    for (const [key, text] of Object.entries(english)) {
      expect(text, key).not.toMatch(/\b(sync|synchronis|queue|cache|offline mode|log in|login|changes)\b/i)
    }
  })

  // "Supprimer" is the word for a delete that was made and is waiting to be
  // sent, so dropping an item from the phone has to read differently.
  it.each(['client-fr.json', 'client-fr-BE.json'])('%s: removing from the phone is not worded as deleting', (file) => {
    const offline = JSON.parse(readFileSync(join(APP, '..', 'i18n', 'locales', file), 'utf8')).client.offline

    for (const text of [offline.sheet.remove_link, offline.remove.title, offline.remove.confirm]) {
      expect(text).toMatch(/Retirer/)
      expect(text).not.toMatch(/Supprimer/)
    }
    expect(offline.item.removed).toMatch(/supprimé/)
  })
})
