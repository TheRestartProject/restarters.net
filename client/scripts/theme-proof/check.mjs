#!/usr/bin/env node
// Proves that a converted stylesheet still renders exactly what BASE renders.
//
//   node scripts/theme-proof/check.mjs [--list] [--max N] [file ...]
//
// With no files it checks the global stylesheet (restarters.scss with every
// partial) and the <style> blocks of every .vue file. Any file path under
// app/assets/css means "the global stylesheet". Exit 1 on any difference or
// undefined token.
import { existsSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BASE_COMMIT,
  CLIENT,
  GLOBAL_ENTRY,
  baseAppDir,
  cachedBase,
  compileScssFile,
  describeAttrs,
  describeDiff,
  diffEntries,
  flatten,
  hasStyle,
  loadTokens,
  prepareWorking,
  tokenFileProblems,
  vueStyleAttrs,
  vueStyleBlocks,
  walkFiles,
} from './lib.mjs'

const GLOBAL_LABEL = 'app/assets/css/restarters.scss'

// The files that would be checked for the given app directory.
export function listTargets(appDir) {
  const vues = walkFiles(appDir, (p) => p.endsWith('.vue') && hasStyle(p)).map((p) => 'app/' + relative(appDir, p))
  return [GLOBAL_LABEL, ...vues]
}

function normaliseArg(arg, appDir) {
  const abs = resolve(process.cwd(), arg)
  let rel = relative(appDir, abs)
  if (rel.startsWith('..')) {
    // Allow paths relative to the client folder or repo root.
    const alt = [join(CLIENT, arg), join(CLIENT, '..', arg)].find((p) => existsSync(p))
    rel = alt ? relative(appDir, alt) : arg
  }
  if (rel.startsWith('assets/css/') && /\.scss$/.test(rel)) return GLOBAL_LABEL
  if (rel.endsWith('.vue')) return 'app/' + rel
  throw new Error(`Cannot check ${arg}: only app/assets/css/*.scss and app/**/*.vue are covered`)
}

// Returns { lines: string[], problems: number, checked: string[], notes: string[] }
export function check({ appDir = join(CLIENT, 'app'), files = [], baseDir = baseAppDir() } = {}) {
  const targets = files.length ? [...new Set(files.map((f) => normaliseArg(f, appDir)))] : listTargets(appDir)
  const tokens = loadTokens(appDir)
  const lines = []
  const notes = []
  for (const target of targets) {
    if (target === GLOBAL_LABEL) {
      const base = cachedBase('global', () => flatten(compileScssFile(join(baseDir, GLOBAL_ENTRY))))
      for (const text of tokenFileProblems(appDir)) lines.push(`${target} | - | :root | ${text.split(' ')[0]} | ${text}`)
      const work = prepareWorking(flatten(compileScssFile(join(appDir, GLOBAL_ENTRY))), tokens, base, { tokensRoot: true })
      for (const p of work.problems) lines.push(`${target} | ${where(p.e)} | ${p.e.prop} | ${p.text}`)
      lines.push(...describeDiff(diffEntries(base, work.entries), target))
      continue
    }
    const rel = target.replace(/^app\//, '')
    const baseFile = join(baseDir, rel)
    if (!existsSync(baseFile)) {
      notes.push(`${target}: not in ${BASE_COMMIT}, nothing to compare with`)
      continue
    }
    const baseAttrs = cachedBase(`vue-attrs:${rel}`, () => vueStyleAttrs(baseFile))
    const workAttrs = vueStyleAttrs(join(appDir, rel))
    if (baseAttrs.length !== workAttrs.length) {
      lines.push(`${target} | - | - | <style> blocks | ${baseAttrs.length} -> ${workAttrs.length}`)
      continue
    }
    const attrDiffs = workAttrs.flatMap((a, i) =>
      JSON.stringify(a) === JSON.stringify(baseAttrs[i])
        ? []
        : [`${workAttrs.length > 1 ? `${target}#style${i + 1}` : target} | - | - | <style> attributes | ${describeAttrs(baseAttrs[i])} -> ${describeAttrs(a)}`],
    )
    if (attrDiffs.length) {
      lines.push(...attrDiffs)
      continue
    }
    const baseBlocks = cachedBase(`vue:${rel}`, () => vueStyleBlocks(baseFile).map(flatten))
    const workBlocks = vueStyleBlocks(join(appDir, rel)).map(flatten)
    if (baseBlocks.length !== workBlocks.length) {
      lines.push(`${target} | - | - | <style> blocks | ${baseBlocks.length} -> ${workBlocks.length}`)
      continue
    }
    workBlocks.forEach((entries, i) => {
      const label = workBlocks.length > 1 ? `${target}#style${i + 1}` : target
      const work = prepareWorking(entries, tokens, baseBlocks[i])
      for (const p of work.problems) lines.push(`${label} | ${where(p.e)} | ${p.e.prop} | ${p.text}`)
      lines.push(...describeDiff(diffEntries(baseBlocks[i], work.entries), label))
    })
  }
  return { lines, checked: targets, notes }
}

const where = (e) => `${e.ctx.length ? e.ctx.join(' > ') : '-'} | ${e.sel || '-'}`

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const list = args.includes('--list')
  const maxIdx = args.indexOf('--max')
  const max = maxIdx >= 0 ? Number(args[maxIdx + 1]) : 300
  const files = args.filter((a, i) => !a.startsWith('--') && !(maxIdx >= 0 && i === maxIdx + 1))
  const appDir = join(CLIENT, 'app')
  if (list) {
    const t = files.length ? files.map((f) => normaliseArg(f, appDir)) : listTargets(appDir)
    console.log(t.join('\n'))
    process.exit(0)
  }
  const started = Date.now()
  const r = check({ files })
  r.notes.forEach((n) => console.log('note: ' + n))
  r.lines.slice(0, max).forEach((l) => console.log(l))
  if (r.lines.length > max) console.log(`... and ${r.lines.length - max} more`)
  const secs = ((Date.now() - started) / 1000).toFixed(1)
  if (r.lines.length) {
    console.log(`\n${r.lines.length} difference(s) from ${BASE_COMMIT} in ${r.checked.length} file(s) (${secs}s)`)
    process.exit(1)
  }
  console.log(`classic unchanged: ${r.checked.length} file(s), 0 differences from ${BASE_COMMIT} (${secs}s)`)
}
