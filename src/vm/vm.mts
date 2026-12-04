/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * stealify/src/vm/vm.mts — VM Execution & Arena Hydration Abstractions over `../boot/*`.
 *
 * Pipeline:
 *   ../boot/boot-stream.mts (BootStream -> CasStream)
 *     -> ArenaHydrateTransform -> VirtioTransform -> VmRunSink
 *
 * ZERO `node:*` imports.
 */

import {
  ArenaBuffer,
  B8gArenaV1,
  FrameArena,
  RingArena,
  SlabArena,
  type ArenaChunk,
} from '../arena/arena.mts';
import type { CasRef } from '../boot/boot-stream.mts';
import type { B8gModule } from '../compiler/compile-unit.mts';

export interface HydratedArena {
  readonly ref: CasRef;
  readonly arena: B8gArenaV1;
}

/**
 * Hydrates `CasRef` entries from `../boot/*` into typed 64-byte-aligned `B8gArenaV1` arenas.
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
 * VirtIO device boundary transform (virtio-blk / virtio-gpu / ttyS0)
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
 * Single VM Execution Sink.
 * Collects hydrated arenas and drives a native `B8gModule` hypervisor (`whp` / `kvm` / `wasi`).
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
