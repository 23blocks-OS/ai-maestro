/** An HTML canvas page in the dashboard: untrusted code in a sandboxed iframe, which talks by postMessage. */

/** The message, when it comes from the open page's own iframe. Any window can post to the dashboard. */
export function pageMessage(
  event: { source: unknown; data: any },
  frame: { contentWindow: unknown } | null
): any | null {
  if (!frame?.contentWindow || event.source !== frame.contentWindow) return null
  return event.data && typeof event.data === 'object' ? event.data : null
}

/** The innermost element under the pointer, while a person picks one. */
export const PICK_STYLE = '*{cursor:crosshair!important}body *:hover:not(:has(*:hover)){outline:2px solid #06b6d4!important;outline-offset:-2px!important}'

/** Adds a script at the start of the page, before any of its own. */
export function injectScript(html: string, script: string): string {
  const tag = `<script>${script}</script>`
  for (const start of [/<head(\s[^>]*)?>/i, /^\s*<!doctype[^>]*>/i]) {
    if (start.test(html)) return html.replace(start, found => found + tag) // a function: `$` in the script stays as it is
  }
  return tag + html
}

/** What the dashboard adds to a page it shows: maestro.send, the page's height for printing, and picking an element. */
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
(function() {
  var style = document.createElement('style');
  style.textContent = '${PICK_STYLE}';
  var picking = false;
  function path(el) {
    var parts = [];
    for (; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      if (el.id) { parts.unshift('#' + CSS.escape(el.id)); break; }
      var same = el.parentElement ? Array.prototype.filter.call(el.parentElement.children, function(c) { return c.tagName === el.tagName; }) : [];
      parts.unshift(el.tagName.toLowerCase() + (same.length > 1 ? ':nth-of-type(' + (same.indexOf(el) + 1) + ')' : ''));
    }
    while (parts.length > 1 && parts.join(' > ').length > 300) parts.shift();
    return parts.join(' > ') || 'body';
  }
  window.addEventListener('message', function(event) {
    if (event.source !== window.parent || !event.data || event.data.type !== 'canvas:pick') return;
    picking = !!event.data.on;
    if (picking) document.documentElement.appendChild(style); else style.remove();
  });
  // First in line for every event, so the page does not see it. A click picks; the rest is only held back.
  ['click', 'dblclick', 'auxclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'submit'].forEach(function(type) {
    window.addEventListener(type, function(event) {
      if (!picking) return;
      event.stopImmediatePropagation();
      if (type.indexOf('touch') !== 0) event.preventDefault();
      if (type !== 'click') return;
      var el = event.target;
      window.parent.postMessage({ type: 'canvas:picked', element: path(el), text: String(el.innerText || el.value || el.alt || el.textContent || '').trim().slice(0, 500) }, '*');
    }, { capture: true, passive: false });
  });
  window.addEventListener('keydown', function(event) {
    if (picking && event.key === 'Escape') window.parent.postMessage({ type: 'canvas:pick-cancel' }, '*');
  }, true);
})();
`

/** Limits of an edit request. The server applies them too. */
export const EDIT_REQUEST = { action: 'edit-request', maxRequest: 2000, maxText: 500, maxElement: 300 }

export interface PickedPart { element: string; text: string }

/** The part a person picked. The page reports it and can forge it, so it is cut, and always shown before it is sent. */
export function pickedPart(message: { element?: unknown; text?: unknown }): PickedPart {
  return {
    element: String(message.element ?? '').slice(0, EDIT_REQUEST.maxElement),
    text: String(message.text ?? '').slice(0, EDIT_REQUEST.maxText),
  }
}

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
