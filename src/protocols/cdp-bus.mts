/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * stealify/lib/core/cdp-bus.mts — Centralized CDP Multiplexer Bus (1,000+ Parallel Contexts).
 *
 * Uses Chrome DevTools Protocol's proven flat-ID multiplexing (`id` + `sessionId`)
 * over `RingArena` or WHATWG Web Streams so 1,000+ isolated contexts/VMs/tabs
 * share a single deterministic serialized bus with zero HTTP servers (`B8G016`).
 *
 * ZERO `node:*` imports.
 */

import type { RingArena } from '../arena/arena.mts';
import { SpinWaveTransform } from '../streams/spinwave-stream.mts';

export interface CdpError {
  readonly code: number;
  readonly message: string;
}

export interface CdpMessage {
  readonly id?: number;
  readonly sessionId?: string;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: Record<string, unknown>;
  readonly error?: CdpError;
}

export type CdpMethodHandler = (
  params: Record<string, unknown>,
  sessionId: string,
) => Record<string, unknown> | Promise<Record<string, unknown>>;

/**
 * Isolated logical context handle on a centralized `CdpBus`.
 */
export class CdpSession {
  readonly #sessionId: string;
  readonly #targetId: string;
  readonly #bus: CdpBus;
  readonly #listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();

  constructor(bus: CdpBus, sessionId: string, targetId: string) {
    this.#bus = bus;
    this.#sessionId = sessionId;
    this.#targetId = targetId;
  }

  get sessionId(): string { return this.#sessionId; }
  get targetId(): string { return this.#targetId; }

  send(method: string, params: Record<string, unknown> = {}): Promise<CdpMessage> {
    return this.#bus.dispatch({
      id: this.#bus.nextId(),
      sessionId: this.#sessionId,
      method,
      params,
    });
  }

  on(event: string, listener: (params: Record<string, unknown>) => void): () => void {
    let set = this.#listeners.get(event);
    if (!set) {
      set = new Set();
      this.#listeners.set(event, set);
    }
    set.add(listener);
    return () => set?.delete(listener);
  }

  emitEvent(method: string, params: Record<string, unknown> = {}): void {
    const set = this.#listeners.get(method);
    if (set) {
      for (const fn of set) fn(params);
    }
  }

  detach(): void {
    this.#bus.detach(this.#sessionId);
  }
}

/**
 * Centralized CDP Bus supporting 1,000+ parallel `CdpSession` contexts via simple IDs.
 */
export class CdpBus {
  #seq = 0;
  readonly #sessions = new Map<string, CdpSession>();
  readonly #handlers = new Map<string, CdpMethodHandler>();

  nextId(): number {
    this.#seq = (this.#seq + 1) >>> 0;
    return this.#seq;
  }

  get sessionCount(): number {
    return this.#sessions.size;
  }

  attach(targetId: string, sessionId = `s-${this.nextId()}`): CdpSession {
    const session = new CdpSession(this, sessionId, targetId);
    this.#sessions.set(sessionId, session);
    return session;
  }

  detach(sessionId: string): boolean {
    return this.#sessions.delete(sessionId);
  }

  getSession(sessionId: string): CdpSession | undefined {
    return this.#sessions.get(sessionId);
  }

  handle(method: string, fn: CdpMethodHandler): this {
    this.#handlers.set(method, fn);
    return this;
  }

  async dispatch(msg: CdpMessage): Promise<CdpMessage> {
    const sid = msg.sessionId ?? 'root';
    if (!msg.method) {
      return { id: msg.id, sessionId: sid, error: { code: -32600, message: 'missing method' } };
    }
    const fn = this.#handlers.get(msg.method);
    if (!fn) {
      return { id: msg.id, sessionId: sid, error: { code: -32601, message: `unknown method: ${msg.method}` } };
    }
    try {
      const result = await fn(msg.params ?? {}, sid);
      return { id: msg.id, sessionId: sid, result };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { id: msg.id, sessionId: sid, error: { code: -32000, message } };
    }
  }

  broadcast(method: string, params: Record<string, unknown> = {}): void {
    for (const s of this.#sessions.values()) s.emitEvent(method, params);
  }

  /** TransformStream adapter for `Pipeline7Tuple` integration. */
  toMuxTransform(): TransformStream<CdpMessage, CdpMessage> {
    const bus = this;
    return new TransformStream<CdpMessage, CdpMessage>({
      async transform(msg, controller) {
        if (msg.id !== undefined) {
          controller.enqueue(await bus.dispatch(msg));
        } else if (msg.method && msg.sessionId) {
          bus.getSession(msg.sessionId)?.emitEvent(msg.method, msg.params ?? {});
        }
      },
    });
  }

  /** High-throughput SpinWave DAG wave-front executor over `CdpBus`. */
  toSpinWaveTransform(): SpinWaveTransform<CdpMessage, CdpMessage> {
    return new SpinWaveTransform<CdpMessage, CdpMessage>((msg) => this.dispatch(msg));
  }
}

/**
 * Zero-HTTP `RingArena` binary UTF-8 framing transport for `CdpMessage`.
 */
export class CdpArenaTransport {
  readonly #ring: RingArena;
  readonly #enc = new TextEncoder();
  readonly #dec = new TextDecoder();

  constructor(ring: RingArena) {
    this.#ring = ring;
  }

  write(msg: CdpMessage): boolean {
    return this.#ring.writeFrame(this.#enc.encode(JSON.stringify(msg)));
  }

  read(): CdpMessage | null {
    const frame = this.#ring.readFrame();
    if (!frame) return null;
    return JSON.parse(this.#dec.decode(frame)) as CdpMessage;
  }
}
