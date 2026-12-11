/** Metadata from a request, without `amp`: the server alone writes an agent's AMP record. */
export function withoutAmp<T extends Record<string, unknown> | null | undefined>(metadata: T): T {
  if (!metadata) return metadata
  const { amp: _amp, ...rest } = metadata
  return rest as T
}
