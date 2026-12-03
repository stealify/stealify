/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * stealify/lib/core/arena.mts — Complete 64-Byte-Aligned Arena Class Hierarchy.
 *
 * Hierarchy:
 *   ArenaBuffer            (64-byte aligned ArrayBuffer / SharedArrayBuffer base)
 *     └── B8gArenaV1       (B8G_ABI_MAGIC_V3 0x33564742 64B header + atomic seq/head/tail)
 *           ├── RingArena  (lock-free SPSC frame ring + WHATWG WebStream adapters)
 *           ├── SlabArena  (fixed-size O(1) slot allocator for FFI structs/packets)
 *           └── FrameArena (64B-aligned BGRX/RGBA framebuffer arena for display/GPU)
 *
 * ZERO `node:*` imports. Pure ES classes + TypedArrays + Atomics + Web Streams.
 */

export const B8G_ARENA_MAGIC = 0x33564742; /* "BGV3" */
export const B8G_ARENA_ALIGN = 64;
export const B8G_ARENA_HEADER_BYTES = 64;

export type BackingBuffer = ArrayBuffer | SharedArrayBuffer;

export interface ArenaChunk {
  readonly offset: number;
  readonly length: number;
  readonly end: number;
  readonly data: Uint8Array;
}

export function align64(n: number): number {
  return (n + (B8G_ARENA_ALIGN - 1)) & ~(B8G_ARENA_ALIGN - 1);
}

/**
 * Positioned, seekable zero-copy range stream over an `ArenaBuffer` (`[start, end)`).
 */
export class ArenaRangeStream extends ReadableStream<ArenaChunk> {
  readonly #start: number;
  readonly #end: number;
  readonly #chunkSize: number;
  readonly #cursor: { pos: number };

  constructor(arena: ArenaBuffer, start = 0, end = arena.byteLength, chunkSize = 4096) {
    const s = Math.max(0, Math.min(start, arena.byteLength));
    const e = Math.max(s, Math.min(end, arena.byteLength));
    const step = Math.max(1, chunkSize);
    const cursor = { pos: s };
    super({
      pull(controller) {
        if (cursor.pos >= e) {
          controller.close();
          return;
        }
        const len = Math.min(step, e - cursor.pos);
        const offset = cursor.pos;
        const chunkEnd = offset + len;
        cursor.pos = chunkEnd;
        controller.enqueue({
          offset,
          length: len,
          end: chunkEnd,
          data: arena.sliceView(offset, len),
        });
      },
    });
    this.#start = s;
    this.#end = e;
    this.#chunkSize = step;
    this.#cursor = cursor;
  }

  get start(): number { return this.#start; }
  get end(): number { return this.#end; }
  get chunkSize(): number { return this.#chunkSize; }
  get position(): number { return this.#cursor.pos; }

  seek(byteOffset: number): void {
    if (byteOffset < this.#start || byteOffset > this.#end) {
      throw new RangeError(`[ArenaRangeStream] seek ${byteOffset} outside [${this.#start}, ${this.#end}]`);
    }
    this.#cursor.pos = byteOffset;
  }
}

/**
 * Layer 0 — 64-byte-aligned linear memory arena over `ArrayBuffer` or `SharedArrayBuffer`.
 */
export class ArenaBuffer {
  readonly #buffer: BackingBuffer;
  readonly #bytes: Uint8Array;
  readonly #u32: Uint32Array;
  readonly #view: DataView;
  readonly #shared: boolean;

  constructor(byteLengthOrBuffer: number | BackingBuffer, shared = false) {
    if (typeof byteLengthOrBuffer === 'number') {
      const sz = align64(Math.max(B8G_ARENA_HEADER_BYTES, byteLengthOrBuffer));
      this.#buffer = shared ? new SharedArrayBuffer(sz) : new ArrayBuffer(sz);
      this.#shared = shared;
    } else {
      if (byteLengthOrBuffer.byteLength < B8G_ARENA_HEADER_BYTES || (byteLengthOrBuffer.byteLength % B8G_ARENA_ALIGN) !== 0) {
        throw new Error(`[ArenaBuffer] byteLength must be >= 64 and 64-byte aligned (got ${byteLengthOrBuffer.byteLength})`);
      }
      this.#buffer = byteLengthOrBuffer;
      this.#shared = typeof SharedArrayBuffer !== 'undefined' && byteLengthOrBuffer instanceof SharedArrayBuffer;
    }
    this.#bytes = new Uint8Array(this.#buffer);
    this.#u32 = new Uint32Array(this.#buffer);
    this.#view = new DataView(this.#buffer);
  }

  get buffer(): BackingBuffer { return this.#buffer; }
  get byteLength(): number { return this.#buffer.byteLength; }
  get isShared(): boolean { return this.#shared; }
  get bytes(): Uint8Array { return this.#bytes; }
  get u32(): Uint32Array { return this.#u32; }
  get view(): DataView { return this.#view; }

  sliceView(byteOffset: number, byteLength: number): Uint8Array {
    return new Uint8Array(this.#buffer, byteOffset, byteLength);
  }

  /** Zero-copy random-access range read `[start, end)` with explicit byte positions. */
  readRange(start: number, end: number): ArenaChunk {
    const s = Math.max(0, Math.min(start, this.byteLength));
    const e = Math.max(s, Math.min(end, this.byteLength));
    const length = e - s;
    return { offset: s, length, end: e, data: this.sliceView(s, length) };
  }

  /** Positioned, seekable WebStream over `[start, end)` with zero-copy views. */
  toRangeStream(start = 0, end = this.byteLength, chunkSize = 4096): ArenaRangeStream {
    return new ArenaRangeStream(this, start, end, chunkSize);
  }

  zero(): void {
    this.#bytes.fill(0);
  }
}

/**
 * Layer 1 — Canonical `B8G_ARENA_V1` 64-byte header layout:
 *   [0]  magic       (0x33564742)
 *   [1]  abiVersion  (1)
 *   [2]  kind        (1=ring, 2=slab, 3=frame)
 *   [3]  flags
 *   [4]  head        (atomic u32)
 *   [5]  tail        (atomic u32)
 *   [6]  capacity    (payload bytes after 64B header)
 *   [7]  aux0        (slotSize or width)
 *   [8]  aux1        (slotCount or height)
 *   [9..15] reserved
 */
export class B8gArenaV1 extends ArenaBuffer {
  static readonly OFF_MAGIC = 0;
  static readonly OFF_ABI_VER = 1;
  static readonly OFF_KIND = 2;
  static readonly OFF_FLAGS = 3;
  static readonly OFF_HEAD = 4;
  static readonly OFF_TAIL = 5;
  static readonly OFF_CAPACITY = 6;
  static readonly OFF_AUX0 = 7;
  static readonly OFF_AUX1 = 8;

  constructor(byteLengthOrBuffer: number | BackingBuffer, kind = 0, shared = false) {
    super(byteLengthOrBuffer, shared);
    if (this.u32[B8gArenaV1.OFF_MAGIC] === 0) {
      this.u32[B8gArenaV1.OFF_MAGIC] = B8G_ARENA_MAGIC;
      this.u32[B8gArenaV1.OFF_ABI_VER] = 1;
      this.u32[B8gArenaV1.OFF_KIND] = kind;
      this.u32[B8gArenaV1.OFF_CAPACITY] = this.byteLength - B8G_ARENA_HEADER_BYTES;
    }
  }

  get magic(): number { return this.u32[B8gArenaV1.OFF_MAGIC] >>> 0; }
  get abiVersion(): number { return this.u32[B8gArenaV1.OFF_ABI_VER] >>> 0; }
  get kind(): number { return this.u32[B8gArenaV1.OFF_KIND] >>> 0; }
  get payloadCapacity(): number { return this.u32[B8gArenaV1.OFF_CAPACITY] >>> 0; }
  get payloadOffset(): number { return B8G_ARENA_HEADER_BYTES; }

  loadU32(index: number): number {
    return this.isShared ? (Atomics.load(this.u32, index) >>> 0) : (this.u32[index] >>> 0);
  }

  storeU32(index: number, value: number): void {
    if (this.isShared) Atomics.store(this.u32, index, value >>> 0);
    else this.u32[index] = value >>> 0;
  }

  verifyHeader(): boolean {
    return this.magic === B8G_ARENA_MAGIC && this.abiVersion === 1;
  }
}

/**
 * Layer 2a — Lock-Free SPSC Ring Buffer Arena (`kind = 1`) with WebStream adapters.
 * Each frame is length-prefixed (`u32` LE byte length + payload bytes).
 */
export class RingArena extends B8gArenaV1 {
  constructor(payloadBytesOrBuffer: number | BackingBuffer, shared = false) {
    const sizeOrBuf = typeof payloadBytesOrBuffer === 'number'
      ? B8G_ARENA_HEADER_BYTES + align64(payloadBytesOrBuffer)
      : payloadBytesOrBuffer;
    super(sizeOrBuf, 1, shared);
  }

  get head(): number { return this.loadU32(B8gArenaV1.OFF_HEAD); }
  get tail(): number { return this.loadU32(B8gArenaV1.OFF_TAIL); }

  get usedBytes(): number {
    const cap = this.payloadCapacity;
    return (this.tail - this.head + cap) % cap;
  }

  get freeBytes(): number {
    return this.payloadCapacity - 1 - this.usedBytes;
  }

  writeFrame(frame: Uint8Array): boolean {
    const needed = 4 + frame.byteLength;
    if (needed > this.freeBytes) return false;
    const cap = this.payloadCapacity;
    let t = this.tail;
    const lenBuf = new Uint8Array(4);
    new DataView(lenBuf.buffer).setUint32(0, frame.byteLength, true);
    for (let i = 0; i < 4; i++) {
      this.bytes[this.payloadOffset + t] = lenBuf[i];
      t = (t + 1) % cap;
    }
    for (let i = 0; i < frame.byteLength; i++) {
      this.bytes[this.payloadOffset + t] = frame[i];
      t = (t + 1) % cap;
    }
    this.storeU32(B8gArenaV1.OFF_TAIL, t);
    return true;
  }

  readFrame(): Uint8Array | null {
    if (this.usedBytes < 4) return null;
    const cap = this.payloadCapacity;
    let h = this.head;
    const lenBuf = new Uint8Array(4);
    for (let i = 0; i < 4; i++) {
      lenBuf[i] = this.bytes[this.payloadOffset + h];
      h = (h + 1) % cap;
    }
    const len = new DataView(lenBuf.buffer).getUint32(0, true);
    if (this.usedBytes < 4 + len) return null;
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = this.bytes[this.payloadOffset + h];
      h = (h + 1) % cap;
    }
    this.storeU32(B8gArenaV1.OFF_HEAD, h);
    return out;
  }

  toReadableStream(): ReadableStream<Uint8Array> {
    const ring = this;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        const frame = ring.readFrame();
        if (frame === null) controller.close();
        else controller.enqueue(frame);
      },
    });
  }

  toWritableStream(): WritableStream<Uint8Array> {
    const ring = this;
    return new WritableStream<Uint8Array>({
      write(chunk) {
        if (!ring.writeFrame(chunk)) {
          throw new Error(`[RingArena] ring overflow (frame=${chunk.byteLength}B, free=${ring.freeBytes}B)`);
        }
      },
    });
  }
}

/**
 * Layer 2b — Fixed-Size O(1) Slab Allocator Arena (`kind = 2`) for zero-GC FFI structs.
 */
export class SlabArena extends B8gArenaV1 {
  readonly #slotSize: number;
  readonly #slotCount: number;
  readonly #freeStack: number[] = [];

  constructor(slotSize: number, slotCount: number, shared = false) {
    const alignedSlot = align64(slotSize);
    super(B8G_ARENA_HEADER_BYTES + alignedSlot * slotCount, 2, shared);
    this.#slotSize = alignedSlot;
    this.#slotCount = slotCount;
    this.storeU32(B8gArenaV1.OFF_AUX0, alignedSlot);
    this.storeU32(B8gArenaV1.OFF_AUX1, slotCount);
    for (let i = slotCount - 1; i >= 0; i--) this.#freeStack.push(i);
  }

  get slotSize(): number { return this.#slotSize; }
  get slotCount(): number { return this.#slotCount; }
  get availableSlots(): number { return this.#freeStack.length; }

  allocSlot(): number {
    const idx = this.#freeStack.pop();
    return idx === undefined ? -1 : idx;
  }

  freeSlot(index: number): void {
    if (index < 0 || index >= this.#slotCount) throw new RangeError(`SlabArena invalid slot ${index}`);
    this.#freeStack.push(index);
  }

  slotView(index: number): Uint8Array {
    if (index < 0 || index >= this.#slotCount) throw new RangeError(`SlabArena invalid slot ${index}`);
    return this.sliceView(this.payloadOffset + index * this.#slotSize, this.#slotSize);
  }
}

/**
 * Layer 2c — 64-Byte-Aligned Framebuffer Arena (`kind = 3`) for display / virtio-gpu.
 */
export class FrameArena extends B8gArenaV1 {
  readonly #width: number;
  readonly #height: number;
  readonly #stride: number;

  constructor(width: number, height: number, shared = false) {
    const stride = align64(width * 4);
    super(B8G_ARENA_HEADER_BYTES + stride * height, 3, shared);
    this.#width = width;
    this.#height = height;
    this.#stride = stride;
    this.storeU32(B8gArenaV1.OFF_AUX0, width);
    this.storeU32(B8gArenaV1.OFF_AUX1, height);
  }

  get width(): number { return this.#width; }
  get height(): number { return this.#height; }
  get stride(): number { return this.#stride; }

  pixels(): Uint8Array {
    return this.sliceView(this.payloadOffset, this.#stride * this.#height);
  }
}
