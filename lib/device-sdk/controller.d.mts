import type { Identity, DeviceEndpoint } from "./index.mjs";
import type { ReverseHub, Talk, TalkOpener, Playback } from "./reverse.mjs";
export type { Talk, TalkOpener } from "./reverse.mjs";
/** S012: "audio/pcm;format=s16le;rate=16000;channels=1", the one streamed talk format */
export const TALK_FORMAT: string;
export interface DeviceRecord {
  key: string;
  name: string;
  endpoint: DeviceEndpoint;
  verified: boolean;
  owner: string | null;
  active: boolean;
  state: "unverified" | "online" | "offline" | "revoked";
  capabilities: string[];
  revision?: string;
  streams?: string[];
  permissions?: Record<string, boolean>;
  lastSeen?: number;
  /** S011: what the device says it is */
  about?: DeviceAbout | null;
  /** S011: whether a trusted maker vouches for it */
  genuine?: GenuineResult;
  /** S011: present only while the owner shares it */
  serial?: string | null;
}
export interface DeviceAbout { maker: string; model: string; hardware?: string; firmware?: string }
export type GenuineResult =
  | { state: "genuine"; maker: string; model: string }
  | { state: "says" | "not-verified"; reason: string };
export interface TrustedMaker { name: string; key: string }
export interface ControllerEvent {
  id: string;
  type: string;
  agent: string;
  deviceKey: string;
  text?: string;
  source?: "device" | "voice";
  /** S013, on voice input: what started the talk, the device's claim; absent means "follow_up" */
  openedBy?: TalkOpener;
}
export interface ControllerSnapshot {
  version: 1;
  agents: Array<{
    address: string;
    activeDeviceKey: string | null;
    devices: DeviceRecord[];
  }>;
  pendingEvents: ControllerEvent[];
  proposals: Array<{
    agent: string;
    deviceKey: string;
    requestId: string;
    change: DeviceChange;
    receipt?: Record<string, unknown>;
  }>;
}
export type DeviceChange =
  | { action: "transfer"; agent: string; key: string }
  | { action: "camera"; enabled: boolean }
  | { action: "revoke" };
export class Controller {
  constructor(options?: {
    onEvent?: (event: ControllerEvent) => void | Promise<void>;
    onStateChange?: (snapshot: ControllerSnapshot) => void;
    makers?: TrustedMaker[];
    revoked?: string[];
    transport?: {
      call: typeof import("./index.mjs").call;
      exchange: typeof import("./index.mjs").exchange;
      streamMedia: typeof import("./media.mjs").streamMedia;
    };
  });
  addAgent(agent: { address: string; identity?: Identity }): void;
  pinDevice(
    address: string,
    device: { key: string; endpoint: DeviceEndpoint; name?: string },
  ): DeviceRecord;
  registerDevice(
    address: string,
    device: { key: string; endpoint: DeviceEndpoint; name?: string },
  ): Promise<DeviceRecord>;
  inventory(address: string): DeviceRecord[];
  refresh(address: string, key: string): Promise<DeviceRecord>;
  jump(
    address: string,
    key: string | null,
  ): { activeDeviceKey: string | null; generation: number };
  invoke(
    address: string,
    key: string,
    capability: string,
    args?: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<unknown>;
  /** S012: turns streamed talk on or off for the device's current connection. `invoke` refuses `audio.stream`. */
  setTalkStream(address: string, key: string, enabled: boolean): Promise<unknown>;
  /**
   * S014: opens a playback stream (a signed speaker.stream call) on a device on /v1/secure that lists it. Write PCM as
   * it is made, then end(); `result` is the device's answer when it played or stopped. `invoke` refuses speaker.stream.
   */
  playStream(address: string, key: string, options?: { signal?: AbortSignal }): Playback & { result: Promise<{ played: boolean }> };
  media(
    address: string,
    key: string,
    kind: "video" | "microphone",
    seconds: number,
    options?: { signal?: AbortSignal },
  ): AsyncGenerator<{ kind: string; sequence: number; bytes: Buffer }>;
  propose(
    address: string,
    key: string,
    change: DeviceChange,
    options?: { expectedRevision?: string; requestId?: string },
  ): Promise<Record<string, unknown>>;
  createHub(options?: {
    heartbeatMs?: number;
    silentMs?: number;
    /**
     * Speech from a device's talk control to text. `agent` and `device` say whose clip it is.
     * Return `{ text, speaker }` to add the host's own voice match to `device.input`: a guess
     * for context, never proof. An invalid `speaker` is dropped.
     */
    transcribe?: (
      audio: Buffer,
      context: { agent: string; device: string; openedBy?: TalkOpener },
    ) => Promise<string | TranscribeResult> | string | TranscribeResult;
    /**
     * S012: hear a talk while the person speaks. With it, the controller turns `audio.stream` on for each device that
     * offers it over /v1/secure. Feed `for await (const pcm of talk)` to a streaming speech to text and return the
     * final text at its end of turn. The text is delivered once the device ends the talk as completed or stopped
     * (a revoked or broken talk gives none), so call `talk.stop()` at the end of turn to deliver it at once. If it
     * throws, the controller sends `(await talk.ended).wav` to `transcribe` and turns streaming off for that
     * connection.
     */
    transcribeStream?: (
      talk: Talk,
      context: { agent: string; device: string; openedBy?: TalkOpener },
    ) => Promise<string | TranscribeResult> | string | TranscribeResult;
  }): ReverseHub;
  poll(): Promise<void>;
  start(options?: { intervalMs?: number }): void;
  stop(): Promise<void>;
  snapshot(): ControllerSnapshot;
}

/** A voice match made by the controller host. `id` is the host's person id, `confidence` 0 to 1. */
export interface Speaker {
  id: string;
  name: string;
  confidence: number;
}
export interface TranscribeResult {
  text: string;
  speaker?: Speaker | null;
}
export function validSpeaker(speaker: unknown): speaker is Speaker;
