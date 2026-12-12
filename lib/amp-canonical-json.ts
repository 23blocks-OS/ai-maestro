// AMP signing canonicalization (spec 04, "Canonical Payload JSON"): keys
// sorted at every level by UTF-16 code units, compact separators, arrays in
// order. Used wherever a payload feeds into HMAC/signature input.
//
// The JSON is written by hand because a plain JS object cannot hold rule-1
// order: integer-like keys ("2", "10") always come first in numeric order,
// so JSON.stringify on a rebuilt sorted object writes {"2":1,"10":1} where
// rule 1, jq -S and Python sort_keys write {"10":1,"2":1} (spec hash-004).
// Keys, strings and numbers still go through JSON.stringify, and the rest
// follows JSON.stringify too: toJSON is honoured, undefined/function values
// are skipped in objects and written as null in arrays.

export function canonicalStringify(value: unknown): string {
  return write('', value) as string
}

function write(key: string, value: unknown): string | undefined {
  if (value !== null && typeof value === 'object' && typeof (value as { toJSON?: unknown }).toJSON === 'function') {
    value = (value as { toJSON: (k: string) => unknown }).toJSON(key)
  }
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return '[' + value.map((v, i) => write(String(i), v) ?? 'null').join(',') + ']'
  }
  const obj = value as Record<string, unknown>
  const parts: string[] = []
  for (const k of Object.keys(obj).sort()) {
    const v = write(k, obj[k])
    if (v !== undefined) parts.push(JSON.stringify(k) + ':' + v)
  }
  return '{' + parts.join(',') + '}'
}

// shortcut: accepts the pre-0.107.111 key order so hosts can upgrade one at a time; remove after 2027-03-01
// The old form rebuilds sorted objects, so integer-like keys come out first in
// numeric order. Only signature verification falls back to it; never sign with it.
export function legacyCanonicalStringify(value: unknown): string {
  return JSON.stringify(value, sortedKeysReplacer)
}

function sortedKeysReplacer(_key: string, value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value
  }
  const obj = value as Record<string, unknown>
  const sorted: Record<string, unknown> = {}
  for (const k of Object.keys(obj).sort()) {
    sorted[k] = obj[k]
  }
  return sorted
}
