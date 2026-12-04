/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * kernel/modules/core/asm-unit.mts — Pure `asm` Tagged Template & `AsmUnit` Compiler Class.
 * Zero `node:*` imports. Compiles Intel-syntax ASM directly via `stealify-cc.dll` over `globalThis.ffi`.
 */

export interface AsmBuildSpec {
  readonly outPath: string;
  readonly mode: number;
  readonly flags: string;
}

export class AsmUnit {
  readonly source: string;
  constructor(source: string) {
    this.source = source;
  }

  compile(ccDll: string, spec: AsmBuildSpec): { outPath: string; rc: number } {
    const cc = ffi.b8g(ccDll);
    const ab = new ArrayBuffer(cc.info().arenaMinBytes);
    const dv = new DataView(ab);
    const bytes = new Uint8Array(ab);
    const writeStr = (off: number, max: number, s: string): number => {
      const n = Math.min(s.length, max - 1);
      for (let i = 0; i < n; i++) bytes[off + i] = s.charCodeAt(i);
      bytes[off + n] = 0;
      return n;
    };
    cc.init(ab);
    dv.setUint32(8, spec.mode, true); // 0=shared, 1=exe, 2=freestanding/uefi/mbr
    dv.setUint32(12, 2, true);        // 2=asm (Intel-syntax)
    writeStr(32, 256, spec.outPath);
    writeStr(544, 512, spec.flags);
    dv.setUint32(16, writeStr(1056, 262144, this.source), true);
    const rc = cc.step(1, 0n);
    const logLen = dv.getUint32(20, true);
    let log = '';
    for (let i = 0; i < logLen; i++) log += String.fromCharCode(bytes[263200 + i]);
    cc.close();
    if (rc !== 0n) throw new Error('asm compile failed (' + spec.outPath + ', rc=' + rc + '):\n' + log);
    return { outPath: spec.outPath, rc: Number(rc) };
  }
}

export function asm(strings: TemplateStringsArray, ...vals: unknown[]): AsmUnit {
  let out = '';
  for (let i = 0; i < strings.raw.length; i++) {
    out += strings.raw[i];
    if (i < vals.length) out += String(vals[i]);
  }
  return new AsmUnit(out);
}
