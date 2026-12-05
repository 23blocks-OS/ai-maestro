// S011: what a device is (`about`), proof that it is genuine (`genuine`, a maker-signed batch key) and the serial
// number its owner chose to share (`serial`). All optional: a device without them works as before.
import { seal, open, publicKey } from "./index.mjs";

const TEXT = /^[^\u0000-\u001f\u007f]{1,64}$/;
const text = (v) => typeof v === "string" && TEXT.test(v);
const MAX_GENUINE = 2048;
const MAX_STATEMENT_DAYS = 3650;

/** `about` from a registration, or null when it is missing or malformed (the field is ignored, never the device). */
export function checkAbout(about) {
  if (!about || typeof about !== "object" || Array.isArray(about)) return null;
  const keys = Object.keys(about);
  if (keys.some((k) => !["maker", "model", "hardware", "firmware"].includes(k))) return null;
  if (!text(about.maker) || !text(about.model)) return null;
  for (const k of ["hardware", "firmware"]) if (k in about && !text(about[k])) return null;
  return { maker: about.maker, model: about.model, ...(about.hardware && { hardware: about.hardware }), ...(about.firmware && { firmware: about.firmware }) };
}

/** `serial` from a registration, or null. */
export const checkSerial = (serial) => (text(serial) ? serial : null);

/** For a maker: the statement for one batch, signed with the maker's root key. `notAfter` is an ISO 8601 date. */
export function makerBatch(rootSecret, { maker, model, batchKey, notAfter }) {
  if (!text(maker) || !text(model)) throw new Error("Invalid maker or model");
  publicKey(batchKey);
  if (Number.isNaN(Date.parse(notAfter))) throw new Error("Invalid notAfter");
  return seal({ type: "maker.batch", version: 1, maker, model, batchKey, notAfter }, rootSecret);
}

/** For a device: the proof, signed with its batch key, bound to this device key, controller and one-use challenge. */
export function genuineProof(batchSecret, { deviceKey, controllerKey, challenge }) {
  return seal({ type: "genuine", version: 1, deviceKey, controllerKey, challenge }, batchSecret);
}

/**
 * For a controller: checks `genuine` in a registration. `makers` are the trusted makers ({ name, key }, set by the
 * operator); `revoked` the revoked batch keys. Never throws: the answer is { state: "genuine", maker, model } or
 * { state: "says" | "not-verified", reason }.
 */
export function verifyGenuine(genuine, { deviceKey, controllerKey, challenge, about, makers = [], revoked = [], now = Date.now() }) {
  if (!genuine) return { state: "says", reason: "no proof" };
  const no = (reason) => ({ state: "not-verified", reason });
  try {
    if (JSON.stringify(genuine).length > MAX_GENUINE) return no("proof too large");
    let statement = null;
    for (const m of makers) {
      try { statement = open(genuine.statement, m.key); break; } catch { /* the next maker */ }
    }
    if (!statement) return no("no trusted maker signed it");
    if (statement.type !== "maker.batch" || statement.version !== 1) return no("not a batch statement");
    const until = Date.parse(statement.notAfter);
    if (Number.isNaN(until) || until < now) return no("batch expired");
    if (until > now + MAX_STATEMENT_DAYS * 86400000) return no("batch valid too long");
    if (revoked.includes(statement.batchKey)) return no("batch revoked");
    const proof = open(genuine.proof, statement.batchKey);
    if (proof.type !== "genuine" || proof.version !== 1) return no("not a proof");
    if (proof.deviceKey !== deviceKey || proof.controllerKey !== controllerKey || proof.challenge !== challenge)
      return no("proof for another device, controller or request");
    if (!about || about.maker !== statement.maker || about.model !== statement.model)
      return no("device says another maker or model");
    return { state: "genuine", maker: statement.maker, model: statement.model };
  } catch {
    return no("bad signature");
  }
}
