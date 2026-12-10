// Text typed into a pane with send-keys -l or a paste buffer. C0 and C1 control characters act as keys there
// (C-c, ESC, C-u, Enter as \r), so text from someone other than the operator could cancel a wrapper, clear the
// input or submit its own text. One place for the rule: message notices, the inbox poll, canvas, chat, schedules.
export const PANE_UNSAFE = /[\x00-\x1f\x7f-\x9f]/g

/**
 * One line, no control characters: whitespace runs become one space, the rest is dropped.
 * @param {string} text
 * @returns {string}
 */
export function paneSafeLine(text) {
  return String(text).replace(/\s+/g, ' ').replace(PANE_UNSAFE, '')
}

/**
 * Multi-line text (chat, a scheduled prompt): line breaks stay as \n, a tab becomes spaces, other controls go.
 * @param {string} text
 * @returns {string}
 */
export function paneSafeText(text) {
  return String(text).replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '')
}
