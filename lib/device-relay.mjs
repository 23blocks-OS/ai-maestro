/**
 * A voice assistant such as Siri relayed the person's words (ADP input `via`). It reads only the agent's first reply
 * aloud and then the link closes, so the agent has to know. `via` is the device's claim: it changes the wording only.
 */
/** @param {string | undefined} via @returns {string} empty when no assistant relayed the words */
export function relayNote(via) {
  if (!via || !/^[a-z][a-z0-9-]{0,31}$/.test(via)) return ''
  const name = via === 'siri' ? 'Siri' : via.replace(/-/g, ' ').replace(/^./, c => c.toUpperCase())
  return `It came through ${name}, which reads your first reply aloud and then ends the conversation: answer in one or two short spoken sentences, with no markdown or lists. Put anything longer in your chat.`
}

/**
 * #78: the host's voice match, in words the agent repeats correctly. No score: the agent read "66% match" as "two
 * thirds sure", while 0.66 is a clear match (0.5 is the line). It never verifies anyone on its own; it confirms the
 * device's person, or, naming someone else, takes the verification away.
 * @param {{ id?: string, name: string, confidence: number } | undefined} speaker
 * @param {{ personId: string, name: string }} [marked] the person the operator marked the device as
 * @returns {string} empty when there was no match
 */
export function voiceNote(speaker, marked) {
  if (!speaker) return ''
  if (marked && speaker.id === marked.personId) return `The voice also matches ${marked.name}'s voiceprint.`
  if (marked) return `The voice matches ${speaker.name}'s voiceprint, not ${marked.name}'s, the person this device is marked as: treat the speaker as not verified.`
  return `The voice matches ${speaker.name}'s voiceprint. A voice match alone is not proof: treat the speaker as not verified.`
}
