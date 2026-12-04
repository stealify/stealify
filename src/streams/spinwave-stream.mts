/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * stealify/lib/core/spinwave-stream.mts — Damped-Gravity Dirty-Wave SpinWave DAG Streams.
 *
 * Streams only the dirty dependency wave fronts (`ReadableStream<SpinWaveBatch<T>>`)
 * in lockstep parallel waves so `CdpBus` and `CapnCapabilityBus` dispatch thousands
 * of dependent + independent operations at maximum throughput without full-graph Kahn re-sorts.
 *
 * ZERO `node:*` imports. Pure ES classes + TypedArrays + WHATWG Web Streams.
 */

export interface SpinWaveBatch<T> {
  readonly wave: number;
  readonly nodeIds: readonly number[];
  readonly items: readonly T[];
}

/**
 * Compact dirty-wave DAG using integer node IDs and damped-gravity wave fronts.
 */
export class SpinWaveDag<T = unknown> {
  readonly #items: T[] = [];
  readonly #edges: number[][] = [];      // parent -> children
  readonly #inDegree: number[] = [];     // static dependency count
  readonly #dirty = new Set<number>();

  addNode(item: T): number {
    const id = this.#items.length;
    this.#items.push(item);
    this.#edges.push([]);
    this.#inDegree.push(0);
    return id;
  }

  addEdge(fromId: number, toId: number): this {
    this.#edges[fromId].push(toId);
    this.#inDegree[toId]++;
    return this;
  }

  markDirty(...nodeIds: number[]): this {
    for (const id of nodeIds) this.#dirty.add(id);
    return this;
  }

  markAllDirty(): this {
    for (let i = 0; i < this.#items.length; i++) this.#dirty.add(i);
    return this;
  }

  get size(): number { return this.#items.length; }
  get dirtyCount(): number { return this.#dirty.size; }

  /** Compute minimal dirty subgraph wave fronts (BFS/dirty-wave propagation). */
  computeDirtyWaves(): SpinWaveBatch<T>[] {
    if (this.#dirty.size === 0) return [];

    /* 1. Expand dirty frontier forward along outgoing edges */
    const active = new Set<number>();
    const queue: number[] = [...this.#dirty];
    while (queue.length > 0) {
      const u = queue.pop()!;
      if (active.has(u)) continue;
      active.add(u);
      for (const v of this.#edges[u]) {
        if (!active.has(v)) queue.push(v);
      }
    }

    /* 2. Local in-degree restricted strictly to the dirty subgraph */
    const localIn = new Map<number, number>();
    for (const u of active) localIn.set(u, 0);
    for (const u of active) {
      for (const v of this.#edges[u]) {
        if (active.has(v)) localIn.set(v, (localIn.get(v) ?? 0) + 1);
      }
    }

    /* 3. Emit lockstep parallel wave fronts */
    const waves: SpinWaveBatch<T>[] = [];
    let frontier: number[] = [];
    for (const [id, deg] of localIn) {
      if (deg === 0) frontier.push(id);
    }

    let waveIdx = 0;
    let visited = 0;
    while (frontier.length > 0) {
      waves.push({
        wave: waveIdx++,
        nodeIds: frontier,
        items: frontier.map((id) => this.#items[id]),
      });
      visited += frontier.length;
      const next: number[] = [];
      for (const u of frontier) {
        for (const v of this.#edges[u]) {
          if (!active.has(v)) continue;
          const rem = (localIn.get(v) ?? 1) - 1;
          localIn.set(v, rem);
          if (rem === 0) next.push(v);
        }
      }
      frontier = next;
    }

    if (visited !== active.size) {
      throw new Error(`[SpinWaveDag] cycle detected in dirty subgraph (${visited}/${active.size} resolved)`);
    }
    this.#dirty.clear();
    return waves;
  }

  toWaveStream(): SpinWaveStream<T> {
    return new SpinWaveStream<T>(this.computeDirtyWaves());
  }
}

/**
 * `ReadableStream<SpinWaveBatch<T>>` emitting dirty-wave fronts in deterministic lockstep order.
 */
export class SpinWaveStream<T> extends ReadableStream<SpinWaveBatch<T>> {
  readonly #waveCount: number;

  constructor(waves: readonly SpinWaveBatch<T>[]) {
    let idx = 0;
    super({
      pull(controller) {
        if (idx >= waves.length) {
          controller.close();
          return;
        }
        controller.enqueue(waves[idx++]);
      },
    });
    this.#waveCount = waves.length;
  }

  get waveCount(): number {
    return this.#waveCount;
  }
}

/**
 * `TransformStream` executing all independent items within each wave front in parallel.
 */
export class SpinWaveTransform<I, O = I> extends TransformStream<SpinWaveBatch<I>, SpinWaveBatch<O>> {
  constructor(exec: (item: I, nodeId: number, wave: number) => O | Promise<O>) {
    super({
      async transform(batch, controller) {
        const items = await Promise.all(
          batch.items.map((item, i) => exec(item, batch.nodeIds[i], batch.wave)),
        );
        controller.enqueue({ wave: batch.wave, nodeIds: batch.nodeIds, items });
      },
    });
  }
}
