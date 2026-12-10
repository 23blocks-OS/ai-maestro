/** An HTML canvas page in the dashboard: untrusted code in a sandboxed iframe, which talks by postMessage. */

/** The message, when it comes from the open page's own iframe. Any window can post to the dashboard. */
export function pageMessage(
  event: { source: unknown; data: any },
  frame: { contentWindow: unknown } | null
): any | null {
  if (!frame?.contentWindow || event.source !== frame.contentWindow) return null
  return event.data && typeof event.data === 'object' ? event.data : null
}
