/**
 * Canvas page tags (Agent Actions spec, chapter 8, "Page Tags").
 *
 * HTML: <meta name="aap:tags" content="report, weekly"> in <head>.
 * A2UI JSON: object form {"tags": [...], "messages": [...]}. JSONL pages have no tags.
 * Pure functions: read tags from page text, and rewrite only the tags in page text.
 */

export const MAX_TAGS = 20
export const MAX_TAG_LENGTH = 32

// eslint-disable-next-line no-control-regex
const BAD_CHARS = /[\u0000-\u001f\u007f,]/

const isJsonl = (name: string) => /\.a2ui\.jsonl$/i.test(name)
const isA2uiJson = (name: string) => /\.a2ui\.json$/i.test(name)

/** Reader rules: skip invalid tags, keep the first of case-insensitive duplicates, at most 20. */
export function normalizeTags(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of list) {
    if (typeof raw !== 'string') continue
    const tag = raw.trim()
    if (!tag || tag.length > MAX_TAG_LENGTH || BAD_CHARS.test(tag)) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(tag)
    if (out.length === MAX_TAGS) break
  }
  return out
}

/** Writer rules: a list that breaks them is rejected. Returns the cleaned list, or an error message. */
export function validateTags(list: unknown): { tags: string[] } | { error: string } {
  if (!Array.isArray(list)) return { error: 'tags must be an array of strings' }
  for (const raw of list) {
    if (typeof raw !== 'string') return { error: 'tags must be an array of strings' }
    const tag = raw.trim()
    if (!tag || tag.length > MAX_TAG_LENGTH) return { error: `Each tag must be 1 to ${MAX_TAG_LENGTH} characters` }
    if (BAD_CHARS.test(tag)) return { error: 'Tags cannot contain commas or control characters' }
  }
  const tags = normalizeTags(list)
  if (new Set(list.map(t => (t as string).trim().toLowerCase())).size > MAX_TAGS) {
    return { error: `A page has at most ${MAX_TAGS} tags` }
  }
  return { tags }
}

// ── HTML ────────────────────────────────────────────────────────────────────

const META_RE = /<meta\b[^>]*>/gi
const ATTR_RE = /([^\s"'=<>/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g

const decode = (s: string) => s
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const encode = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The first aap:tags meta element: where it is and its content. */
// shortcut: a regex scan, so a matching <meta> inside a comment or script string also counts; use an HTML parser if that bites
function findTagsMeta(html: string): { start: number; end: number; content: string } | null {
  for (const m of html.matchAll(META_RE)) {
    const attrs: Record<string, string> = {}
    for (const a of m[0].matchAll(ATTR_RE)) attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? ''
    if (attrs.name?.toLowerCase() === 'aap:tags') {
      return { start: m.index!, end: m.index! + m[0].length, content: decode(attrs.content ?? '') }
    }
  }
  return null
}

// ── Public ──────────────────────────────────────────────────────────────────

/** Tags of a canvas page, read from its text. Never throws. */
export function readPageTags(fileName: string, text: string): string[] {
  if (isJsonl(fileName)) return []
  if (isA2uiJson(fileName)) {
    try {
      const parsed = JSON.parse(text)
      return parsed && !Array.isArray(parsed) && typeof parsed === 'object' ? normalizeTags(parsed.tags) : []
    } catch {
      return []
    }
  }
  const meta = findTagsMeta(text)
  return meta ? normalizeTags(meta.content.split(',')) : []
}

/** The page text with its tags set to `tags` (already validated) and nothing else changed. Throws for JSONL or bad JSON. */
export function writePageTags(fileName: string, text: string, tags: string[]): string {
  if (isJsonl(fileName)) throw new Error('A2UI JSONL pages have no place for tags')

  if (isA2uiJson(fileName)) {
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { throw new Error('The page is not valid JSON') }
    let page: Record<string, unknown>
    if (Array.isArray(parsed)) page = { messages: parsed }
    else if (parsed && typeof parsed === 'object') {
      page = Array.isArray((parsed as { messages?: unknown }).messages) ? { ...parsed } : { messages: [parsed] }
    } else throw new Error('Expected a list of A2UI messages')
    if (tags.length === 0) {
      if (!('tags' in page)) return text
      delete page.tags
      return JSON.stringify(page, null, 2) + '\n'
    }
    const { messages, ...rest } = page
    // tags first, so a person opening the file sees them
    return JSON.stringify({ ...rest, tags, messages }, null, 2) + '\n'
  }

  const meta = findTagsMeta(text)
  const element = `<meta name="aap:tags" content="${encode(tags.join(', '))}">`
  if (meta) {
    return text.slice(0, meta.start) + (tags.length ? element : '') + text.slice(meta.end)
  }
  if (tags.length === 0) return text
  const head = /<head(?:\s[^>]*)?>/i.exec(text)
  if (head) {
    const at = head.index + head[0].length
    return text.slice(0, at) + '\n' + element + text.slice(at)
  }
  // No <head>: start of the file, but after a doctype so the page stays in standards mode
  const doctype = /^\s*<!doctype[^>]*>/i.exec(text)
  const at = doctype ? doctype[0].length : 0
  return text.slice(0, at) + (at ? '\n' : '') + element + (at ? '' : '\n') + text.slice(at)
}
