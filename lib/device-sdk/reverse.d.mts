import { EventEmitter } from "node:events";
import { Server } from "node:http";
import type { Identity, Packet } from "./index.mjs";
/** S012: why a streamed talk ended. completed and stopped are heard; revoked and hardware_unavailable are discarded */
export type TalkEnd = "completed" | "stopped" | "revoked" | "hardware_unavailable";
/** S013: what started a talk, the device's claim (not proof). Missing means "follow_up" */
export type TalkOpener = "wake_phrase" | "talk_button" | "follow_up";
export const TALK_OPENERS: readonly TalkOpener[];
/**
 * S012: one talk as it streams from a device. Iterate it for 16 kHz mono s16le PCM as it arrives (Buffer slices of
 * one or more frames, views of one buffer for the whole talk); each iteration starts from the beginning, so a host
 * can feed a streaming speech to text and still read the clip. Iteration ends at the device's end ("completed" or "stopped"). A talk that is revoked or
 * breaks (dropped connection, broken rule, failed microphone) aborts `signal`, makes iteration throw and rejects
 * `ended`; its error has `reason` ("revoked", "hardware_unavailable" or "disconnected"). Never deliver its text.
 */
export class Talk implements AsyncIterable<Buffer> {
  readonly id: string;
  readonly format: string;
  /** The device's public key */
  readonly device: string;
  /** S013: what started the talk, when the device said; absent means "follow_up" */
  readonly openedBy?: TalkOpener;
  readonly signal: AbortSignal;
  /** The whole talk at its end: the PCM and the same as a WAV, for batch speech to text or a voice match */
  readonly ended: Promise<{ reason: "completed" | "stopped"; pcm: Buffer; wav: Buffer }>;
  /** PCM bytes received so far */
  readonly bytes: number;
  /** Asks the device to stop recording (media.stop), for example when speech to text ended the turn. Ignored once ended. */
  stop(): void;
  [Symbol.asyncIterator](): AsyncIterator<Buffer>;
}
/** The device side of a streamed talk, from DeviceConnection.talk() */
export interface TalkSender extends EventEmitter {
  readonly id: string;
  /** The controller's ack of audio.start; frames may go before it */
  readonly accepted: Promise<void>;
  readonly ended: boolean;
  /** 2 to 3,200 bytes (an even number) of 16 kHz mono s16le PCM; 3,200 bytes is 100 ms */
  frame(pcm: Uint8Array): void;
  end(reason?: TalkEnd): void;
  on(event: "stop" | "close", listener: () => void): this;
}
/**
 * S014: the controller's side of one playback stream (Controller.playStream). write() takes 16 kHz mono s16le PCM as
 * it is made, any length (an odd last byte waits for the next write), and sends frames of at most 8,000 bytes; it
 * returns false once the device answered or the connection closed, and throws past 256,000 bytes or after end().
 */
export class Playback {
  readonly id: string;
  readonly forwarded: boolean;
  readonly closed: boolean;
  /** PCM bytes sent or queued */
  readonly bytes: number;
  /** From Controller.playStream: the device's answer when the stream played or stopped */
  result?: Promise<{ played: boolean }>;
  write(pcm: Uint8Array): boolean;
  /** "completed": no more audio. "stopped": silence now, and earlier pending streams end too */
  end(reason?: "completed" | "stopped"): boolean;
  stop(): boolean;
  close(): void;
}
/** S014: the device's side of one playback stream (DeviceConnection.playback) */
export class PlaybackReceiver implements AsyncIterable<Buffer> {
  readonly id: string;
  readonly done: boolean;
  /** "completed" or "stopped"; rejects when the connection drops */
  readonly ended: Promise<"completed" | "stopped">;
  /** The app answered early (a person talked): later frames are ignored */
  close(): void;
  [Symbol.asyncIterator](): AsyncIterator<Buffer>;
}
/** S012 limits the hub enforces (bytes and milliseconds) */
export const TALK_LIMITS: { maxBytes: number; frameBytes: number; leadMs: number; maxMs: number; bytesPerSecond: number };
/** A 16 kHz mono 16-bit WAV of these PCM bytes */
export function pcmWav(pcm: Buffer): Buffer;
export class ReverseHub extends EventEmitter {
  constructor(options: {
    identity?: Identity;
    getIdentity?: (key: string) => Identity | undefined;
    getDevices: () => Record<string, { agent: string }>;
    onUsed?: (key: string, event: unknown) => void | Promise<void>;
    onInput?: (
      key: string,
      text: string,
      from: { via?: string },
    ) => void | Promise<void>;
    onAudio?: (key: string, wav: Buffer, from: { openedBy?: TalkOpener }) => void | Promise<void>;
    /** S012: a streamed talk, called at its audio.start; the hub emits "talk" too, and "talkFailed" when this throws */
    onTalk?: (key: string, talk: Talk) => void | Promise<void>;
    onProposal?: (
      key: string,
      event: Record<string, unknown>,
    ) => void | Promise<void>;
    heartbeatMs?: number;
    silentMs?: number;
    /** Which source addresses count as a home network (default: private IPv4 ranges) */
    isHome?: (address: string | undefined) => boolean;
  });
  server: Server;
  connections: ReadonlyMap<string, unknown>;
  /** S014: the writer for the speaker.stream call about to be sent with this id; frames wait until it is forwarded */
  playback(key: string, id: string): Playback;
  close(): Promise<void>;
}
export class DeviceConnection extends EventEmitter {
  constructor(options: {
    origin: string;
    identity: Identity;
    getPeer: () => { key: string; assignedAgent: string };
    adapter: (
      method: "challenge" | "request",
      body: Packet | undefined,
      signal: AbortSignal,
    ) => Promise<{ status: number; body: unknown }>;
    retryMinMs?: number;
    retryMaxMs?: number;
    /** S003: connect to /v1/secure, encrypted; may use a home network address; never falls back to /v1/connect */
    secure?: boolean;
  });
  connected: boolean;
  ready: Promise<void>;
  done: Promise<void>;
  used(): Promise<void>;
  /** `via`: the voice assistant that relayed the words, such as "siri" */
  input(text: string, options?: { via?: string }): Promise<void>;
  /** What a person said, as one WAV `audio` event */
  audio(wav: Uint8Array, options?: { openedBy?: TalkOpener }): Promise<void>;
  /** S012: the talk format the controller turned on for this connection, or null */
  readonly talkFormat: string | null;
  /** S012: the device app calls this when it answers audio.stream (null when turned off). /v1/secure only. */
  setTalkFormat(format: string | null): void;
  /** S012: opens a streamed talk (signed audio.start). Throws when streaming is off, a talk is open, or no event can go now. */
  talk(options?: { openedBy?: TalkOpener }): TalkSender;
  /**
   * S014: the device app calls this when it accepts a speaker.stream call, with the call's signed id, before its
   * adapter's first await (frames follow the call at once). One stream receives at a time; /v1/secure only.
   */
  playback(id: string): PlaybackReceiver;
  finishProposal(receipt: Record<string, unknown>): Promise<void>;
  stop(): Promise<void>;
}
export function boundedJson(
  response: Response,
  limit?: number,
): Promise<unknown>;
/** A private (home network) IPv4 address: 10/8, 172.16/12 or 192.168/16 */
export function homeAddress(address: string | undefined): boolean;
/** A controller origin for an encrypted connection: loopback, Tailscale or a home network IPv4 address */
export function secureOrigin(value: string): string;

