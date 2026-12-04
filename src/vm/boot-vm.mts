/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * stealify/lib/core/boot-vm.mts — Core Boot -> Init -> CAS -> Arena -> VM Streams.
 *
 * Linear WebStream pipeline:
 *   BootStream -> CasStream -> ArenaHydrateTransform -> VirtioTransform -> VmRunSink
 *
 * ZERO `node:*` imports. Pure ES classes over `ArenaBuffer` / `B8gArenaV1` / `B8gModule`.
 */

import {
  ArenaBuffer,
  B8gArenaV1,
  FrameArena,
  RingArena,
  SlabArena,
  type ArenaChunk,
} from '../arena/arena.mts';
import type { B8gModule } from './compile-unit.mts';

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

export interface HydratedArena {
  readonly ref: CasRef;
  readonly arena: B8gArenaV1;
}

/**
 * Stage 1 — Linear hardware / host discovery producer.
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
    const platform = typeof globalThis.ffi !== 'undefined' ? globalThis.ffi.platform : 'unknown';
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

/**
 * Stage 3 — Hydrates `CasRef` entries directly into typed 64-byte-aligned `B8gArenaV1` arenas.
 */
export class ArenaHydrateTransform extends TransformStream<CasRef, HydratedArena> {
  constructor() {
    super({
      transform(ref, controller) {
        const shared = ref.shared ?? false;
        let arena: B8gArenaV1;
        if (ref.kind === 'ring') {
          arena = new RingArena(ref.byteLength, shared);
        } else if (ref.kind === 'slab') {
          arena = new SlabArena(ref.slotSize ?? 64, ref.slotCount ?? 16, shared);
        } else if (ref.kind === 'frame') {
          arena = new FrameArena(ref.width ?? 1024, ref.height ?? 640, shared);
        } else {
          arena = new B8gArenaV1(Math.max(64, ref.byteLength), 0, shared);
        }
        controller.enqueue({ ref, arena });
      },
    });
  }
}

/**
 * Stage 4 — VirtIO device boundary transform (virtio-blk / virtio-gpu / ttyS0)
 * operating on positioned `ArenaChunk` range slices.
 */
export class VirtioTransform extends TransformStream<ArenaChunk, ArenaChunk> {
  readonly #deviceId: number;

  constructor(deviceId: number, onChunk?: (chunk: ArenaChunk, deviceId: number) => ArenaChunk) {
    super({
      transform(chunk, controller) {
        controller.enqueue(onChunk ? onChunk(chunk, deviceId) : chunk);
      },
    });
    this.#deviceId = deviceId;
  }

  get deviceId(): number {
    return this.#deviceId;
  }
}

/**
 * Stage 5 — Single VM Execution Sink.
 * Collects hydrated arenas and optionally drives a native `B8gModule` hypervisor (`whp` / `kvm` / `wasi`).
 */
export class VmRunSink extends WritableStream<HydratedArena> {
  readonly #arenas = new Map<string, B8gArenaV1>();
  readonly #module: B8gModule | null;
  #steps = 0;

  constructor(module: B8gModule | null = null) {
    const arenas = new Map<string, B8gArenaV1>();
    let steps = 0;
    super({
      write(item) {
        if (!item.arena.verifyHeader()) {
          throw new Error(`[VmRunSink] invalid B8G_ARENA_V1 header for ${item.ref.name}`);
        }
        arenas.set(item.ref.name, item.arena);
        if (module && item.arena.buffer instanceof ArrayBuffer) {
          module.init(item.arena.buffer);
          module.step(1, BigInt(item.arena.byteLength));
          steps++;
        }
      },
    });
    this.#arenas = arenas;
    this.#module = module;
    this.#steps = steps;
  }

  get arenas(): ReadonlyMap<string, B8gArenaV1> { return this.#arenas; }
  get module(): B8gModule | null { return this.#module; }
  get steps(): number { return this.#steps; }

  getArena<T extends ArenaBuffer = B8gArenaV1>(name: string): T | undefined {
    return this.#arenas.get(name) as T | undefined;
  }
}
