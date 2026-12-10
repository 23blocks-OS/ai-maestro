// Text that someone other than the operator wrote (a message subject, a sender name, a canvas action) and that
// is typed into a pane with send-keys -l. C0 and C1 control characters would act as keys there (C-c, ESC, C-u,
// Enter), so a sender could cancel an echo wrapper, clear the input or submit its own text.
export const PANE_UNSAFE = /[\x00-\x1f\x7f-\x9f]/g

/** One line, no control characters: whitespace runs become one space, the rest is dropped. */
export function paneSafeLine(text: string): string {
  return String(text).replace(/\s+/g, ' ').replace(PANE_UNSAFE, '')
}
