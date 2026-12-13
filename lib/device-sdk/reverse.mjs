import { voiceBytes, TALK_FORMAT, PLAYBACK_LIMITS } from "./capabilities.mjs";
import http from "node:http";
import { validateChange } from "./changes.mjs";
import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket, { WebSocketServer } from "ws";
import { secureAccept, secureFinish, secureHello } from "./secure.mjs";
import {
  nonce,
  open,
  seal,
  privateOrigin,
  publicKey,
  agentAddress,
} from "./index.mjs";

const MAX_PACKET = 2200000;
const hex = (value) =>
  typeof value === "string" && /^[a-f0-9]{48}$/.test(value);
const validVia = (value) =>
  typeof value === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(value);
/** S013: what started a talk. A device claim; missing means follow_up */
export const TALK_OPENERS = ["wake_phrase", "talk_button", "follow_up"];
function send(socket, value) {
  if (
    socket.readyState !== WebSocket.OPEN ||
    socket.bufferedAmount > MAX_PACKET
  )
    throw new Error("Connection unavailable");
  const body = JSON.stringify(value);
  if (Buffer.byteLength(body) > MAX_PACKET) throw new Error("Packet too large");
  // S003: after the key exchange every message is one encrypted binary message
  socket.send(socket.adpChannel ? socket.adpChannel.seal(body) : body);
}
/** A received message as JSON: decrypted on an encrypted connection, where a plain message is refused */
function receive(socket, bytes, isBinary) {
  return JSON.parse(socket.adpChannel ? socket.adpChannel.open(bytes, isBinary) : bytes.toString());
}
/** Private (home network) IPv4 addresses (protocol/reverse.md, Home network connections) */
export function homeAddress(address) {
  const ip = String(address || "").replace(/^::ffff:/, "");
  const m = ip.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
/** A controller origin for an encrypted connection: loopback, Tailscale or a home network IPv4 address, or an
 * HTTPS name for a relay (S006: TLS carries it, S003 inside is the trust) */
export function secureOrigin(value) {
  const url = new URL(value);
  if (url.protocol === "https:" && !/^[\d.]+$|^\[/.test(url.hostname)) {
    if (url.username || url.password || url.href !== url.origin + "/") throw new Error("Use an HTTPS origin with no path");
    return url.origin;
  }
  if (!homeAddress(url.hostname)) return privateOrigin(value);
  if (url.protocol !== "http:" || url.username || url.password || url.href !== url.origin + "/")
    throw new Error("Use a loopback, Tailscale or home network IPv4 HTTP origin");
  return url.origin;
}
// S012 streamed talk: limits the hub enforces, and the reasons a stream ends with
// Exported so tests can shorten them
export const TALK_LIMITS = { maxBytes: 640000, frameBytes: 3200, leadMs: 2000, maxMs: 25000, bytesPerSecond: 32000 };
const TALK_ENDS = ["completed", "stopped", "revoked", "hardware_unavailable"];
// A device closes when more than 2 s of PCM wait to be sent; as base64 inside JSON that is about 90 KB
const TALK_BACKLOG = 90000;
/** A 16 kHz mono 16-bit WAV of these PCM bytes, the shape of a whole-clip `audio` event */
export function pcmWav(pcm) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "latin1");
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVEfmt ", 8, "latin1");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36, "latin1");
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
/**
 * S012: one talk as it streams in. Iterate it for the PCM as it arrives, in slices of one or more frames (any
 * number of readers, each from the start); `ended` gives the whole clip at the end. A talk the device revoked, or that broke (a dropped
 * connection, a broken rule, a failed microphone), aborts `signal`, makes iteration throw and rejects `ended`.
 */
export class Talk {
  // One buffer for the whole talk, filled in order and never rewritten: readers get slices of it
  #pcm = Buffer.allocUnsafe(TALK_LIMITS.maxBytes);
  #length = 0;
  #waiting = null;  // a promise only while a reader waits
  #done = false;
  #error = null;
  #abort = new AbortController();
  #resolve;
  #reject;
  #stop;
  constructor({ id, format, device, openedBy, stop }) {
    Object.assign(this, { id, format, device, ...(openedBy ? { openedBy } : {}) });
    this.#stop = stop;
    this.signal = this.#abort.signal;
    this.ended = new Promise((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
    });
    this.ended.catch(() => {});
  }
  /** PCM bytes received so far */
  get bytes() {
    return this.#length;
  }
  #wake() {
    this.#waiting?.resolve();
    this.#waiting = null;
  }
  push(pcm) {
    // The hub checks the talk's total first, so this always fits
    pcm.copy(this.#pcm, this.#length);
    this.#length += pcm.length;
    this.#wake();
  }
  finish(reason) {
    this.#done = true;
    const pcm = this.#pcm.subarray(0, this.#length);
    this.#resolve({ reason, pcm, wav: pcmWav(pcm) });
    this.#wake();
  }
  discard(reason) {
    if (this.#done) return;
    this.#done = true;
    this.#error = Object.assign(new Error("Talk discarded: " + reason), { reason });
    this.#abort.abort(this.#error);
    this.#reject(this.#error);
    this.#wake();
  }
  /** Asks the device to stop recording (media.stop); it answers with media.end "stopped". Ignored once ended. */
  stop() {
    if (!this.#done) this.#stop();
  }
  async *[Symbol.asyncIterator]() {
    for (let at = 0; ; ) {
      if (this.#error) throw this.#error;
      if (at < this.#length) {
        const end = this.#length;
        yield this.#pcm.subarray(at, end);  // what arrived since the last read: one frame or several
        at = end;
      } else if (this.#done) return;
      else await (this.#waiting ??= Promise.withResolvers()).promise;
    }
  }
}
/**
 * S014: the controller's side of one playback stream. write() takes PCM as it comes (any length; an odd last byte waits
 * for the next write) and sends it as frames of at most 8,000 bytes; end() or stop() once. Frames wait until the hub has
 * forwarded the call, so they reach the device after it. write() returns false once the device answered the call (it
 * played, stopped or refused) or the connection closed: stop feeding it.
 */
export class Playback {
  #send;
  #onClose;
  #queue = [];
  #carry = null;
  #sequence = 0;
  #ended = false;
  forwarded = false;
  closed = false;
  bytes = 0;
  constructor(id, send, onClose = () => {}) {
    this.id = id;
    this.#send = send;
    this.#onClose = onClose;
  }
  #out(message) {
    if (this.closed) return false;
    if (!this.forwarded) {
      this.#queue.push(message);
      return true;
    }
    try {
      this.#send(message);
    } catch {
      this.close(); // the connection went before its close event: the stream is over, not an error to the caller
      return false;
    }
    return true;
  }
  /** The hub forwarded the call: what waited goes now, in order */
  flush() {
    this.forwarded = true;
    for (const message of this.#queue.splice(0)) this.#send(message);
  }
  write(pcm) {
    if (this.#ended) throw new Error("The playback stream has ended");
    let bytes = Buffer.from(pcm);
    if (this.#carry) bytes = Buffer.concat([this.#carry, bytes]);
    const even = bytes.length - (bytes.length % 2);
    if (this.bytes + even > PLAYBACK_LIMITS.maxBytes) throw new Error("A playback stream holds at most 256,000 bytes: end it and open the next");
    this.#carry = bytes.length % 2 ? bytes.subarray(bytes.length - 1) : null;
    for (let at = 0; at < even && !this.closed; at += PLAYBACK_LIMITS.frameBytes) {
      const frame = bytes.subarray(at, Math.min(even, at + PLAYBACK_LIMITS.frameBytes));
      this.bytes += frame.length;
      this.#out({ type: "media.frame", id: this.id, kind: "speaker", sequence: this.#sequence++, data: frame.toString("base64") });
    }
    return !this.closed;
  }
  /** No more audio ("completed": the device plays what it has), or silence now ("stopped") */
  end(reason = "completed") {
    if (this.#ended) return !this.closed;
    if (!["completed", "stopped"].includes(reason)) throw new Error("A playback stream ends completed or stopped");
    this.#ended = true;
    return this.#out({ type: "media.end", id: this.id, kind: "speaker", sequence: this.#sequence, reason });
  }
  stop() {
    return this.end("stopped");
  }
  /** Forget it: the call was answered or failed */
  close() {
    this.closed = true;
    this.#queue.length = 0;
    this.#onClose();
  }
}
/**
 * S014: the device's side of one playback stream, from DeviceConnection.playback(id). Iterate it for the PCM as it
 * arrives; `ended` resolves with "completed" or "stopped", and rejects when the connection drops.
 */
export class PlaybackReceiver {
  #chunks = [];
  #waiting = null;
  #done = false;
  #error = null;
  #resolve;
  #reject;
  sequence = 0;
  bytes = 0;
  constructor(id) {
    this.id = id;
    this.ended = new Promise((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
    });
    this.ended.catch(() => {});
  }
  get done() {
    return this.#done;
  }
  #wake() {
    this.#waiting?.resolve();
    this.#waiting = null;
  }
  push(pcm) {
    this.#chunks.push(pcm);
    this.#wake();
  }
  finish(reason) {
    if (this.#done) return;
    this.#done = true;
    this.#resolve(reason);
    this.#wake();
  }
  fail(error) {
    if (this.#done) return;
    this.#done = true;
    this.#error = error;
    this.#reject(error);
    this.#wake();
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      if (this.#chunks.length) yield this.#chunks.shift();
      else if (this.#error) throw this.#error;
      else if (this.#done) return;
      else await (this.#waiting ??= Promise.withResolvers()).promise;
    }
  }
}
// A plain connection from a home network carries only what is safe to read (reverse.md)
const HOME_CAPABILITIES = ["device.health", "display.text"];
export async function boundedJson(response, limit = MAX_PACKET) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error("Response too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}
// Device pins come only from operator configuration, never from a peer's packet.
// protocol/reverse.md, Refusals. Anything else is temporary.
export const FINAL_REFUSALS = ["unknown_device", "not_owner", "revoked", "unsupported_version"];
const REFUSAL_HEADER = "X-ADP-Refusal";
const REFUSAL_CLOSE = 4003;

export class ReverseHub extends EventEmitter {
  constructor({
    identity,
    getIdentity = () => identity,
    getDevices,
    onUsed = () => {},
    onInput = () => {},
    onAudio = () => {},
    // S012: a talk streamed from a device that the controller turned audio.stream on for
    onTalk = () => {},
    onProposal = () => {},
    heartbeatMs = 10000,
    silentMs = 30000,
    // Which source addresses count as a home network; replaceable for tests on one computer
    isHome = homeAddress,
    // S006: this hub is the listener a public relay (a tunnel) connects to. Only /v1/secure, and the relay's
    // address (usually loopback) never counts for anything.
    relay = false,
  }) {
    super();
    Object.assign(this, {
      relay,
      isHome,
      getIdentity,
      getDevices,
      onUsed,
      onInput,
      onAudio,
      onTalk,
      onProposal,
    });
    this.connections = new Map();
    // S014: playback streams the controller opened, by the id of their speaker.stream call
    this.playbacks = new Map();
    this.server = http.createServer(
      { requestTimeout: 12000, headersTimeout: 10000, maxHeaderSize: 8192 },
      (req, res) => this.http(req, res),
    );
    this.server.maxConnections = 64;
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_PACKET,
      perMessageDeflate: false,
    });
    this.server.on("upgrade", (req, socket, head) => {
      const [, path, key] = req.url?.match(/^\/v1\/(connect|secure)\/([A-Za-z0-9_-]{43})$/) ?? [];
      if (!key) {
        socket.destroy();
        return;
      }
      // Keeps out web pages, whose Origin is their site. Phone socket libraries always send the hub's own origin and
      // cannot remove it. Compared with the address in use, not the Host header, which a page's domain can control.
      const { origin } = req.headers;
      if (origin && origin !== `http://${socket.localAddress}:${socket.localPort}`) {
        this.emit("refused", { key, reason: "origin" });
        socket.destroy();
        return;
      }
      const refuse = (status, reason) => {
        this.emit("refused", { key, reason });
        socket.end(
          `HTTP/1.1 ${status} Refused\r\n${REFUSAL_HEADER}: ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
        );
      };
      if (this.relay && path !== "secure") return refuse(403, "secure_only");
      if (!this.getDevices()[key]) return refuse(403, "unknown_device");
      if (this.wss.clients.size >= 64) return refuse(503, "busy");
      // Decided by the address the connection came from, never by what the device claims
      const secure = path === "secure";
      const home = !this.relay && this.isHome(socket.remoteAddress);
      this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws, key, { secure, home }));
    });
    this.timer = setInterval(() => {
      for (const ws of this.wss.clients) {
        if (ws.deviceKey && !this.getDevices()[ws.deviceKey]) {
          this.emit("refused", { key: ws.deviceKey, reason: "revoked" });
          ws.close(REFUSAL_CLOSE, "revoked");
        } else if (Date.now() - ws.lastPong > silentMs) ws.terminate();
        else if (ws.readyState === WebSocket.OPEN) ws.ping();
      }
    }, heartbeatMs);
  }
  accept(ws, key, { secure = false, home = false } = {}) {
    ws.lastPong = Date.now();
    // Only a plain connection from a home network is limited; an encrypted one is not (S003)
    ws.adpLimited = home && !secure;
    ws.adpSecure = secure;
    // S012: the talk format the device agreed to stream on this connection, and the one open stream
    ws.adpTalkFormat = null;
    let stream = null;
    ws.on("pong", () => {
      ws.lastPong = Date.now();
    });
    const connectionAgent = this.getDevices()[key]?.agent;
    const identity = this.getIdentity(key);
    if (!identity) {
      ws.terminate();
      return;
    }
    const challenge = nonce();
    let authenticated = false,
      eventChallenge,
      lastUsed = 0,
      eventWindow = 0,
      eventCount = 0;
    const pending = new Map();
    const timeout = setTimeout(() => ws.terminate(), 5000);
    const issueEventChallenge = () => {
      eventChallenge = nonce();
      send(ws, { type: "event.challenge", challenge: eventChallenge });
    };
    ws.forward = async (method, body, signal) => {
      let command;
      if (method === "request") {
        try {
          command = open(body, identity.key);
        } catch {
          throw new Error("Invalid request");
        }
      }
      // A plain home network connection: only health and screen text (reverse.md)
      if (ws.adpLimited && command?.type === "invoke" && !HOME_CAPABILITIES.includes(command.capability))
        throw Object.assign(new Error("Not on a plain home network connection"), { code: "home_network_limited" });
      const talkSetting = command?.type === "invoke" && command.capability === "audio.stream";
      // S012: streamed talk only inside /v1/secure, decided by the path the connection came in on
      if (talkSetting && !secure) throw Object.assign(new Error("Streamed talk needs /v1/secure"), { code: "secure_only" });
      // S014: likewise streamed playback; its frames follow the call on this connection
      const playing = command?.type === "invoke" && command.capability === "speaker.stream";
      if (playing && !secure) throw Object.assign(new Error("Streamed playback needs /v1/secure"), { code: "secure_only" });
      const playback = playing ? this.playbacks.get(command.id) : undefined;
      if (playback && playback.key === key) {
        const call = rpc(method, body, signal);
        playback.ws = ws;
        try {
          playback.flush();
        } catch {
          ws.terminate();
        }
        // The device answered (played, stopped or refused) or the call failed: no more frames
        return call.finally(() => playback.close());
      }
      // Read as the answer arrives, before any later message: the device may open a talk right after it
      const watch = (result) => {
        if (!talkSetting || result.status !== 200) return;
        try {
          const answer = open(result.body, key);
          if (answer.type === "result" && answer.id === command.id && answer.ok === true)
            ws.adpTalkFormat =
              answer.value?.enabled === true && answer.value.format === TALK_FORMAT && command.args?.enabled === true
                ? TALK_FORMAT
                : null;
        } catch {}
      };
      // An answer that never came leaves streaming in an unknown state: start again on a new connection
      return rpc(method, body, signal, watch).catch((error) => {
        if (talkSetting) ws.terminate();
        throw error;
      });
    };
    const rpc = (method, body, signal, watch) =>
      new Promise((resolve, reject) => {
        if (!authenticated || pending.size >= 8 || signal?.aborted) {
          reject(new Error("Device unavailable or busy"));
          return;
        }
        const id = nonce();
        const cancel = () => {
          if (!pending.has(id)) return;
          pending.get(id).finish(new Error("Request cancelled"));
          try {
            send(ws, { type: "cancel", id });
          } catch {}
        };
        const timer = setTimeout(cancel, 15000);
        const finish = (error, value) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
          pending.delete(id);
          error ? reject(error) : resolve(value);
        };
        pending.set(id, { finish, watch });
        signal?.addEventListener("abort", cancel, { once: true });
        try {
          send(ws, { type: "rpc", id, method, body });
        } catch (error) {
          finish(error);
        }
      });
    // S012: a frame or the end of the open stream; anything out of order or over a limit closes the connection
    const talkMessage = (message) => {
      const frame = message.type === "media.frame";
      const fields = ["type", "id", "kind", "sequence", frame ? "data" : "reason"];
      if (
        !stream ||
        Object.keys(message).length !== fields.length ||
        fields.some((k) => !Object.hasOwn(message, k)) ||
        message.id !== stream.talk.id ||
        message.kind !== "microphone" ||
        message.sequence !== stream.sequence
      )
        throw new Error("Invalid talk message");
      if (!frame) {
        if (!TALK_ENDS.includes(message.reason)) throw new Error("Invalid talk end");
        const { talk, timer } = stream;
        clearTimeout(timer);
        stream = null;
        // revoked or a failed microphone: the controller discards the talk
        if (message.reason === "completed" || message.reason === "stopped") talk.finish(message.reason);
        else talk.discard(message.reason);
        return;
      }
      const pcm = typeof message.data === "string" ? Buffer.from(message.data, "base64") : Buffer.alloc(0);
      if (pcm.length < 2 || pcm.length > TALK_LIMITS.frameBytes || pcm.length % 2 || pcm.toString("base64") !== message.data)
        throw new Error("Invalid talk frame");
      stream.bytes += pcm.length;
      if (
        stream.bytes > TALK_LIMITS.maxBytes ||
        stream.bytes > ((Date.now() - stream.started + TALK_LIMITS.leadMs) / 1000) * TALK_LIMITS.bytesPerSecond
      )
        throw new Error("Talk over its limits");
      stream.sequence++;
      stream.talk.push(pcm);
    };
    let keyExchange = null;
    ws.on("message", async (bytes, isBinary) => {
      try {
        // S003, step 3: the device's signed accept; then the plain profile starts inside the encrypted connection
        if (keyExchange) {
          if (isBinary) throw new Error("Expected the key exchange");
          const pin = this.getDevices()[key];
          if (!pin) throw new Error("Unpinned");
          try {
            ws.adpChannel = secureFinish(keyExchange, JSON.parse(bytes.toString()), {
              deviceKey: key,
              controllerKey: identity.key,
              assignedAgent: pin.agent,
            });
          } catch (error) {
            if (error.refusal) {
              this.emit("refused", { key, reason: error.refusal });
              ws.close(REFUSAL_CLOSE, error.refusal);
              return;
            }
            throw error;
          }
          keyExchange = null;
          send(ws, { type: "hello", challenge });
          return;
        }
        const message = receive(ws, bytes, isBinary);
        if (!authenticated) {
          const pin = this.getDevices()[key];
          if (!pin) throw new Error("Unpinned");
          const proof = open(message, key);
          if (proof.type === "connect" && proof.assignedAgent !== pin.agent) {
            this.emit("refused", { key, reason: "not_owner" });
            ws.close(REFUSAL_CLOSE, "not_owner");
            return;
          }
          if (
            proof.type !== "connect" ||
            proof.to !== identity.key ||
            proof.challenge !== challenge ||
            !hex(proof.id) ||
            !hex(proof.deviceChallenge) ||
            proof.assignedAgent !== pin.agent
          )
            throw new Error("Invalid handshake");
          authenticated = true;
          clearTimeout(timeout);
          ws.deviceKey = key;
          this.connections.get(key)?.terminate();
          this.connections.set(key, ws);
          send(
            ws,
            seal(
              {
                type: "connected",
                id: proof.id,
                challenge,
                to: key,
                deviceChallenge: proof.deviceChallenge,
              },
              identity.secret,
            ),
          );
          issueEventChallenge();
          this.emit("connected", key);
          return;
        }
        if (message.type === "rpc.result") {
          if (!hex(message.id) || !Number.isInteger(message.status))
            throw new Error("Invalid RPC result");
          const entry = pending.get(message.id),
            result = { status: message.status, body: message.body };
          entry?.watch?.(result);
          entry?.finish(null, result);
          return;
        }
        if (message.type === "media.frame" || message.type === "media.end") {
          talkMessage(message);
          return;
        }
        const event = open(message, key);
        if (
          !["device.used", "input", "audio", "audio.start", "proposal.result"].includes(event.type) ||
          event.to !== identity.key ||
          !hex(event.id) ||
          !eventChallenge ||
          event.challenge !== eventChallenge ||
          Object.keys(event).some(
            (k) =>
              ![
                "type",
                "to",
                "id",
                "challenge",
                "assignedAgent",
                ...(event.type === "input"
                  ? ["text", "via"]
                  : event.type === "audio"
                    ? ["data", "openedBy"]
                    : event.type === "audio.start"
                    ? ["format", "openedBy"]
                    : event.type === "proposal.result"
                    ? ["requestId", "change", "status", "revision", "owner"]
                    : []),
              ].includes(k),
          )
        )
          throw new Error("Invalid device event");
        // reverse.md, Home network connections: what a person says never crosses a plain home network
        if (ws.adpLimited && (event.type === "input" || event.type === "audio"))
          throw new Error("Not on a plain home network connection");
        // S012: one stream at a time, and only in the format the controller turned on for this connection
        if ((event.type === "audio" || event.type === "audio.start") && stream) throw new Error("A talk is already open");
        if (event.type === "audio.start" && (!secure || !ws.adpTalkFormat || event.format !== ws.adpTalkFormat))
          throw new Error("Streamed talk is off");
        if (event.openedBy !== undefined && !TALK_OPENERS.includes(event.openedBy))
          throw new Error("Invalid openedBy");
        eventChallenge = null;
        const pin =
          this.getDevices()[key] ??
          (event.type === "proposal.result"
            ? { agent: connectionAgent }
            : null);
        if (!pin || event.assignedAgent !== pin.agent)
          throw new Error("Owner changed");
        if (Date.now() - eventWindow >= 1000) {
          eventWindow = Date.now();
          eventCount = 0;
        }
        if (++eventCount > 4) throw new Error("Event rate exceeded");
        if (event.type === "proposal.result") {
          if (
            !hex(event.requestId) ||
            !["confirmed", "rejected"].includes(event.status) ||
            !(event.revision === null || typeof event.revision === "string") ||
            !(event.owner === null || typeof event.owner === "string")
          )
            throw new Error("Invalid proposal receipt");
          validateChange(event.change);
          await this.onProposal(key, event);
          this.emit("proposal", key, event);
        } else if (event.type === "input") {
          if (
            typeof event.text !== "string" ||
            !event.text.trim() ||
            Buffer.byteLength(event.text) > 4096 ||
            (event.via !== undefined && !validVia(event.via))
          )
            throw new Error("Invalid input");
          const from = event.via ? { via: event.via } : {};
          await this.onInput(key, event.text, from);
          this.emit("input", key, event.text, from);
        } else if (event.type === "audio.start") {
          let stopped = false;
          const talk = new Talk({
            id: event.id,
            format: event.format,
            device: key,
            openedBy: event.openedBy,
            stop: () => {
              if (stopped || stream?.talk !== talk) return;
              stopped = true;
              try {
                send(ws, { type: "media.stop", id: talk.id });
              } catch {}
            },
          });
          stream = {
            talk,
            sequence: 0,
            bytes: 0,
            started: Date.now(),
            timer: setTimeout(() => ws.terminate(), TALK_LIMITS.maxMs),
          };
          // Like a clip: acknowledged now, heard by the host while the frames arrive
          Promise.resolve()
            .then(() => this.onTalk(key, talk))
            .catch((error) => this.emit("talkFailed", key, error));
          this.emit("talk", key, talk);
        } else if (event.type === "audio") {
          const audio = voiceBytes(event.data);
          // Acknowledged now: the ack means accepted, and turning speech into text outlasts the device's wait
          Promise.resolve()
            .then(() => this.onAudio(key, audio, event.openedBy ? { openedBy: event.openedBy } : {}))
            .catch((error) => this.emit("audioFailed", key, error));
        } else if (Date.now() - lastUsed >= 1000) {
          lastUsed = Date.now();
          await this.onUsed(key, event);
          this.emit("used", key);
        }
        send(
          ws,
          seal(
            {
              type: "event.ack",
              id: event.id,
              challenge: event.challenge,
              to: key,
              accepted: true,
            },
            identity.secret,
          ),
        );
        issueEventChallenge();
      } catch {
        ws.terminate();
      }
    });
    ws.on("error", () => {});
    ws.on("close", () => {
      clearTimeout(timeout);
      for (const playback of [...this.playbacks.values()]) if (playback.ws === ws) playback.close();
      if (stream) {
        // A talk that broke is never heard (S012)
        clearTimeout(stream.timer);
        stream.talk.discard("disconnected");
        stream = null;
      }
      for (const entry of [...pending.values()])
        entry.finish(new Error("Device disconnected"));
      if (this.connections.get(key) === ws) {
        this.connections.delete(key);
        this.emit("disconnected", key);
      }
    });
    if (secure) {
      // S003, step 1: the signed key exchange comes first
      const { packet, state } = secureHello(identity.secret, key);
      keyExchange = state;
      send(ws, packet);
    } else send(ws, { type: "hello", challenge });
  }
  /**
   * S014: the controller's side of a playback stream for the speaker.stream call it is about to send with this `id`.
   * Frames wait until that call is forwarded. Use Controller.playStream, which sends the call.
   */
  playback(key, id) {
    if (!this.connections.get(key)?.adpSecure) throw new Error("Streamed playback needs the device connected on /v1/secure");
    if (!hex(id) || this.playbacks.has(id) || this.playbacks.size >= 64) throw new Error("Invalid or duplicate playback id");
    const playback = new Playback(id, (message) => send(playback.ws, message), () => this.playbacks.delete(id));
    playback.key = key;
    this.playbacks.set(id, playback);
    return playback;
  }
  async http(req, res) {
    const reply = (status, body) => {
      if (!res.destroyed)
        res
          .writeHead(status, {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          })
          .end(JSON.stringify(body));
    };
    const match = req.url?.match(
      /^\/v1\/devices\/([A-Za-z0-9_-]{43})\/(challenge|request)$/,
    );
    if (!match) return reply(404, { error: "unknown_route" });
    const [, key, kind] = match,
      ws = this.connections.get(key);
    if (!ws || !this.getDevices()[key])
      return reply(503, { error: "device_disconnected" });
    if (
      (kind === "challenge" && req.method !== "GET") ||
      (kind === "request" && req.method !== "POST")
    )
      return reply(405, { error: "method" });
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) abort.abort();
    });
    try {
      let body;
      if (kind === "request") {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > MAX_PACKET) return reply(413, { error: "too_large" });
          chunks.push(chunk);
        }
        body = JSON.parse(Buffer.concat(chunks));
        const command = open(body, this.getIdentity(key).key);
        if (
          command.to !== key ||
          !["discover", "invoke", "activity", "proposal"].includes(command.type)
        )
          return reply(400, { error: "unsupported_reverse_operation" });

      }
      const result = await ws.forward(kind, body, abort.signal);
      reply(result.status, result.body);
    } catch (error) {
      if (error?.code === "home_network_limited") reply(403, { error: "home_network_limited" });
      else if (error?.code === "secure_only") reply(403, { error: "secure_only" });
      else reply(503, { error: "device_unavailable" });
    }
  }
  async close() {
    clearInterval(this.timer);
    for (const socket of this.wss.clients) socket.terminate();
    await new Promise((resolve) => this.wss.close(resolve));
    await new Promise((resolve) => {
      this.server.close(resolve);
      this.server.closeAllConnections();
    });
  }
}

// The adapter dispatches only challenge/request; it never accepts a URL or shell command.
export class DeviceConnection extends EventEmitter {
  constructor({
    origin,
    identity,
    getPeer,
    adapter,
    retryMinMs = 1000,
    retryMaxMs = 30000,
    finalAttempts = 3,
    secure = false,
  }) {
    super();
    Object.assign(this, {
      finalAttempts,
      // S003: an encrypted connection may also go to a home network address; it never falls back to a plain one
      secure,
      origin: secure ? secureOrigin(origin) : privateOrigin(origin),
      identity,
      getPeer,
      adapter,
      retryMinMs,
      retryMaxMs,
    });
    this.owner = getPeer();
    publicKey(this.owner.key);
    agentAddress(this.owner.assignedAgent);
    this.abort = new AbortController();
    this.connected = false;
    this.talkFormat = null;  // S012: off until the controller turns it on for a connection
    this.ready = new Promise((resolve) => {
      this.resolveReady = resolve;
    });
    this.done = this.loop();
  }
  ownerMatches() {
    try {
      const p = this.getPeer();
      return (
        p.key === this.owner.key && p.assignedAgent === this.owner.assignedAgent
      );
    } catch {
      return false;
    }
  }
  async loop() {
    let backoff = this.retryMinMs;
    let refused = 0;
    while (!this.abort.signal.aborted && this.ownerMatches()) {
      this.refusal = null;
      await this.session();
      if (this.abort.signal.aborted || !this.ownerMatches()) break;
      // A few tries first: a device can connect just before its assignment is complete
      refused = FINAL_REFUSALS.includes(this.refusal) ? refused + 1 : 0;
      if (refused >= this.finalAttempts) {
        this.stopped = this.refusal;
        this.emit("stopped", this.refusal);
        break;
      }
      await delay(
        backoff + Math.floor((Math.random() * backoff) / 4),
        undefined,
        { signal: this.abort.signal },
      ).catch(() => {});
      backoff = Math.min(this.retryMaxMs, backoff * 2);
      if (this.wasConnected) backoff = this.retryMinMs;
    }
  }
  session() {
    return new Promise((resolve) => {
      const ws = new WebSocket(
        this.origin.replace(/^http(s?):/, "ws$1:") +
          (this.secure ? "/v1/secure/" : "/v1/connect/") +
          this.identity.key,
        {
          maxPayload: MAX_PACKET,
          perMessageDeflate: false,
          handshakeTimeout: 5000,
        },
      );
      this.socket = ws;
      this.wasConnected = false;
      ws.on("unexpected-response", (request, response) => {
        this.refusal = response.headers[REFUSAL_HEADER.toLowerCase()] ?? null;
        request.destroy();
        ws.terminate();
      });
      ws.on("close", (code, reason) => {
        if (code === REFUSAL_CLOSE) this.refusal = reason.toString();
      });
      this.eventChallenge = null;
      let proof,
        deviceChallenge,
        authenticated = false,
        lastMessage = Date.now();
      const requests = new Map();
      const timeout = setTimeout(() => ws.terminate(), 5000);
      const ownerTimer = setInterval(() => {
        if (
          (!this.ownerMatches() && !this.finishingReceipt) ||
          Date.now() - lastMessage > 35000
        )
          ws.terminate();
      }, 100);
      const stop = () => ws.terminate();
      this.abort.signal.addEventListener("abort", stop, { once: true });
      ws.on("ping", () => {
        lastMessage = Date.now();
      });
      ws.on("error", () => {});
      ws.on("message", async (bytes, isBinary) => {
        lastMessage = Date.now();
        try {
          // S003, step 2: answer the controller's signed key exchange before anything else
          if (this.secure && !ws.adpChannel) {
            if (isBinary) throw new Error("Expected the key exchange");
            const { packet, channel } = secureAccept(JSON.parse(bytes.toString()), {
              controllerKey: this.owner.key,
              identity: this.identity,
              assignedAgent: this.owner.assignedAgent,
            });
            send(ws, packet);
            ws.adpChannel = channel;
            return;
          }
          const message = receive(ws, bytes, isBinary);
          if (!authenticated) {
            if (!proof) {
              if (message.type !== "hello" || !hex(message.challenge))
                throw new Error("Invalid challenge");
              deviceChallenge = nonce();
              proof = {
                type: "connect",
                id: nonce(),
                challenge: message.challenge,
                to: this.owner.key,
                deviceChallenge,
                assignedAgent: this.owner.assignedAgent,
              };
              send(ws, seal(proof, this.identity.secret));
              return;
            }
            const answer = open(message, this.owner.key);
            if (
              answer.type !== "connected" ||
              answer.id !== proof.id ||
              answer.challenge !== proof.challenge ||
              answer.deviceChallenge !== deviceChallenge ||
              answer.to !== this.identity.key
            )
              throw new Error("Invalid controller");
            authenticated = true;
            clearTimeout(timeout);
            this.connected = true;
            this.wasConnected = true;
            this.resolveReady();
            this.emit("connected");
            return;
          }
          if (message.body && message.signature) {
            const ack = open(message, this.owner.key),
              pending = this.pendingEvent;
            if (ack.type !== "event.ack" || ack.to !== this.identity.key)
              throw new Error("Invalid event acknowledgement");
            if (
              pending &&
              ack.id === pending.id &&
              ack.challenge === pending.challenge
            ) {
              clearTimeout(pending.timer);
              this.pendingEvent = null;
              ack.accepted
                ? pending.resolve()
                : pending.reject(new Error("Input rejected"));
            }
            return;
          }
          if (message.type === "event.challenge" && hex(message.challenge)) {
            this.eventChallenge = message.challenge;
            return;
          }
          if (message.type === "cancel" && hex(message.id)) {
            requests.get(message.id)?.abort();
            return;
          }
          // S012: the controller wants no more audio; only for the open talk, otherwise ignored
          if (message.type === "media.stop" && hex(message.id)) {
            if (this.openTalk?.id === message.id) this.openTalk.emit("stop");
            return;
          }
          // S014: frames of the playback stream the app accepted; ones for a stream it already answered are ignored
          if ((message.type === "media.frame" || message.type === "media.end") && message.kind === "speaker") {
            this.playbackMessage(message);
            return;
          }
          if (
            message.type !== "rpc" ||
            !hex(message.id) ||
            !["challenge", "request"].includes(message.method) ||
            requests.has(message.id) ||
            requests.size >= 8
          )
            throw new Error("Invalid request");
          if (!this.ownerMatches()) {
            send(ws, {
              type: "rpc.result",
              id: message.id,
              status: 403,
              body: { error: "owner_changed" },
            });
            return;
          }
          const abort = new AbortController();
          requests.set(message.id, abort);
          try {
            const response = await this.adapter(
              message.method,
              message.body,
              abort.signal,
            );
            if (!abort.signal.aborted && this.ownerMatches())
              send(ws, { type: "rpc.result", id: message.id, ...response });
          } catch {
            if (!abort.signal.aborted && ws.readyState === WebSocket.OPEN)
              send(ws, {
                type: "rpc.result",
                id: message.id,
                status: 503,
                body: { error: "adapter_failed" },
              });
          } finally {
            requests.delete(message.id);
          }
        } catch {
          ws.terminate();
        }
      });
      ws.on("close", () => {
        clearInterval(ownerTimer);
        clearTimeout(timeout);
        this.abort.signal.removeEventListener("abort", stop);
        for (const abort of requests.values()) abort.abort();
        this.connected = false;
        this.eventChallenge = null;
        // S012: streaming is per connection, and a talk that broke is lost
        this.talkFormat = null;
        // S014: and so is a playback stream
        this.openPlayback?.fail(new Error("Controller disconnected"));
        this.openPlayback = null;
        if (this.openTalk) {
          this.openTalk.ended = true;
          this.openTalk.emit("close");
          this.openTalk = null;
        }
        if (this.pendingEvent) {
          clearTimeout(this.pendingEvent.timer);
          this.pendingEvent.reject(new Error("Controller disconnected"));
          this.pendingEvent = null;
        }
        this.emit("disconnected");
        resolve();
      });
    });
  }
  sendEvent(type, fields = {}, id = nonce()) {
    if (
      !this.connected ||
      !this.eventChallenge ||
      this.pendingEvent ||
      (!this.ownerMatches() && type !== "proposal.result")
    )
      return Promise.reject(new Error("Controller is disconnected or busy"));
    const challenge = this.eventChallenge;
    this.eventChallenge = null;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingEvent = null;
        reject(new Error("Event acknowledgement timed out"));
      }, 5000);
      this.pendingEvent = { id, challenge, resolve, reject, timer };
      try {
        send(
          this.socket,
          seal(
            {
              type,
              id,
              challenge,
              to: this.owner.key,
              assignedAgent: this.owner.assignedAgent,
              ...fields,
            },
            this.identity.secret,
          ),
        );
      } catch (error) {
        clearTimeout(timer);
        this.pendingEvent = null;
        reject(error);
      }
    });
  }
  used() {
    return this.sendEvent("device.used");
  }
  /** `via`: the voice assistant that relayed the words, such as "siri" */
  input(text, { via } = {}) {
    if (
      typeof text !== "string" ||
      !text.trim() ||
      Buffer.byteLength(text) > 4096
    )
      return Promise.reject(new Error("Input must contain 1–4096 UTF-8 bytes"));
    if (via !== undefined && !validVia(via))
      return Promise.reject(new Error("via must be a short lowercase name, such as siri"));
    return this.sendEvent("input", { text, ...(via ? { via } : {}) });
  }
  /**
   * What a person said, for the controller to turn into text. Held to talk: the person chose to send it.
   * `openedBy` (S013): "wake_phrase", "talk_button" or "follow_up".
   */
  async audio(wavBytes, { openedBy } = {}) {
    const data = Buffer.from(wavBytes).toString("base64");
    voiceBytes(data);
    if (openedBy !== undefined && !TALK_OPENERS.includes(openedBy)) throw new Error("Invalid openedBy");
    if (this.openTalk) throw new Error("A talk is streaming");
    return this.sendEvent("audio", { data, ...(openedBy ? { openedBy } : {}) });
  }
  /**
   * S012: the device app calls this when it answers audio.stream, with the format it agreed to (or null when the
   * controller turned streaming off). Lasts for this connection only; only on /v1/secure.
   */
  setTalkFormat(format) {
    if (format !== null && (!this.secure || format !== TALK_FORMAT)) throw new Error("Streamed talk needs /v1/secure and 16 kHz PCM");
    this.talkFormat = format;
  }
  /**
   * S012: opens a streamed talk with a signed audio.start, once the person has started to speak. Returns a sender at
   * once (frames may go before the controller's ack): frame(pcm) for 2 to 3,200 bytes of PCM, end(reason) once.
   * It emits "stop" when the controller sends media.stop (answer with end("stopped")) and "close" when the
   * connection drops (the talk is lost; never resend it).
   */
  talk({ openedBy } = {}) {
    if (openedBy !== undefined && !TALK_OPENERS.includes(openedBy)) throw new Error("Invalid openedBy");
    if (!this.talkFormat || this.openTalk) throw new Error("Streamed talk is off, or a talk is open");
    if (!this.connected || !this.eventChallenge || this.pendingEvent) throw new Error("Controller is disconnected or busy");
    const id = nonce(),
      socket = this.socket;
    const accepted = this.sendEvent("audio.start", { format: this.talkFormat, ...(openedBy ? { openedBy } : {}) }, id);
    accepted.catch(() => {});
    let sequence = 0;
    const talk = Object.assign(new EventEmitter(), {
      id,
      accepted,
      ended: false,
      frame: (pcm) => {
        const bytes = Buffer.from(pcm);
        if (talk.ended || bytes.length < 2 || bytes.length > 3200 || bytes.length % 2)
          throw new Error("A frame is 2 to 3,200 bytes of PCM, in an open talk");
        send(socket, { type: "media.frame", id, kind: "microphone", sequence: sequence++, data: bytes.toString("base64") });
        // More than 2 s of audio waiting to be sent: close, as a media sender does with a slow consumer
        if (socket.bufferedAmount > TALK_BACKLOG) socket.terminate();
      },
      end: (reason = "completed") => {
        if (talk.ended || !TALK_ENDS.includes(reason)) throw new Error("Invalid talk end");
        talk.ended = true;
        if (this.openTalk === talk) this.openTalk = null;
        send(socket, { type: "media.end", id, kind: "microphone", sequence, reason });
      },
    });
    this.openTalk = talk;
    return talk;
  }
  /**
   * S014: the device app calls this when it accepts a speaker.stream call, with the call's signed `id`. Only one stream
   * receives at a time. Call close() on it when the app answers early (a person talked): later frames are ignored.
   */
  /**
   * S014: the receiver for a speaker.stream call. Call it before the adapter's first await: frames that come before it
   * are ignored, and the next one then fails the sequence check and closes the connection. Throws while another
   * stream still receives; the adapter answers that call `denied`.
   */
  playback(id) {
    if (!this.secure || !hex(id)) throw new Error("Streamed playback needs /v1/secure and the call's id");
    if (this.openPlayback && !this.openPlayback.done) throw new Error("A playback stream is still receiving");
    const receiver = new PlaybackReceiver(id);
    receiver.close = () => {
      if (this.openPlayback === receiver) this.openPlayback = null;
      receiver.finish("stopped");
    };
    this.openPlayback = receiver;
    return receiver;
  }
  playbackMessage(message) {
    const frame = message.type === "media.frame";
    const fields = ["type", "id", "kind", "sequence", frame ? "data" : "reason"];
    if (Object.keys(message).length !== fields.length || fields.some((k) => !Object.hasOwn(message, k)) || !hex(message.id))
      throw new Error("Invalid playback message");
    const receiver = this.openPlayback;
    if (!receiver || receiver.id !== message.id) return;
    if (message.sequence !== receiver.sequence) throw new Error("Playback frames out of order");
    if (!frame) {
      if (!["completed", "stopped"].includes(message.reason)) throw new Error("Invalid playback end");
      this.openPlayback = null;
      receiver.finish(message.reason);
      return;
    }
    const pcm = typeof message.data === "string" ? Buffer.from(message.data, "base64") : Buffer.alloc(0);
    if (pcm.length < 2 || pcm.length > PLAYBACK_LIMITS.frameBytes || pcm.length % 2 || pcm.toString("base64") !== message.data)
      throw new Error("Invalid playback frame");
    if ((receiver.bytes += pcm.length) > PLAYBACK_LIMITS.maxBytes) throw new Error("Playback stream over its limit");
    receiver.sequence++;
    receiver.push(pcm);
  }
  async finishProposal(receipt) {
    if (!receipt || receipt.ownerKey !== this.owner.key || !this.connected)
      return;
    this.finishingReceipt = true;
    try {
      const deadline = Date.now() + 1000;
      while (
        (this.pendingEvent || !this.eventChallenge) &&
        Date.now() < deadline &&
        this.connected
      )
        await delay(10);
      await this.sendEvent("proposal.result", {
        requestId: receipt.id,
        change: receipt.change,
        status: receipt.status,
        revision: receipt.revision,
        owner: receipt.assignedAgent,
      });
    } finally {
      this.finishingReceipt = false;
      if (!this.ownerMatches()) this.socket?.terminate();
    }
  }
  async stop() {
    this.abort.abort();
    this.socket?.terminate();
    await this.done;
  }
}
