/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * interface/stealify-lang/lo-loader.mts
 *
 * StealifyLang `lo` / `inmem-linker` Dynamic Module Composer.
 * Resolves `loModule` (.dll / .so) pins from `distributions/rolling-base/rolling-base.manifest.json`
 * so StealifyLang scripts compose native C11 B8G modules (`whp-linux`, `b8g-display-win32`, etc.)
 * in ONE shared RAM address space (`B8G_ARENA_V1`) via `b8g-lo-abi.h`.
 */
import {
  dirOf,
  existsSync,
  resolve,
} from './host-node.mts';
import { resolveRollingBaseManifest } from '../../distributions/rolling-base/rolling-base.manifest.mts';

export interface LoModulePin {
  readonly id: string;
  readonly ociRef: string;
  readonly triplet: string;
  readonly loModule: string;
  readonly absPath: string;
  readonly ready: boolean;
}

const HERE = dirOf(import.meta.url);
const REPO_ROOT = resolve(HERE, '..', '..');

export function listLoModules(): LoModulePin[] {
  const data = resolveRollingBaseManifest();
  const out: LoModulePin[] = [];
  for (const c of data.components) {
    if (!c.loModule) continue;
    const absPath = resolve(REPO_ROOT, c.loModule);
    out.push({
      id: c.id,
      ociRef: c.ociRef,
      triplet: c.triplet,
      loModule: c.loModule,
      absPath,
      ready: existsSync(absPath),
    });
  }
  return out;
}

if (import.meta.url.endsWith(process.argv[1]?.replace(/\\/g, '/') ?? '')) {
  const mods = listLoModules();
  console.log(`[lo-loader] ${mods.length} dynamically linkable B8G C-ABI module(s) (b8g-lo-abi.h):`);
  for (const m of mods) {
    console.log(`  [${m.ready ? 'READY  ' : 'PENDING'}] ${m.id.padEnd(20)} ref=${m.ociRef.padEnd(22)} -> ${m.loModule}`);
  }
}
