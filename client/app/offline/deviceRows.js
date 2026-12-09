// Pure functions that turn waiting changes into the rows the event page shows.
// Nothing here touches storage, and nothing edits its arguments: the saved
// server list must stay exactly what the server said.

// The fields DeviceForm.buildPayload() can send. The form leaves out empty
// values and the server's PATCH replaces the whole record, so a field missing
// from a payload means "now empty".
const FORM_FIELDS = [
  'item_type',
  'brand',
  'model',
  'age',
  'estimate',
  'problem',
  'notes',
  'reference',
  'repair_status',
  'next_steps',
  'spare_parts',
  'barrier',
]
const NUMBER_FIELDS = new Set(['age', 'estimate'])

const SYNC_RANK = { queued: 1, sending: 2, failed: 3 }

// PHP's mb_strwidth counts East Asian wide characters as two columns, and
// Laravel's Str::limit (what Device::getShortProblem uses) cuts by width.
function charWidth(code) {
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1f64f) ||
    (code >= 0x1f900 && code <= 0x1f9ff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  ) {
    return 2
  }

  return 1
}

/** Mirrors Str::limit($problem, 60) as Device::getShortProblem() applies it. */
// A removal names the image by its place on the item, or, when the upload's
// reply was lost, by the id this phone gave it.
const removedBy = (op, image) =>
  (op.idxref !== null && op.idxref !== undefined && image.idxref === op.idxref) ||
  (!!op.clientUuid && image.client_uuid === op.clientUuid)

export function shortProblem(problem, limit = 60) {
  const text = problem === null || problem === undefined ? '' : String(problem)
  const chars = Array.from(text)
  let width = 0
  let cut = chars.length
  for (let i = 0; i < chars.length; i++) {
    const w = charWidth(chars[i].codePointAt(0))
    if (width + w > limit) {
      cut = i
      break
    }
    width += w
  }

  if (cut === chars.length) {
    return text
  }

  return chars.slice(0, cut).join('').replace(/\s+$/, '') + '...'
}

function categoryObject(categories, id) {
  const wanted = Number(id)
  const found = (categories || []).find((c) => Number(c.id ?? c.idcategories) === wanted)

  if (found) {
    return { id: Number(found.id ?? found.idcategories), name: found.name, powered: found.powered }
  }

  // The category list is not on the phone: show the row anyway, without a name.
  return { id: Number.isFinite(wanted) ? wanted : null, name: '', powered: null }
}

/**
 * The row for a payload. With `base` (an update) the form's fields are
 * replaced wholesale, so values the payload leaves out are cleared, while
 * everything the form never sends (id, eventid, images, client_uuid,
 * created_at, ...) is kept. Without `base` a new row is made.
 */
export function payloadToRow(payload, { id, clientUuid, eventId, categories, base } = {}) {
  const row = base
    ? { ...base }
    : { id, client_uuid: clientUuid ?? null, eventid: eventId, images: [] }

  for (const field of FORM_FIELDS) {
    const value = payload?.[field]
    if (value !== undefined && value !== null && value !== '') {
      row[field] = value
    } else {
      row[field] = NUMBER_FIELDS.has(field) ? 0 : null
    }
  }

  if (payload?.category !== undefined && payload?.category !== null) {
    row.category = categoryObject(categories, payload.category)
  } else if (!base) {
    row.category = categoryObject(categories, null)
  }
  row.short_problem = shortProblem(row.problem)

  return row
}

/** The lane a row belongs to: the server id if known, else the local id. */
export function laneKeyOf(op, idMap = {}) {
  if (op.deviceId !== null && op.deviceId !== undefined) {
    return op.deviceId
  }

  return idMap[op.localId] ?? op.localId
}

function worst(states) {
  return states.reduce((a, b) => (SYNC_RANK[b] > SYNC_RANK[a] ? b : a))
}

/**
 * serverDevices: the saved server rows. ops: waiting ops for this event, in
 * seq order. Returns the rows to show; neither argument is edited.
 * Another person's ops are ignored when `userId` is given.
 */
export function applyOutbox(serverDevices, ops, { idMap = {}, categories = [], userId } = {}) {
  // Each row sits in a holder so a lane can replace it (an update makes a new
  // row object) without searching the list again.
  const slots = (serverDevices || []).map((r) => ({ row: { ...r }, gone: false }))
  const added = []
  const byId = new Map()
  const byUuid = new Map()
  for (const slot of slots) {
    byId.set(slot.row.id, slot)
    if (slot.row.client_uuid) {
      byUuid.set(slot.row.client_uuid, slot)
    }
  }

  const mine = [...(ops || [])]
    .filter((o) => !o.cancelled && (userId === undefined || o.userId === userId))
    .sort((a, b) => a.seq - b.seq)

  const lanes = new Map()
  for (const op of mine) {
    const key = laneKeyOf(op, idMap)
    if (!lanes.has(key)) {
      lanes.set(key, [])
    }
    lanes.get(key).push(op)
  }

  for (const [key, lane] of lanes) {
    const create = lane.find((o) => o.kind === 'device.create')
    // A create whose reply was lost is already on the server under its
    // client_uuid; a delete of a local item is addressed the same way.
    const uuid = lane.find((o) => (o.kind === 'device.create' || o.kind === 'device.delete') && o.clientUuid)?.clientUuid

    let slot = byId.get(key) || (uuid ? byUuid.get(uuid) : undefined)

    if (!slot && create) {
      slot = {
        row: payloadToRow(create.payload, {
          id: create.localId,
          clientUuid: create.clientUuid,
          eventId: create.eventId,
          categories,
        }),
        gone: false,
      }
      added.push(slot)
    }

    if (!slot) {
      continue
    }

    const states = []
    let firstError = null
    let pending = null

    for (const op of lane) {
      if (op.kind === 'device.update') {
        slot.row = payloadToRow(op.payload, { base: slot.row, categories })
      } else if (op.kind === 'device.delete') {
        slot.gone = true
      } else if (op.kind === 'photo.add') {
        pending = pending || []
        pending.push({ photoId: op.photoId, state: op.state, code: op.lastError?.code })
      } else if (op.kind === 'photo.remove') {
        slot.row = { ...slot.row, images: (slot.row.images || []).filter((i) => !removedBy(op, i)) }
      }
      states.push(op.state)
      if (!firstError && op.lastError?.code) {
        firstError = op.lastError.code
      }
    }

    if (slot.gone) {
      continue
    }

    if (pending) {
      slot.row.pending_images = pending
    }
    slot.row.sync = worst(states)
    slot.row.sync_error = firstError
  }

  return [...slots, ...added].filter((s) => !s.gone).map((s) => ({ ...s.row, key: s.row.client_uuid || String(s.row.id) }))
}
