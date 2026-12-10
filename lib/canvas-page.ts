/** An HTML canvas page in the dashboard: untrusted code in a sandboxed iframe, which talks by postMessage. */

/** The message, when it comes from the open page's own iframe. Any window can post to the dashboard. */
export function pageMessage(
  event: { source: unknown; data: any },
  frame: { contentWindow: unknown } | null
): any | null {
  if (!frame?.contentWindow || event.source !== frame.contentWindow) return null
  return event.data && typeof event.data === 'object' ? event.data : null
}

/** Adds a script at the start of the page, before any of its own. */
export function injectScript(html: string, script: string): string {
  const tag = `<script>${script}</script>`
  for (const start of [/<head(\s[^>]*)?>/i, /^\s*<!doctype[^>]*>/i]) {
    if (start.test(html)) return html.replace(start, found => found + tag) // a function: `$` in the script stays as it is
  }
  return tag + html
}

/** What the dashboard adds to a page it shows: maestro.send, and the page's height for printing. */
export const BRIDGE_SCRIPT = `
window.maestro = {
  send: function(action, element, data) {
    window.parent.postMessage({
      type: 'canvas:interaction',
      action: action,
      element: element || null,
      data: data || null
    }, '*');
  }
};
window.addEventListener('message', function(event) {
  if (event.source !== window.parent || !event.data || event.data.type !== 'canvas:measure') return;
  setTimeout(function() {
    var body = document.body;
    window.parent.postMessage({
      type: 'canvas:height',
      height: Math.max(document.documentElement.scrollHeight, body ? body.scrollHeight : 0)
    }, '*');
  }, 150);
});
`

/** A downloaded page has no dashboard to send to: a click must not give an error. */
export const downloadablePage = (html: string) => injectScript(html, 'window.maestro=window.maestro||{send:function(){}};')

/** The address that opens one page alone. The host is an id, never a URL. */
export function canvasLink(agentId: string, hostId: string | undefined, file: string): string {
  return `/canvas?${new URLSearchParams({ agent: agentId, ...(hostId && { host: hostId }), file })}`
}

/** The known host a link names, or undefined. */
export function canvasHost<T extends { id: string; aliases?: string[] }>(hosts: T[], id: string): T | undefined {
  const wanted = id.toLowerCase()
  return hosts.find(h => h.id.toLowerCase() === wanted) || hosts.find(h => h.aliases?.some(a => a.toLowerCase() === wanted))
}

/** Pixels: a page cannot make the dashboard print more than about 30 sheets. */
export const MAX_PRINT_HEIGHT = 30_000

/** The height to print a page at. The page reports it, so it is not trusted. */
export function printHeight(reported: unknown): number | null {
  return typeof reported === 'number' && reported > 0 ? Math.min(Math.ceil(reported), MAX_PRINT_HEIGHT) : null
}
