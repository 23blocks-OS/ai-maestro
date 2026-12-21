/** Copy text, also on a plain http address (LAN, Tailscale), where the browser has no navigator.clipboard. */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    return
  } catch { /* no clipboard API here, or it was refused: the old way below */ }
  const focused = document.activeElement as HTMLElement | null
  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.cssText = 'position:fixed;opacity:0'
  document.body.appendChild(ta)
  ta.select()
  const ok = document.execCommand('copy')
  ta.remove()
  focused?.focus()
  if (!ok) throw new Error('the browser refused to copy')
}
