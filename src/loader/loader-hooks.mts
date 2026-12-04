/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * stealify/lib/core/loader-hooks.mts — Folder Entrypoint Resolution & Specifier Loader Hooks.
 *
 * Canonical folder entrypoint priority:
 *   1. `stealify.json` — declarative truth (overrides .ts and .mts)
 *   2. `stealify.ts`   — 100% script (`runMain` as-is; can bootstrap & emit `stealify.json`)
 *   3. `stealify.mts`  — reusable ES module (`import`/`export`)
 */

import { TreeStream, type TreeNode } from '../streams/streams.mts';

export type EntrypointKind = 'json' | 'ts' | 'mts';

export interface ResolvedEntrypoint {
  readonly kind: EntrypointKind;
  readonly path: string;
}

export interface StealifyManifest {
  readonly name: string;
  readonly abi: 'b8g-v3';
  readonly entry?: string;
  readonly triplet?: string;
  readonly casRef?: string;
  readonly links?: readonly string[];
}

export class StealifyLoaderHooks {
  readonly #specifiers = new Map<string, string>();

  static readonly ENTRYPOINT_PRIORITY: readonly { readonly kind: EntrypointKind; readonly file: string }[] = [
    { kind: 'json', file: 'stealify.json' },
    { kind: 'ts',   file: 'stealify.ts' },
    { kind: 'mts',  file: 'stealify.mts' },
  ];

  register(specifier: string, targetPath: string): this {
    this.#specifiers.set(specifier, targetPath);
    return this;
  }

  resolve(specifier: string): string {
    return this.#specifiers.get(specifier) ?? specifier;
  }

  resolveFolder(dir: string, exists: (p: string) => boolean): ResolvedEntrypoint | null {
    const cleanDir = dir.replace(/[\\/]+$/, '');
    for (const cand of StealifyLoaderHooks.ENTRYPOINT_PRIORITY) {
      const full = cleanDir ? `${cleanDir}/${cand.file}` : cand.file;
      if (exists(full)) return { kind: cand.kind, path: full };
    }
    return null;
  }

  toGraphStream(rootName: string): TreeStream<string> {
    const root: TreeNode<string> = {
      key: rootName,
      value: 'loader-hooks',
      children: [...this.#specifiers.entries()].map(([k, v]) => ({ key: k, value: v })),
    };
    return new TreeStream(root);
  }
}
