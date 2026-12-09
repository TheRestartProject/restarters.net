import { describe, expect, it } from 'vitest'
import { payloadToRow, shortProblem } from '../../app/offline/deviceRows.js'
import { CATEGORIES, serverRow } from './outboxHarness.js'

describe('shortProblem (Str::limit at 60, as the server makes it)', () => {
  it('keeps short and null problems', () => {
    expect(shortProblem('Does not switch on')).toBe('Does not switch on')
    expect(shortProblem(null)).toBe('')
    expect(shortProblem('x'.repeat(60))).toBe('x'.repeat(60))
  })

  it('cuts at 60 and adds three dots, trimming trailing spaces', () => {
    expect(shortProblem('x'.repeat(61))).toBe('x'.repeat(60) + '...')
    expect(shortProblem('word '.repeat(12) + 'tail')).toBe('word '.repeat(11) + 'word...')
  })

  it('counts wide characters as two columns', () => {
    expect(shortProblem('修'.repeat(31))).toBe('修'.repeat(30) + '...')
    expect(shortProblem('修'.repeat(30))).toBe('修'.repeat(30))
  })
})

describe('payloadToRow', () => {
  const payload = {
    category: 22,
    age: 3,
    estimate: 1.5,
    item_type: 'Chair',
    problem: 'Leg came off',
    repair_status: 'Repairable',
    next_steps: 'Do it yourself',
    spare_parts: 'Manufacturer',
  }

  it('makes a row with every field the list and the form read', () => {
    const row = payloadToRow(payload, { id: -3, clientUuid: 'u', eventId: 5, categories: CATEGORIES })
    expect(row).toMatchObject({
      id: -3,
      client_uuid: 'u',
      eventid: 5,
      category: { id: 22, name: 'Chair', powered: false },
      item_type: 'Chair',
      brand: null,
      model: null,
      age: 3,
      estimate: 1.5,
      problem: 'Leg came off',
      short_problem: 'Leg came off',
      notes: null,
      reference: null,
      repair_status: 'Repairable',
      next_steps: 'Do it yourself',
      spare_parts: 'Manufacturer',
      barrier: null,
      images: [],
    })
  })

  it('shows a category with no name when the category list is not on the phone', () => {
    const row = payloadToRow(payload, { id: -1, eventId: 5, categories: [] })
    expect(row.category).toEqual({ id: 22, name: '', powered: null })
  })

  it('on an existing row clears what the payload omits, keeps what the form never sends, replaces the category', () => {
    const base = serverRow(40, {
      client_uuid: 'cu',
      brand: 'Acme',
      model: 'X1',
      problem: 'Old problem',
      short_problem: 'Old problem',
      repair_status: 'Fixed',
      barrier: 'Lack of equipment',
      images: [{ id: 1, idxref: 4, path: 'a.jpg' }],
      groupname: 'Group',
    })
    const row = payloadToRow({ category: 22, age: 0, estimate: 0, item_type: 'Chair' }, { base, categories: CATEGORIES })

    expect(row).toMatchObject({
      id: 40,
      eventid: 5,
      client_uuid: 'cu',
      created_at: base.created_at,
      groupname: 'Group',
      images: base.images,
      item_type: 'Chair',
      category: { id: 22, name: 'Chair', powered: false },
      brand: null,
      model: null,
      problem: null,
      short_problem: '',
      repair_status: null,
      barrier: null,
      age: 0,
    })
    // the base row is not edited
    expect(base.brand).toBe('Acme')
  })
})
