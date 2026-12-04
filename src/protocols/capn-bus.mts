/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * stealify/lib/core/capn-bus.mts — Zero-Copy Cap'n Proto Segment & Capability Bus.
 *
 * Extends `ArenaBuffer` directly with 64-bit word-aligned Cap'n Proto framing
 * (zero JSON parsing overhead for high-throughput native/VM/FFI buses) and
 * bridges cleanly with `CdpBus` for legacy-world universal links.
 *
 * Wire Envelope (64-bit word aligned, little-endian):
 *   word 0: [segmentCountMinus1: u32][segment0Words: u32]
 *   word 1: [capId: u32][methodId: u16][dataWords: u16]
 *   word 2: [callId: u32][payloadBytes: u32]
 *   word 3+: payload bytes (padded to 8-byte word boundary)
 *
 * ZERO `node:*` imports.
 */

import { ArenaBuffer, type BackingBuffer } from '../arena/arena.mts';
import type { CdpBus, CdpMessage } from './cdp-bus.mts';
import { SpinWaveTransform } from '../streams/spinwave-stream.mts';

export const CAPN_WORD_BYTES = 8;

export function alignWord8(n: number): number {
  return (n + 7) & ~7;
}

export interface CapnEnvelope {
  readonly capId: number;
  readonly methodId: number;
  readonly callId: number;
  readonly payload: Uint8Array;
}

/**
 * 64-bit word-aligned Cap'n Proto segment directly backed by `ArenaBuffer`.
 */
export class CapnSegment extends ArenaBuffer {
  #wordCursor = 0;

  constructor(byteLengthOrBuffer: number | BackingBuffer, shared = false) {
    super(byteLengthOrBuffer, shared);
  }

  get wordLength(): number { return this.byteLength >>> 3; }
  get wordCursor(): number { return this.#wordCursor; }

  allocWords(words: number): number {
    const start = this.#wordCursor;
    if (start + words > this.wordLength) {
      throw new RangeError(`[CapnSegment] out of words (need ${words}, left ${this.wordLength - start})`);
    }
    this.#wordCursor += words;
    return start * CAPN_WORD_BYTES;
  }

  encodeEnvelope(env: CapnEnvelope): Uint8Array {
    const padded = alignWord8(env.payload.byteLength);
    const totalWords = 3 + (padded >>> 3);
    const base = this.allocWords(totalWords);
    this.view.setUint32(base + 0, 0, true); // 1 segment (count - 1 = 0)
    this.view.setUint32(base + 4, totalWords - 1, true);
    this.view.setUint32(base + 8, env.capId >>> 0, true);
    this.view.setUint16(base + 12, env.methodId & 0xffff, true);
    this.view.setUint16(base + 14, (padded >>> 3) & 0xffff, true);
    this.view.setUint32(base + 16, env.callId >>> 0, true);
    this.view.setUint32(base + 20, env.payload.byteLength >>> 0, true);
    this.bytes.set(env.payload, base + 24);
    return this.sliceView(base, totalWords * CAPN_WORD_BYTES);
  }

  static decodeEnvelope(frame: Uint8Array): CapnEnvelope {
    if (frame.byteLength < 24) throw new RangeError('[CapnSegment] truncated envelope');
    const dv = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const capId = dv.getUint32(8, true);
    const methodId = dv.getUint16(12, true);
    const callId = dv.getUint32(16, true);
    const payloadBytes = dv.getUint32(20, true);
    const payload = frame.subarray(24, 24 + payloadBytes);
    return { capId, methodId, callId, payload };
  }

  reset(): void {
    this.#wordCursor = 0;
  }
}

export type CapnHandler = (methodId: number, payload: Uint8Array, callId: number) => Uint8Array | Promise<Uint8Array>;

/**
 * Capability-addressed binary RPC bus with zero-copy Cap'n framing and optional CDP bridge.
 */
export class CapnCapabilityBus {
  #nextCapId = 1;
  readonly #caps = new Map<number, CapnHandler>();

  exportCapability(handler: CapnHandler): number {
    const id = this.#nextCapId++;
    this.#caps.set(id, handler);
    return id;
  }

  revoke(capId: number): boolean {
    return this.#caps.delete(capId);
  }

  async invoke(env: CapnEnvelope): Promise<CapnEnvelope> {
    const handler = this.#caps.get(env.capId);
    if (!handler) throw new Error(`[CapnCapabilityBus] unknown capId ${env.capId}`);
    const out = await handler(env.methodId, env.payload, env.callId);
    return { capId: env.capId, methodId: env.methodId, callId: env.callId, payload: out };
  }

  /** TransformStream: raw Cap'n binary frame -> dispatch -> raw Cap'n response frame. */
  toFrameTransform(segmentBytes = 65536): TransformStream<Uint8Array, Uint8Array> {
    const bus = this;
    const seg = new CapnSegment(segmentBytes);
    return new TransformStream<Uint8Array, Uint8Array>({
      async transform(frame, controller) {
        seg.reset();
        const req = CapnSegment.decodeEnvelope(frame);
        const resp = await bus.invoke(req);
        controller.enqueue(seg.encodeEnvelope(resp));
      },
    });
  }

  /** High-throughput SpinWave DAG wave-front executor over `CapnCapabilityBus`. */
  toSpinWaveTransform(): SpinWaveTransform<CapnEnvelope, CapnEnvelope> {
    return new SpinWaveTransform<CapnEnvelope, CapnEnvelope>((env) => this.invoke(env));
  }

  /** Bridge Cap'n capabilities onto a `CdpBus` under `Capn.invoke` for legacy-world links. */
  mountOnCdp(cdp: CdpBus): void {
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    cdp.handle('Capn.invoke', async (params): Promise<Record<string, unknown>> => {
      const capId = Number(params.capId ?? 0);
      const methodId = Number(params.methodId ?? 0);
      const callId = Number(params.callId ?? 0);
      const payload = enc.encode(typeof params.text === 'string' ? params.text : JSON.stringify(params.data ?? null));
      const resp = await this.invoke({ capId, methodId, callId, payload });
      return { capId: resp.capId, methodId: resp.methodId, callId: resp.callId, text: dec.decode(resp.payload) };
    });
  }

  static encodeCdpToCapn(seg: CapnSegment, capId: number, msg: CdpMessage): Uint8Array {
    const payload = new TextEncoder().encode(JSON.stringify(msg));
    return seg.encodeEnvelope({ capId, methodId: 1, callId: msg.id ?? 0, payload });
  }
}
