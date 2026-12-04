/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * stealify/src/boot/boot-stream.mts — Unified Boot === Init Hardware Discovery & CAS Streams.
 *
 * ZERO `node:*` imports.
 */

export type HypervisorKind = 'whp' | 'kvm' | 'avf' | 'hvf' | 'wasi' | 'none';

export interface BootFact {
  readonly kind: 'firmware' | 'cpu' | 'memory' | 'gpu' | 'hypervisor' | 'cas-origin';
  readonly key: string;
  readonly value: string | number | boolean;
}

export interface CasRef {
  readonly kind: 'ring' | 'slab' | 'frame' | 'ram' | 'disk';
  readonly name: string;
  readonly origin: string;
  readonly digest: string;
  readonly byteLength: number;
  readonly width?: number;
  readonly height?: number;
  readonly slotSize?: number;
  readonly slotCount?: number;
  readonly shared?: boolean;
}

/**
 * Stage 1 — Linear hardware / host discovery producer (Boot === Init).
 */
export class BootStream extends ReadableStream<BootFact> {
  readonly #facts: readonly BootFact[];

  constructor(facts: readonly BootFact[]) {
    let idx = 0;
    super({
      pull(controller) {
        if (idx >= facts.length) {
          controller.close();
          return;
        }
        controller.enqueue(facts[idx++]);
      },
    });
    this.#facts = Object.freeze([...facts]);
  }

  get facts(): readonly BootFact[] {
    return this.#facts;
  }

  static fromHost(casOrigin: string, hypervisor: HypervisorKind = 'whp'): BootStream {
    const platform = typeof (globalThis as { ffi?: { platform: string } }).ffi !== 'undefined'
      ? (globalThis as { ffi: { platform: string } }).ffi.platform
      : 'unknown';
    return new BootStream([
      { kind: 'firmware', key: 'abi', value: 'b8g-v3' },
      { kind: 'cpu', key: 'platform', value: platform },
      { kind: 'hypervisor', key: 'backend', value: hypervisor },
      { kind: 'cas-origin', key: 'root', value: casOrigin },
    ]);
  }
}

/**
 * Stage 2 — Streams CAS / OCI / Triplet references for lazy range-backed hydration.
 */
export class CasStream extends ReadableStream<CasRef> {
  readonly #origin: string;

  constructor(origin: string, refs: Iterable<CasRef>) {
    const iter = refs[Symbol.iterator]();
    super({
      pull(controller) {
        const next = iter.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      },
    });
    this.#origin = origin;
  }

  get origin(): string {
    return this.#origin;
  }
}
