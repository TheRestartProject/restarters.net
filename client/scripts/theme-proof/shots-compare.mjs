// Pixel comparison of two capture labels. Zero tolerance: any differing pixel,
// a size difference, a missing file or a failed capture is a failure.
import { execFile } from 'node:child_process'
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 1 << 24 }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }))
  })
}

async function listShots(dir) {
  const out = new Map()
  let viewports
  try {
    viewports = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory())
  } catch {
    return out
  }
  for (const v of viewports) {
    for (const f of await readdir(path.join(dir, v.name))) {
      if (f.endsWith('.png')) out.set(`${v.name}/${f.slice(0, -4)}`, path.join(dir, v.name, f))
    }
  }
  return out
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return fallback
  }
}

// Differing pixel count with ImageMagick's absolute-error metric (fuzz 0). The
// plain `compare` and `identify` programs are used: the `magick` wrapper on this
// machine is a version 6 shim that does not know subcommands.
async function diffPair(a, b, diffPng) {
  const [bufA, bufB] = await Promise.all([readFile(a), readFile(b)])
  if (bufA.equals(bufB)) return { count: 0 }
  const ida = await run('identify', ['-format', '%wx%h', a])
  const idb = await run('identify', ['-format', '%wx%h', b])
  if (ida.stdout !== idb.stdout) return { count: -1, note: `size ${ida.stdout} vs ${idb.stdout}` }
  await mkdir(path.dirname(diffPng), { recursive: true })
  const r = await run('compare', ['-metric', 'AE', '-fuzz', '0', a, b, diffPng])
  // AE prints the count on stderr; exit code 1 means "images differ".
  const count = Number.parseInt(String(r.stderr).trim().split(/\s+/)[0], 10)
  if (Number.isNaN(count)) return { count: -1, note: `compare failed: ${r.stderr.trim()}` }
  return { count }
}

export async function compareLabels(shotsRoot, labelA, labelB, concurrency = 4) {
  const A = await listShots(path.join(shotsRoot, labelA))
  const B = await listShots(path.join(shotsRoot, labelB))
  const failA = await readJson(path.join(shotsRoot, labelA, 'failures.json'), [])
  const failB = await readJson(path.join(shotsRoot, labelB, 'failures.json'), [])
  const skipA = await readJson(path.join(shotsRoot, labelA, 'skipped.json'), [])
  const skipB = await readJson(path.join(shotsRoot, labelB, 'skipped.json'), [])
  const metaA = await readJson(path.join(shotsRoot, labelA, 'meta.json'), null)
  const metaB = await readJson(path.join(shotsRoot, labelB, 'meta.json'), null)
  const outDir = path.join(shotsRoot, `${labelA}-vs-${labelB}`)
  await mkdir(outDir, { recursive: true })

  const keys = [...new Set([...A.keys(), ...B.keys()])].sort((a, b) => (a < b ? -1 : 1))
  const rows = []
  let next = 0
  async function worker() {
    while (next < keys.length) {
      const key = keys[next++]
      const [viewport, name] = key.split('/')
      if (!A.has(key) || !B.has(key)) {
        rows.push({ page: name, viewport, count: -1, note: `missing in ${A.has(key) ? labelB : labelA}` })
        continue
      }
      const r = await diffPair(A.get(key), B.get(key), path.join(outDir, viewport, `${name}.png`))
      rows.push({ page: name, viewport, ...r })
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  rows.sort((x, y) => (x.page + x.viewport).localeCompare(y.page + y.viewport))

  const asKey = (f) => `${f.viewport}/${f.name}`
  const failures = [...failA.map((f) => ({ ...f, label: labelA })), ...failB.map((f) => ({ ...f, label: labelB }))]
  const skipMismatch = [...new Set([...skipA.map(asKey), ...skipB.map(asKey)])].filter((k) => skipA.map(asKey).includes(k) !== skipB.map(asKey).includes(k))

  const bad = rows.filter((r) => r.count !== 0)
  // A label that is missing, empty or from a smaller run must not read as "nothing differs".
  const problems = []
  for (const [label, meta] of [[labelA, metaA], [labelB, metaB]]) if (!meta) problems.push(`${label} has no meta.json (no capture was completed)`)
  if (metaA && metaB && metaA.jobs !== metaB.jobs) problems.push(`the runs covered different numbers of captures (${labelA} ${metaA.jobs}, ${labelB} ${metaB.jobs})`)
  for (const [label, meta, skip] of [[labelA, metaA, skipA], [labelB, metaB, skipB]]) {
    if (meta && meta.jobs - skip.length !== rows.length) problems.push(`${label} expected ${meta.jobs - skip.length} pairs (captures minus skipped) but ${rows.length} were compared`)
  }
  if (rows.length === 0) problems.push('no pairs were compared')
  const ok = bad.length === 0 && failures.length === 0 && skipMismatch.length === 0 && problems.length === 0
  const lines = [
    `# Screenshot comparison ${labelA} vs ${labelB}`,
    '',
    `Result: ${ok ? 'IDENTICAL' : 'DIFFERENT'} (${rows.length} pairs compared, ${bad.length} differing, ${failures.length} failed captures)`,
    '',
    '| page | viewport | differing pixels |',
    '| --- | --- | --- |',
    ...rows.map((r) => `| ${r.page} | ${r.viewport} | ${r.count === -1 ? `n/a (${r.note})` : r.count} |`),
  ]
  if (problems.length) lines.push('', '## Incomplete comparison', '', ...problems.map((x) => `- ${x}`))
  if (failures.length) {
    lines.push('', '## Failed captures', '', ...failures.map((f) => `- ${f.label}: ${f.viewport}/${f.name}: ${f.error}`))
  }
  if (skipMismatch.length) lines.push('', '## Skipped in only one label', '', ...skipMismatch.map((k) => `- ${k}`))
  if (skipA.length) lines.push('', `Skipped (not applicable at that viewport, both labels): ${skipA.map(asKey).join(', ')}`)
  await writeFile(path.join(outDir, 'summary.md'), `${lines.join('\n')}\n`)
  return { ok, rows, bad, failures, problems, summary: path.join(outDir, 'summary.md') }
}
