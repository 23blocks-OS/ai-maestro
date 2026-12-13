const object = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
export const EXPRESSIONS = Object.freeze([
  "neutral", "happy", "laughing", "excited", "love", "shy", "wink", "surprised",
  "curious", "confused", "skeptical", "sad", "scared", "angry", "sleepy", "bored",
]);
export const LOOKS = Object.freeze(["center", "left", "right", "up", "down"]);
export const TEXT_STYLES = Object.freeze(["fit", "ticker", "number"]);
/** S009: how what a face shows moves; none keeps it still */
export const ANIMATIONS = Object.freeze(["none", "pulse", "bounce", "fade", "shake", "float", "rise"]);
/** display.image as a screen without S010's durationMs and animation advertises it */
export const PLAIN_IMAGE = Object.freeze({
  activation: "active",
  args: Object.freeze(
    object({
      mime: { type: "string", enum: ["image/jpeg", "image/png"], maxLength: 16 },
      data: { type: "string", maxLength: 349528 },
    }),
  ),
});
/** display.text as a screen without S008 styles advertises it: text only, shown until the next call */
export const PLAIN_TEXT = Object.freeze({
  activation: "active",
  args: Object.freeze(object({ text: { type: "string", maxLength: 4096 } })),
});
/** S012: the one format a device streams a talk in: 16 kHz mono s16le PCM, the media extension's format string */
export const TALK_FORMAT = "audio/pcm;format=s16le;rate=16000;channels=1";
export const builtinCapabilities = Object.freeze({
  "device.health": { activation: "any", args: object({}) },
  // S012: the controller turns streamed talk on or off for this connection only (/v1/secure)
  "audio.stream": {
    activation: "any",
    args: {
      ...object({
        enabled: { type: "boolean" },
        format: { type: "string", enum: [TALK_FORMAT], maxLength: 64 },
      }),
      required: ["enabled"],
    },
  },
  "camera.snapshot": { activation: "active", args: object({}) },
  // S008: style and durationMs only for a device that lists them; a plain screen advertises PLAIN_TEXT
  "display.text": {
    activation: "active",
    args: {
      ...object({
        text: { type: "string", maxLength: 4096 },
        style: { type: "string", enum: TEXT_STYLES, maxLength: 8 },
        durationMs: { type: "integer", minimum: 0, maximum: 600000 },
        animation: { type: "string", enum: ANIMATIONS, maxLength: 8 },
      }),
      required: ["text"],
    },
  },
  // S010: durationMs and animation only for a face that lists them; a plain screen advertises PLAIN_IMAGE
  "display.image": {
    activation: "active",
    args: {
      ...object({
        mime: {
          type: "string",
          enum: ["image/jpeg", "image/png"],
          maxLength: 16,
        },
        data: { type: "string", maxLength: 349528 },
        durationMs: { type: "integer", minimum: 0, maximum: 600000 },
        animation: { type: "string", enum: ANIMATIONS, maxLength: 8 },
      }),
      required: ["mime", "data"],
    },
  },
  // S010: a short silent clip, MJPEG (baseline JPEG pictures one after another), at most 1 MiB decoded
  "display.video": {
    activation: "active",
    args: {
      ...object({
        mime: { type: "string", enum: ["video/x-motion-jpeg"], maxLength: 24 },
        data: { type: "string", maxLength: 1398104 },
        fps: { type: "integer", minimum: 1, maximum: 30 },
        loop: { type: "boolean" },
      }),
      required: ["mime", "data", "fps"],
    },
  },
  "speaker.say": {
    activation: "active",
    args: object({ text: { type: "string", maxLength: 500 } }),
  },
  // S014: answer audio as PCM frames inside /v1/secure; the device answers {played} when it played or stopped
  "speaker.stream": {
    activation: "active",
    args: object({ format: { type: "string", enum: [TALK_FORMAT], maxLength: 64 } }),
  },
  "speaker.play": {
    activation: "active",
    args: object({
      mime: { type: "string", enum: ["audio/wav"], maxLength: 16 },
      data: { type: "string", maxLength: 524288 },
    }),
  },
  // S005: Wi-Fi networks for a device that travels. The device never returns a password; an empty ssid is
  // refused by the device (the schema subset has no minimum length).
  "network.add": {
    activation: "any",
    args: object({
      ssid: { type: "string", maxLength: 32 },
      password: { type: "string", maxLength: 63 },
    }),
  },
  "network.remove": {
    activation: "any",
    args: object({ ssid: { type: "string", maxLength: 32 } }),
  },
  "network.list": { activation: "any", args: object({}) },
  // S007: an expression on the device's face. The device draws it; it advertises the names it can show
  "display.expression": {
    activation: "active",
    args: {
      ...object({
        expression: { type: "string", enum: EXPRESSIONS, maxLength: 16 },
        intensity: { type: "number", minimum: 0, maximum: 1 },
        durationMs: { type: "integer", minimum: 0, maximum: 600000 },
        look: { type: "string", enum: LOOKS, maxLength: 8 },
        icon: { type: "string", maxLength: 32 },
        animation: { type: "string", enum: ANIMATIONS, maxLength: 8 },
      }),
      required: ["expression"],
    },
  },
});
/**
 * S007: a device advertises the names it can show as the enum of `expression`; a name it did not advertise is refused.
 * A definition without a valid list leaves the check to the device.
 */
export function checkExpression(definition, args) {
  const names = definition?.args?.properties?.expression?.enum;
  if (
    Array.isArray(names) &&
    names.every((n) => EXPRESSIONS.includes(n)) &&
    !names.includes(args.expression)
  )
    throw new Error("Expression is not offered by the device");
  if (args.icon === undefined) return;
  if (!isIcon(args.icon)) throw new Error("Icon is not an emoji");
  // A device that lists no icons shows none; with no definition at all, the device decides
  const icons = definition?.args?.properties?.icon?.enum;
  if (definition && !(Array.isArray(icons) && icons.length <= MAX_ICONS && icons.includes(args.icon)))
    throw new Error("Icon is not offered by the device");
}
/**
 * S008: style and durationMs go only to a device whose display.text definition lists them, a style only from its
 * enum, and text no longer than its own bound. A number is digits with - . , : % and spaces. No definition: the
 * device decides.
 */
/**
 * S009: an animation goes only to a device whose definition lists it as the enum of animation. No definition: the
 * device decides.
 */
export function checkAnimation(definition, args) {
  if (args.animation === undefined || !definition) return;
  const offered = definition.args?.properties?.animation?.enum;
  if (!(Array.isArray(offered) && offered.includes(args.animation)))
    throw new Error("Animation is not offered by the device");
}
export function checkText(definition, args) {
  if (args.style === "number" && !/^(?=.*[0-9])[0-9 .,:%-]{1,12}$/.test(args.text))
    throw new Error("Number text must be digits with - . , : % or spaces, at most 12");
  const p = definition?.args?.properties;
  if (!p) return;
  for (const k of ["style", "durationMs"])
    if (args[k] !== undefined && !p[k]) throw new Error("Text " + k + " is not offered by the device");
  if (args.style !== undefined && !(Array.isArray(p.style.enum) && p.style.enum.includes(args.style)))
    throw new Error("Text style is not offered by the device");
  if (Number.isInteger(p.text?.maxLength) && Buffer.byteLength(args.text) > p.text.maxLength)
    throw new Error("Text is longer than the device shows");
}
/** S007: an icon is one Unicode emoji (an RGI emoji sequence, at most 32 UTF-8 bytes); a device lists at most 128 */
export const MAX_ICONS = 128;
export const isIcon = (v) => typeof v === "string" && Buffer.byteLength(v) <= 32 && /^\p{RGI_Emoji}$/v.test(v);
export function validateSchema(schema) {
  if (
    !schema ||
    schema.type !== "object" ||
    schema.additionalProperties !== false ||
    !schema.properties ||
    Array.isArray(schema.properties) ||
    Object.keys(schema.properties).length > 16 ||
    !Array.isArray(schema.required) ||
    schema.required.some((k) => !Object.hasOwn(schema.properties, k))
  )
    throw new Error("Invalid argument schema");
  if (
    Object.keys(schema).some(
      (k) =>
        !["type", "properties", "required", "additionalProperties"].includes(k),
    )
  )
    throw new Error("Unsupported schema field");
  for (const [key, p] of Object.entries(schema.properties)) {
    if (
      !/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(key) ||
      !p ||
      Object.keys(p).some(
        (k) => !["type", "maxLength", "enum", "minimum", "maximum"].includes(k),
      )
    )
      throw new Error("Invalid argument definition");
    if (!["string", "boolean", "integer", "number"].includes(p.type))
      throw new Error("Unsupported argument type");
    const allowed =
      p.type === "string"
        ? ["type", "maxLength", "enum"]
        : p.type === "boolean"
          ? ["type"]
          : ["type", "minimum", "maximum"];
    if (Object.keys(p).some((k) => !allowed.includes(k)))
      throw new Error("Invalid argument attributes");
    if (
      p.type === "string" &&
      (!Number.isInteger(p.maxLength) || p.maxLength < 1 || p.maxLength > 4096)
    )
      throw new Error("String bound required");
    if (
      ["number", "integer"].includes(p.type) &&
      (!Number.isFinite(p.minimum) ||
        !Number.isFinite(p.maximum) ||
        p.minimum > p.maximum)
    )
      throw new Error("Numeric bounds required");
    if (
      p.enum &&
      (!Array.isArray(p.enum) ||
        !p.enum.length ||
        p.enum.length > 32 ||
        p.enum.some(
          (v) => typeof v !== "string" || Buffer.byteLength(v) > p.maxLength,
        ))
    )
      throw new Error("Invalid enum");
  }
}
export function validateArguments(schema, args = {}) {
  if (
    !args ||
    typeof args !== "object" ||
    Array.isArray(args) ||
    Object.keys(args).some((k) => !Object.hasOwn(schema.properties, k)) ||
    schema.required.some((k) => !Object.hasOwn(args, k))
  )
    throw new Error("Invalid capability arguments");
  for (const [name, value] of Object.entries(args)) {
    const p = schema.properties[name];
    if (
      p.type === "string" &&
      (typeof value !== "string" ||
        Buffer.byteLength(value) > p.maxLength ||
        (p.enum && !p.enum.includes(value)))
    )
      throw new Error("Invalid string argument");
    if (p.type === "boolean" && typeof value !== "boolean")
      throw new Error("Invalid boolean argument");
    if (
      ["number", "integer"].includes(p.type) &&
      (typeof value !== "number" ||
        !Number.isFinite(value) ||
        (p.type === "integer" && !Number.isInteger(value)) ||
        value < p.minimum ||
        value > p.maximum)
    )
      throw new Error("Invalid numeric argument");
  }
  return args;
}
export function audioBytes(args) {
  const bytes = Buffer.from(args.data, "base64");
  if (
    bytes.length < 44 ||
    bytes.length > 393216 ||
    bytes.toString("base64") !== args.data ||
    bytes.toString("latin1", 0, 4) !== "RIFF" ||
    bytes.toString("latin1", 8, 12) !== "WAVE"
  )
    throw new Error("Invalid audio size or encoding");
  return bytes;
}
/** A person's held-to-talk recording, device to controller: 20 s of 16 kHz mono. */
export function voiceBytes(data) {
  const bytes = Buffer.from(String(data), "base64");
  if (
    bytes.length < 44 ||
    bytes.length > 655360 ||
    bytes.toString("base64") !== data ||
    bytes.toString("latin1", 0, 4) !== "RIFF" ||
    bytes.toString("latin1", 8, 12) !== "WAVE"
  )
    throw new Error("Invalid audio size or encoding");
  return bytes;
}
/** S014: limits of one playback stream, the same on the hub and the device */
export const PLAYBACK_LIMITS = Object.freeze({ frameBytes: 8000, maxBytes: 256000 });
/** S012: audio.stream turns streaming on only with a format */
export function checkTalkStream(args) {
  if (args.enabled && args.format === undefined) throw new Error("audio.stream needs a format to turn streaming on");
}
/** S010: durationMs goes only to a device whose display.image definition lists it. No definition: the device decides. */
export function checkImage(definition, args) {
  const p = definition?.args?.properties;
  if (p && args.durationMs !== undefined && !p.durationMs)
    throw new Error("Image durationMs is not offered by the device");
}
/**
 * S010: an MJPEG clip: exact base64 of at most 1 MiB, baseline JPEG pictures one after another (each from FFD8 to
 * FFD9), 1 to 900 of them. Returns the pictures' byte ranges.
 */
export function videoBytes(args) {
  const bytes = Buffer.from(args.data, "base64");
  if (!bytes.length || bytes.length > 1048576 || bytes.toString("base64") !== args.data)
    throw new Error("Invalid video size or encoding");
  const frames = [];
  for (let at = 0; at < bytes.length; ) {
    if (bytes[at] !== 255 || bytes[at + 1] !== 216) throw new Error("Invalid video format");
    let end = -1;
    for (let i = at + 2; i + 1 < bytes.length; i++) {
      if (bytes[i] !== 255) continue;
      const m = bytes[i + 1];
      if (m === 217) {
        end = i + 2;
        break;
      }
      if (m === 0 || m === 1 || m === 255 || (m >= 208 && m <= 215)) continue;  // stuffing, padding, restarts
      // Any other marker carries its length: skipping it keeps an FFD9 inside (a thumbnail) from ending the picture
      if (i + 3 < bytes.length) i += 1 + bytes.readUInt16BE(i + 2);
    }
    if (end < 0) throw new Error("Invalid video format");
    frames.push([at, end]);
    at = end;
  }
  if (frames.length > 900) throw new Error("Invalid video length");
  return { bytes, frames };
}
export function imageBytes(args) {
  const bytes = Buffer.from(args.data, "base64");
  if (
    !bytes.length ||
    bytes.length > 262144 ||
    bytes.toString("base64") !== args.data
  )
    throw new Error("Invalid image size or encoding");
  const png = bytes
    .subarray(0, 8)
    .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpeg =
    bytes[0] === 255 &&
    bytes[1] === 216 &&
    bytes.at(-2) === 255 &&
    bytes.at(-1) === 217;
  if (
    (args.mime === "image/png" && !png) ||
    (args.mime === "image/jpeg" && !jpeg)
  )
    throw new Error("Invalid image format");
  return bytes;
}
