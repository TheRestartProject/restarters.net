#!/usr/bin/env node
// Proves that a converted stylesheet still renders exactly what BASE renders.
//
//   [THEME_PROOF_BASE=<commit>] node scripts/theme-proof/check.mjs [--list] [--max N] [file ...]
//
// BASE is the commit named by THEME_PROOF_BASE, else the default in lib.mjs.
//
// With no files it checks the global stylesheet (restarters.scss with every
// partial) and the <style> blocks of every .vue file. Any file path under
// app/assets/css means "the global stylesheet". Exit 1 on any difference or
// undefined token.
import { existsSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildUsage, checkTemplate, styleBlocksOf } from './template-check.mjs'
import {
  BASE_COMMIT,
  CLIENT,
  baseCommitReachable,
  baseValueText,
  tokensNotInBase,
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
  resolveTokens,
  canonDecl,
} from './lib.mjs'

const GLOBAL_LABEL = 'app/assets/css/restarters.scss'

// The files that would be checked for the given app directory.
export function listTargets(appDir) {
  // A file without a <style> block still has a template whose colours the template check reads.
  const vues = walkFiles(appDir, (p) => p.endsWith('.vue')).map((p) => 'app/' + relative(appDir, p))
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
  let othersCache = null
  let usage = null
  for (const target of targets) {
    if (target === GLOBAL_LABEL) {
      const base = cachedBase('global', () => flatten(compileScssFile(join(baseDir, GLOBAL_ENTRY))))
      for (const text of tokenFileProblems(appDir)) lines.push(`${target} | - | :root | ${text.split(' ')[0]} | ${text}`)
      const work = prepareWorking(flatten(compileScssFile(join(appDir, GLOBAL_ENTRY))), tokens, base, { tokensRoot: true })
      for (const p of work.problems) lines.push(`${target} | ${where(p.e)} | ${p.e.prop} | ${p.text}`)
      lines.push(...describeDiff(diffEntries(base, work.entries), target))
      // A token added since BASE may hold a value BASE never compiled; that is an addition, not a difference.
      for (const t of tokensNotInBase(tokens, baseValueText(baseDir))) notes.push(`token ${t} is not a value ${BASE_COMMIT} compiles (added since)`)
      continue
    }
    const rel = target.replace(/^app\//, '')
    const baseFile = join(baseDir, rel)
    if (!existsSync(baseFile)) {
      notes.push(`${target}: not in ${BASE_COMMIT}, nothing to compare with`)
      continue
    }
    const workFile = join(appDir, rel)
    const hasBaseStyle = hasStyle(baseFile)
    const hasWorkStyle = hasStyle(workFile)
    // A block the proof cannot compile (src, an unknown lang) is reported below as a changed attribute.
    let workCompiled = []
    let compileError = null
    try {
      workCompiled = hasWorkStyle ? vueStyleBlocks(workFile) : []
    } catch (e) {
      compileError = e
    }
    // Colours moved out of template attributes into verified class rules.
    const tpl = checkTemplate({
      file: workFile,
      baseFile,
      tokens,
      get usage() {
        return (usage ||= buildUsage(appDir))
      },
      styleBlocks: styleBlocksOf(workFile, workCompiled, tokens),
      others: () => (othersCache ||= collectOthers(appDir, tokens, workFile)),
    })
    for (const text of tpl.problems) lines.push(`${target} | ${text}`)
    if (!hasBaseStyle && !hasWorkStyle) continue
    const verified = new Set(tpl.verified.map((v) => `${v.block}|${v.sel}|${v.prop}`))
    const baseAttrs = hasBaseStyle ? cachedBase(`vue-attrs:${rel}`, () => vueStyleAttrs(baseFile)) : []
    let workAttrs = hasWorkStyle ? vueStyleAttrs(workFile) : []
    const baseBlocks = hasBaseStyle ? cachedBase(`vue:${rel}`, () => vueStyleBlocks(baseFile).map(flatten)) : []
    let workBlocks = workCompiled.map(flatten)
    // A verified rule is no difference; a block holding nothing else is dropped with it.
    const keep = workBlocks.map((entries, i) => {
      const left = entries.filter((e) => !(e.ctx.length === 0 && verified.has(`${i}|${e.sel}|${e.prop}`)))
      return { left, dropped: left.length !== entries.length && left.length === 0 }
    })
    if (!compileError) {
      workBlocks = keep.filter((k) => !k.dropped).map((k) => k.left)
      workAttrs = workAttrs.filter((_, i) => !keep[i].dropped)
    }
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
    if (compileError) throw compileError
    workBlocks.forEach((entries, i) => {
      const label = workBlocks.length > 1 ? `${target}#style${i + 1}` : target
      const work = prepareWorking(entries, tokens, baseBlocks[i])
      for (const p of work.problems) lines.push(`${label} | ${where(p.e)} | ${p.e.prop} | ${p.text}`)
      lines.push(...describeDiff(diffEntries(baseBlocks[i], work.entries), label))
    })
  }
  return { lines, checked: targets, notes }
}

// Rules that could reach an element of another file and set a colour property:
// the working global stylesheet and every other component's unscoped blocks.
export function collectOthers(appDir, tokens, exceptFile) {
  const out = []
  const push = (entries, where) => {
    for (const e of entries) {
      const r = resolveTokens(e.val, tokens)
      out.push({ ...e, val: canonDecl(e.prop, r.value), where })
    }
  }
  push(flatten(compileScssFile(join(appDir, GLOBAL_ENTRY))), 'global stylesheet')
  for (const f of walkFiles(appDir, (p) => p.endsWith('.vue') && p !== exceptFile && hasStyle(p))) {
    const attrs = vueStyleAttrs(f)
    vueStyleBlocks(f).forEach((css, i) => {
      if (!attrs[i].scoped) push(flatten(css), `${relative(appDir, f)} (unscoped)`)
    })
  }
  return out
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
  if (!baseCommitReachable()) {
    console.error(`BASE ${BASE_COMMIT} is not in this repository's history. Set THEME_PROOF_BASE=<commit> to the commit before your change.`)
    process.exit(2)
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
