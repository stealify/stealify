/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * stealify/lib/core/compile-unit.mts — Pure Class Hierarchy over `cc\`...\`` and `globalThis.ffi`.
 *
 * Hierarchy:
 *   CompileUnit          (returned by `cc\`...\``, holds source + Blast Triplet + link graph)
 *     └── FfiHandle      (extends CompileUnit — opens native library via `globalThis.ffi`)
 *           └── B8gModule (extends FfiHandle — 4-symbol `b8g-stealify-abi.h` contract)
 *
 * ZERO `node:*` imports. ZERO `b8g-cc` CLI abstractions. Pure FFI boundary.
 */

import { AstStream, type AstNode } from '../streams/streams.mts';

export type FfiArg = bigint | number | string | ArrayBuffer | ArrayBufferView;

export interface GlobalFfi {
  readonly v8: string;
  readonly platform: string;
  readonly abi: string;
  open(path: string): bigint;
  sym(handle: bigint, name: string): bigint;
  close(handle: bigint): boolean;
  call(fnPtr: bigint, ...args: FfiArg[]): bigint;
  b8g(path: string): {
    info(): B8gModInfo;
    init(arena: ArrayBuffer): number;
    step(op: number, arg?: bigint): bigint;
    close(): void;
  };
}

export interface B8gModInfo {
  readonly name: string;
  readonly ociRef: string;
  readonly magic: number;
  readonly abiVersion: number;
  readonly arenaMinBytes: number;
}

export type UnitLang = 'cpp20' | 'c11' | 'asm';
export type IsaTier = 'x86_64-base' | 'x86_64-avx2' | 'x86_64-avx512' | 'arm64-neon' | 'arm64-dotprod' | 'any';

export interface CompileUnitOptions {
  readonly name?: string;
  readonly lang?: UnitLang;
  readonly isaTier?: IsaTier;
  readonly casPath?: string;
  readonly deps?: readonly CompileUnit[];
}

declare global {
  var ffi: GlobalFfi;
}

function fnv1a64Hex(text: string): string {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i));
    h = (h * prime) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

/**
 * Layer 0 — Compilation Unit Handle returned by `cc\`...\``.
 * Encapsulates source, deterministic content identity, and link dependencies up to the `b8g-abi` boundary.
 */
export class CompileUnit {
  readonly #name: string;
  readonly #lang: UnitLang;
  readonly #isaTier: IsaTier;
  readonly #source: string;
  readonly #digest: string;
  readonly #casPath: string;
  readonly #deps: readonly CompileUnit[];

  constructor(source: string, opts: CompileUnitOptions = {}) {
    this.#source = source;
    this.#lang = opts.lang ?? 'cpp20';
    this.#isaTier = opts.isaTier ?? 'any';
    this.#digest = fnv1a64Hex(`${this.#lang}:${this.#isaTier}:${source}`);
    this.#name = opts.name ?? `unit-${this.#digest.slice(0, 8)}`;
    this.#casPath = opts.casPath ?? `blobs/unit/${this.#isaTier}/${this.#digest}`;
    this.#deps = Object.freeze([...(opts.deps ?? [])]);
  }

  get name(): string { return this.#name; }
  get lang(): UnitLang { return this.#lang; }
  get isaTier(): IsaTier { return this.#isaTier; }
  get source(): string { return this.#source; }
  get digest(): string { return this.#digest; }
  get casPath(): string { return this.#casPath; }
  get deps(): readonly CompileUnit[] { return this.#deps; }

  /** Link additional units together into a new encapsulated CompileUnit up to the b8g-abi boundary. */
  link(...units: CompileUnit[]): CompileUnit {
    const mergedSource = [this.#source, ...units.map((u) => u.source)].join('\n');
    return new CompileUnit(mergedSource, {
      name: this.#name,
      lang: this.#lang,
      deps: [...this.#deps, ...units],
    });
  }

  /** Stream this compilation unit and its dependency tree linearly as an `AstStream`. */
  toAstStream(): AstStream {
    const nodes: AstNode[] = [];
    const visit = (u: CompileUnit, depth: number) => {
      nodes.push({ kind: 'CompileUnit', depth, name: u.name, value: u.digest });
      for (const dep of u.deps) visit(dep, depth + 1);
    };
    visit(this, 0);
    return new AstStream(nodes, `cas://${this.#casPath}`);
  }

  /**
   * Compile this unit natively via `stealify-cc.dll` strictly over `globalThis.ffi`
   * and return a live `FfiHandle` ready to invoke exported C symbols.
   */
  compileToHandle(outPath: string, ccDllPath = 'stealify-cc.dll', extraFlags = ''): FfiHandle {
    const ccMod = globalThis.ffi.b8g(ccDllPath);
    const info = ccMod.info();
    const ab = new ArrayBuffer(info.arenaMinBytes);
    const dv = new DataView(ab);
    const bytes = new Uint8Array(ab);
    const enc = new TextEncoder();
    const writeCStr = (off: number, maxLen: number, s: string) => {
      const b = enc.encode(s);
      const n = Math.min(b.length, maxLen - 1);
      bytes.set(b.subarray(0, n), off);
      bytes[off + n] = 0;
      return n;
    };

    const rcInit = ccMod.init(ab);
    if (rcInit !== 0) { ccMod.close(); throw new Error(`[CompileUnit] stealify-cc init failed (${rcInit})`); }
    dv.setUint32(8, 0, true); // mode = shared
    dv.setUint32(12, this.#lang === 'asm' ? 2 : (this.#lang === 'cpp20' ? 1 : 0), true);
    writeCStr(32, 256, outPath);
    writeCStr(544, 512, extraFlags);
    const srcLen = writeCStr(1056, 262144, this.#source);
    dv.setUint32(16, srcLen, true);

    const rc = ccMod.step(1, 0n);
    const logLen = dv.getUint32(20, true);
    const log = logLen > 0 ? new TextDecoder().decode(bytes.subarray(263200, 263200 + logLen)) : '';
    ccMod.close();
    if (rc !== 0n) {
      throw new Error(`[CompileUnit] native compile failed (rc=${rc}):\n${log}`);
    }
    return new FfiHandle(outPath, this);
  }
}

/**
 * Layer 1 — Native FFI Handle extending `CompileUnit`.
 * Opens the linked binary strictly through `globalThis.ffi`.
 */
export class FfiHandle extends CompileUnit {
  #handle: bigint;
  readonly #binaryPath: string;

  constructor(binaryPath: string, unit?: CompileUnit) {
    super(unit?.source ?? '', {
      name: unit?.name ?? binaryPath,
      lang: unit?.lang ?? 'cpp20',
      casPath: unit?.casPath ?? binaryPath,
      deps: unit?.deps,
    });
    this.#binaryPath = binaryPath;
    this.#handle = globalThis.ffi.open(binaryPath);
    if (this.#handle === 0n) {
      throw new Error(`[FfiHandle] failed to open native binary: ${binaryPath}`);
    }
  }

  get binaryPath(): string { return this.#binaryPath; }
  get handle(): bigint { return this.#handle; }
  get isOpen(): boolean { return this.#handle !== 0n; }

  sym(symbolName: string): bigint {
    if (this.#handle === 0n) throw new Error(`[FfiHandle] handle closed: ${this.#binaryPath}`);
    const ptr = globalThis.ffi.sym(this.#handle, symbolName);
    if (ptr === 0n) throw new Error(`[FfiHandle] symbol not found: ${symbolName} in ${this.#binaryPath}`);
    return ptr;
  }

  call(symbolOrPtr: string | bigint, ...args: FfiArg[]): bigint {
    const ptr = typeof symbolOrPtr === 'string' ? this.sym(symbolOrPtr) : symbolOrPtr;
    return globalThis.ffi.call(ptr, ...args);
  }

  close(): void {
    if (this.#handle !== 0n) {
      globalThis.ffi.close(this.#handle);
      this.#handle = 0n;
    }
  }
}

/**
 * Layer 2 — 4-Symbol `b8g-stealify-abi.h` Module Handle extending `FfiHandle`.
 */
export class B8gModule extends FfiHandle {
  readonly #raw: ReturnType<GlobalFfi['b8g']>;
  #arena: ArrayBuffer | null = null;

  constructor(binaryPath: string, unit?: CompileUnit) {
    super(binaryPath, unit);
    this.#raw = globalThis.ffi.b8g(binaryPath);
  }

  info(): B8gModInfo {
    return this.#raw.info();
  }

  init(arena?: ArrayBuffer): ArrayBuffer {
    const min = this.info().arenaMinBytes;
    const buf = arena ?? new ArrayBuffer(min);
    const rc = this.#raw.init(buf);
    if (rc !== 0) throw new Error(`[B8gModule] b8g_mod_init failed (rc=${rc}) for ${this.binaryPath}`);
    this.#arena = buf;
    return buf;
  }

  step(op: number, arg: bigint = 0n): bigint {
    return this.#raw.step(op, arg);
  }

  get arena(): ArrayBuffer | null {
    return this.#arena;
  }

  override close(): void {
    this.#raw.close();
    this.#arena = null;
    super.close();
  }
}

/**
 * Native Intel-syntax Assembly Compilation Unit (`asm\`...\``) extending `CompileUnit`.
 * Tagged with its required `IsaTier` so `CasStream` selects the optimal hardware tier.
 */
export class AsmUnit extends CompileUnit {
  constructor(body: string, opts: Omit<CompileUnitOptions, 'lang'> = {}) {
    const src = body.includes('.intel_syntax') ? body : `.intel_syntax noprefix\n.text\n${body}\n`;
    super(src, { ...opts, lang: 'asm', isaTier: opts.isaTier ?? 'x86_64-base' });
  }
}

function assembleTemplate(strings: TemplateStringsArray, vals: unknown[]): string {
  let out = '';
  for (let i = 0; i < strings.length; i++) {
    out += strings[i];
    if (i < vals.length) out += String(vals[i]);
  }
  return out;
}

/**
 * Tagged template C/C++ compiler primitive:
 *   const unit = cc`int add(int a, int b) { return a + b; }`;
 *   const c11  = cc({ lang: 'c11', name: 'boot' })`...`;
 */
export function cc(strings: TemplateStringsArray, ...values: unknown[]): CompileUnit;
export function cc(opts: CompileUnitOptions): (strings: TemplateStringsArray, ...values: unknown[]) => CompileUnit;
export function cc(
  first: TemplateStringsArray | CompileUnitOptions,
  ...values: unknown[]
): CompileUnit | ((strings: TemplateStringsArray, ...vals: unknown[]) => CompileUnit) {
  if (Array.isArray(first) && 'raw' in first) {
    return new CompileUnit(assembleTemplate(first as TemplateStringsArray, values));
  }
  const opts = first as CompileUnitOptions;
  return (strings: TemplateStringsArray, ...vals: unknown[]) => new CompileUnit(assembleTemplate(strings, vals), opts);
}

/**
 * Tagged template native ASM compiler primitive (Intel syntax):
 *   const k = asm`...`;
 *   const avx2 = asm({ name: 'gemv', isaTier: 'x86_64-avx2' })`...`;
 */
export function asm(strings: TemplateStringsArray, ...values: unknown[]): AsmUnit;
export function asm(opts: Omit<CompileUnitOptions, 'lang'>): (strings: TemplateStringsArray, ...values: unknown[]) => AsmUnit;
export function asm(
  first: TemplateStringsArray | Omit<CompileUnitOptions, 'lang'>,
  ...values: unknown[]
): AsmUnit | ((strings: TemplateStringsArray, ...vals: unknown[]) => AsmUnit) {
  if (Array.isArray(first) && 'raw' in first) {
    return new AsmUnit(assembleTemplate(first as TemplateStringsArray, values));
  }
  const opts = first as Omit<CompileUnitOptions, 'lang'>;
  return (strings: TemplateStringsArray, ...vals: unknown[]) => new AsmUnit(assembleTemplate(strings, vals), opts);
}
