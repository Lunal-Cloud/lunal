import { z } from 'zod'
import { badRequest, HttpError } from '../lib/http-error.js'
import { callSandbox } from './daemon-service.js'
import { absolute, cleanPath, MAX_FILE_BYTES, repoOf } from './file-service.js'
import { quote, tail } from './repo-service.js'

/*
- Go to File and Search, with ripgrep in the sandbox: it skips
- .git and what .gitignore ignores, by default.
 */

const MAX_INDEX = 50_000
const MAX_MATCHES = 2_000
const MAX_REPLACE_FILES = 500
/** Longest preview of a matching line, cut around the first match. */
const PREVIEW = 240

const exec = (userId: string, sandboxId: string, command: string, env?: Record<string, string>) =>
  callSandbox(userId, sandboxId, 'exec', { command, env, timeoutMs: 30_000 }, { timeoutMs: 40_000 })

/** Every file, for Quick Open (⌘P). */
export const fileIndex = async (userId: string, taskId: string) => {
  const { sandboxId, root } = await repoOf(userId, taskId)
  const result = await exec(userId, sandboxId, `cd ${quote(root)} && rg --files --hidden -g '!.git/' 2>/dev/null | head -n ${MAX_INDEX + 1}`)
  const paths = result.stdout.split('\n').filter(Boolean)
  return { paths: paths.slice(0, MAX_INDEX).sort(), truncated: paths.length > MAX_INDEX }
}

/** Query strings say "true"; JSON bodies send true. */
const flag = z.preprocess((value) => value === true || value === 'true' || value === '1', z.boolean())

export const searchQuery = z.object({
  query: z.string().min(1).max(1000),
  regex: flag,
  matchCase: flag,
  wholeWord: flag,
  /** Comma-separated globs: "files to include" / "files to exclude". */
  include: z.string().max(1000).default(''),
  exclude: z.string().max(1000).default(''),
})
export type SearchQuery = z.infer<typeof searchQuery>

const globs = (list: string, negate: boolean) =>
  list
    .split(',')
    .map((glob) => glob.trim())
    .filter(Boolean)
    // "src" means everything under it.
    .map((glob) => (glob.includes('*') || glob.includes('.') ? glob : `${glob.replace(/\/$/, '')}/**`))
    .map((glob) => `-g ${quote(`${negate ? '!' : ''}${glob}`)}`)
    .join(' ')

/** The rg flags for a query; the pattern itself goes in as $Q. */
const rgFlags = (query: SearchQuery) =>
  [
    '--hidden',
    "-g '!.git/'",
    query.matchCase ? '-s' : '-i',
    query.wholeWord ? '-w' : '',
    query.regex ? '' : '-F',
    globs(query.include, false),
    globs(query.exclude, true),
  ]
    .filter(Boolean)
    .join(' ')

const rgMatch = z.object({
  type: z.literal('match'),
  data: z.object({
    path: z.object({ text: z.string() }),
    lines: z.object({ text: z.string().optional() }),
    line_number: z.number(),
    submatches: z.array(z.object({ start: z.number(), end: z.number() })),
  }),
})

/** rg gives byte offsets; JS strings count UTF-16 units. */
const charIndex = (text: string, byte: number) => Buffer.from(text).subarray(0, byte).toString('utf8').length

/** Searches the files: each with its matching lines, the matches as [start, end) in the preview. */
export const searchFiles = async (userId: string, taskId: string, query: SearchQuery) => {
  const { sandboxId, root } = await repoOf(userId, taskId)
  const result = await exec(
    userId,
    sandboxId,
    `cd ${quote(root)} && rg --json --max-columns 2000 ${rgFlags(query)} -e "$Q" 2>&1 | head -n ${MAX_MATCHES * 2 + 500}`,
    { Q: query.query },
  )
  const files = new Map<string, { path: string; matches: { line: number; column: number; text: string; ranges: [number, number][] }[] }>()
  let count = 0
  let truncated = false
  for (const line of result.stdout.split('\n')) {
    if (!line.startsWith('{')) {
      // A bad regex: rg says why.
      if (line.includes('regex parse error') || line.includes('error parsing')) throw badRequest('invalid_regex', tail(result.stdout))
      continue
    }
    let parsed: z.infer<typeof rgMatch>
    try {
      const match = rgMatch.safeParse(JSON.parse(line))
      if (!match.success) continue
      parsed = match.data
    } catch {
      continue
    }
    if (count >= MAX_MATCHES) {
      truncated = true
      break
    }
    const raw = (parsed.data.lines.text ?? '').replace(/\r?\n$/, '')
    let ranges = parsed.data.submatches.map(({ start, end }) => [charIndex(raw, start), charIndex(raw, end)] as [number, number])
    if (!ranges.length) continue
    let text = raw
    const column = ranges[0]![0] + 1
    // Long lines: a window around the first match.
    if (text.length > PREVIEW) {
      const from = Math.max(0, ranges[0]![0] - 40)
      text = (from ? '…' : '') + text.slice(from, from + PREVIEW)
      const shift = from ? from - 1 : 0
      ranges = ranges.map(([a, b]) => [a - shift, b - shift] as [number, number]).filter(([a]) => a >= 0 && a < text.length)
    }
    const path = parsed.data.path.text.replace(/^\.\//, '')
    const file = files.get(path) ?? { path, matches: [] }
    file.matches.push({ line: parsed.data.line_number, column, text, ranges })
    files.set(path, file)
    count += ranges.length
  }
  return { files: [...files.values()], count, truncated }
}

/** JS's version of the query, for replacing: the same matches rg finds. */
const jsPattern = (query: SearchQuery) => {
  let source = query.regex ? query.query : query.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (query.wholeWord) source = `\\b(?:${source})\\b`
  try {
    return new RegExp(source, query.matchCase ? 'gm' : 'gim')
  } catch {
    throw badRequest('invalid_regex', 'That regular expression isn’t valid.')
  }
}

/** Counts numbered capture groups in a regex pattern (ignoring non-capturing/assertions/escapes). */
const countCaptureGroups = (patternSource: string): number => {
  let groups = 0
  let inCharClass = false
  for (let i = 0; i < patternSource.length; i++) {
    const ch = patternSource[i]!
    if (ch === '\\') {
      i++
      continue
    }
    if (inCharClass) {
      if (ch === ']') inCharClass = false
      continue
    }
    if (ch === '[') {
      inCharClass = true
      continue
    }
    if (ch === '(') {
      const next = patternSource[i + 1]
      if (next !== '?') {
        groups++
      } else if (patternSource[i + 2] === '<' && patternSource[i + 3] !== '=' && patternSource[i + 3] !== '!') {
        // Named capturing group (?<name>...)
        groups++
      }
    }
  }
  return groups
}

/** Applies JS-style replacement tokens (`$$`, `$&`, and bounds-checked `$N`) for a single match. */
export const formatReplacement = (template: string, matchText: string, groups: readonly (string | undefined)[], groupCount: number): string =>
  template.replace(/\$\$|\$&|\$(\d+)/g, (token, digits: string | undefined) => {
    if (token === '$$') return '$'
    if (token === '$&') return matchText
    if (digits !== undefined) {
      const idx = Number(digits)
      if (Number.isInteger(idx) && idx >= 1 && idx <= groupCount) {
        return groups[idx - 1] ?? ''
      }
      return token
    }
    return token
  })

/** Replaces every match in the matching files (or just `paths`): Replace All. */
export const replaceInFiles = async (
  userId: string,
  taskId: string,
  input: SearchQuery & { replace: string; paths?: string[]; expectedQuery?: SearchQuery },
) => {
  if (
    input.expectedQuery &&
    (input.expectedQuery.query !== input.query ||
      input.expectedQuery.regex !== input.regex ||
      input.expectedQuery.matchCase !== input.matchCase ||
      input.expectedQuery.wholeWord !== input.wholeWord ||
      input.expectedQuery.include !== input.include ||
      input.expectedQuery.exclude !== input.exclude)
  ) {
    throw badRequest('stale_search', 'Search query changed since confirmation. Refresh results and try again.')
  }

  const { sandboxId, root } = await repoOf(userId, taskId, { forWrite: true })
  const pattern = jsPattern(input)
  const groupCount = input.regex ? countCaptureGroups(pattern.source) : 0

  let paths = input.paths?.map(cleanPath).filter(Boolean)
  if (!paths) {
    const listed = await exec(userId, sandboxId, `cd ${quote(root)} && rg -l ${rgFlags(input)} -e "$Q" 2>/dev/null | head -n ${MAX_REPLACE_FILES}`, {
      Q: input.query,
    })
    paths = listed.stdout.split('\n').filter(Boolean).map(cleanPath)
  }
  if (paths.length > MAX_REPLACE_FILES) throw badRequest('too_many_files', `Replace in at most ${MAX_REPLACE_FILES} files at once.`)

  let files = 0
  let replaced = 0
  for (const path of paths) {
    const read = (await callSandbox(userId, sandboxId, 'fs.read', { path: absolute(root, path), maxBytes: MAX_FILE_BYTES })) as {
      type: string
      base64?: string | null
    }
    if (read.type !== 'file' || !read.base64) continue
    const buffer = Buffer.from(read.base64, 'base64')
    if (buffer.subarray(0, 8000).includes(0)) continue
    const text = buffer.toString('utf8')
    let hits = 0
    // The replace string: bounds-checked $1..$N and $&/$$ in regex mode, literal otherwise.
    const next = text.replace(pattern, (...args) => {
      hits++
      if (!input.regex) return input.replace
      const matched = String(args[0] ?? '')
      const groups = args.slice(1, 1 + groupCount) as (string | undefined)[]
      return formatReplacement(input.replace, matched, groups, groupCount)
    })
    if (!hits) continue
    await callSandbox(userId, sandboxId, 'fs.write', { path: absolute(root, path), base64: Buffer.from(next).toString('utf8') })
    files++
    replaced += hits
  }
  if (!files && input.paths) throw new HttpError(409, 'nothing_replaced', 'No matches left to replace.')
  return { files, replaced }
}