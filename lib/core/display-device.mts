/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * stealify/lib/core/display-device.mts — WHATWG WritableStream Display Device.
 *
 * Treats any host screen/window (`stealify-display.dll`) as a pure zero-copy
 * `WritableStream<Uint8Array | ArrayBuffer>` sink backed by `B8G_ARENA_V1`:
 *   - Producer (Hyper-V VM, Ring-0 ASM kernel, TS desktop shell, Sectium)
 *     writes BGRA32 pixel frames into `DisplayDevice`.
 *   - Input state (`mouseX`, `mouseY`, `buttons`, `lastKey`, `quit`) is read
 *     zero-copy from the same arena header.
 *
 * ZERO `node:*` imports. Pure ES `class ... extends WritableStream`.
 */

export interface DisplayMonitorInfo {
  readonly index: number;
  readonly device: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly refreshHz: number;
  readonly bpp: number;
  readonly primary: boolean;
  readonly virtual: boolean;
}

export interface DisplayDeviceOptions {
  readonly width: number;
  readonly height: number;
  readonly title?: string;
  readonly dllPath?: string;
  readonly monitorIndex?: number;
  readonly borderless?: boolean;
  readonly topmost?: boolean;
  readonly headless?: boolean;
  /** Route FrameArena over Sectium display pipe (`\\.\pipe\sectium-dev` or override path). */
  readonly sectiumPipe?: boolean | string;
}

export interface DisplayInputState {
  readonly mouseX: number;
  readonly mouseY: number;
  readonly buttons: number;
  readonly lastKey: number;
  readonly quit: boolean;
  readonly frameSeq: number;
  readonly isVisible: boolean;
  readonly hwnd: number;
}

interface B8gFfiHandle {
  info(): { readonly name: string; readonly arenaMinBytes: number };
  init(arena: ArrayBuffer): number;
  step(op: number, arg: bigint): bigint;
  close(): void;
}

interface GlobalFfi {
  b8g(path: string): B8gFfiHandle;
}

export const DISPLAY_HEADER_BYTES = 320;

export class DisplayDevice extends WritableStream<Uint8Array | ArrayBuffer> {
  readonly width: number;
  readonly height: number;
  readonly pixelBytes: number;
  readonly arena: ArrayBuffer;
  readonly view: DataView;
  readonly pixels: Uint8Array;
  private readonly handle: B8gFfiHandle;
  private closed = false;

  constructor(opts: DisplayDeviceOptions) {
    const ffiGlobal = (globalThis as { ffi?: GlobalFfi }).ffi;
    if (!ffiGlobal) throw new Error('DisplayDevice requires globalThis.ffi (run inside stealify)');

    const width = opts.width | 0;
    const height = opts.height | 0;
    const pixelBytes = width * height * 4;
    const arena = new ArrayBuffer(DISPLAY_HEADER_BYTES + pixelBytes);
    const view = new DataView(arena);
    const allBytes = new Uint8Array(arena);
    const pixels = new Uint8Array(arena, DISPLAY_HEADER_BYTES, pixelBytes);

    const handle = ffiGlobal.b8g(opts.dllPath ?? 'stealify-display.dll');
    const rc = handle.init(arena);
    if (rc !== 0) {
      handle.close();
      throw new Error(`DisplayDevice init failed (rc=${rc})`);
    }

    view.setUint32(4, width, true);
    view.setUint32(8, height, true);
    let flags = 0;
    if (opts.topmost !== false) flags |= 1;
    if (opts.headless === true) flags |= 2;
    if (opts.borderless === true) flags |= 4;
    if (opts.sectiumPipe) flags |= 8;
    view.setUint32(36, flags, true);
    view.setUint32(48, opts.monitorIndex ?? 0, true);

    const title = typeof opts.sectiumPipe === 'string'
      ? opts.sectiumPipe
      : (opts.title ?? 'Stealify Display Device');
    const n = Math.min(title.length, 255);
    for (let i = 0; i < n; i++) allBytes[64 + i] = title.charCodeAt(i);
    allBytes[64 + n] = 0;

    super({
      write: (chunk) => {
        const src = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        if (src.buffer !== arena || src.byteOffset !== DISPLAY_HEADER_BYTES) {
          pixels.set(src.subarray(0, pixelBytes));
        }
        const stepRc = handle.step(1, 0n);
        if (stepRc < 0n) throw new Error(`DisplayDevice present failed (rc=${stepRc})`);
      },
      close: () => {
        if (!this.closed) {
          this.closed = true;
          handle.close();
        }
      },
      abort: () => {
        if (!this.closed) {
          this.closed = true;
          handle.close();
        }
      },
    });

    this.width = width;
    this.height = height;
    this.pixelBytes = pixelBytes;
    this.arena = arena;
    this.view = view;
    this.pixels = pixels;
    this.handle = handle;
  }

  /** Check whether the Sectium display appliance pipe is online (`op = 5`). */
  static pingSectium(pipePath = '\\\\.\\pipe\\sectium-dev', dllPath = 'stealify-display.dll'): boolean {
    const ffiGlobal = (globalThis as { ffi?: GlobalFfi }).ffi;
    if (!ffiGlobal) return false;
    const handle = ffiGlobal.b8g(dllPath);
    const arena = new ArrayBuffer(DISPLAY_HEADER_BYTES);
    const bytes = new Uint8Array(arena);
    handle.init(arena);
    const n = Math.min(pipePath.length, 255);
    for (let i = 0; i < n; i++) bytes[64 + i] = pipePath.charCodeAt(i);
    bytes[64 + n] = 0;
    const rc = handle.step(5, 0n);
    handle.close();
    return rc === 0n;
  }

  /** Enumerate all physical and virtual monitors via `libdisplay` (`op = 4`). */
  static listMonitors(dllPath = 'stealify-display.dll'): DisplayMonitorInfo[] {
    const ffiGlobal = (globalThis as { ffi?: GlobalFfi }).ffi;
    if (!ffiGlobal) throw new Error('DisplayDevice.listMonitors requires globalThis.ffi');
    const handle = ffiGlobal.b8g(dllPath);
    const arena = new ArrayBuffer(DISPLAY_HEADER_BYTES + 16 * 64);
    const dv = new DataView(arena);
    const bytes = new Uint8Array(arena);
    handle.init(arena);
    const count = Number(handle.step(4, 0n));
    handle.close();
    const out: DisplayMonitorInfo[] = [];
    for (let i = 0; i < count; i++) {
      const off = DISPLAY_HEADER_BYTES + i * 64;
      let device = '';
      for (let k = 0; k < 32 && bytes[off + 32 + k] !== 0; k++) {
        device += String.fromCharCode(bytes[off + 32 + k]);
      }
      out.push({
        index: i,
        device,
        x: dv.getInt32(off + 0, true),
        y: dv.getInt32(off + 4, true),
        width: dv.getUint32(off + 8, true),
        height: dv.getUint32(off + 12, true),
        refreshHz: dv.getUint32(off + 16, true),
        bpp: dv.getUint32(off + 20, true),
        primary: dv.getUint32(off + 24, true) === 1,
        virtual: dv.getUint32(off + 28, true) === 1,
      });
    }
    return out;
  }

  /** Zero-copy direct present when caller renders directly into `this.pixels`. */
  present(): boolean {
    if (this.closed) return false;
    return this.handle.step(1, 0n) === 0n;
  }

  /** Poll input events without blitting a frame. */
  pollInput(): DisplayInputState {
    if (!this.closed) this.handle.step(2, 0n);
    return this.input;
  }

  /** Read live zero-copy input & visibility state from the arena header. */
  get input(): DisplayInputState {
    return {
      mouseX: this.view.getUint32(16, true),
      mouseY: this.view.getUint32(20, true),
      buttons: this.view.getUint32(24, true),
      lastKey: this.view.getUint32(28, true),
      quit: this.view.getUint32(32, true) !== 0,
      frameSeq: this.view.getUint32(12, true),
      hwnd: this.view.getUint32(40, true),
      isVisible: this.view.getUint32(44, true) !== 0,
    };
  }

  dispose(): void {
    if (!this.closed) {
      this.closed = true;
      this.handle.close();
    }
  }
}
