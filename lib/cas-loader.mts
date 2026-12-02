/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * interface/stealify-lang/cas-loader.mts
 *
 * Native ESM `import ... from 'cas:<triplet|sha512|stack|path>'` Hook for `lo` & StealifyLang.
 *
 * Reflects every `cas:` import directly against `.awesome-oci/blobs/sha512/` and
 * `rolling-base.lock.mts` FIRST (zero `node_modules`, zero path coupling):
 *   - `import m from 'cas:<abi12>.<ast12>.<src12>'`  -> loads exact BlastTriplet blob from CAS
 *   - `import s from 'cas:awesome-os/rolling-base'`  -> loads immutable stack descriptor from lock
 *   - `import c from 'cas:interface/stealify-lang/constants.mts'` -> ingests & loads via CAS
 *
 * Usage:
 *   node --import ./interface/stealify-lang/cas-loader.mts <script.mts>
 *   node interface/stealify-lang/cas-loader.mts --selftest
 */
import {
  dirOf,
  existsSync,
  readFileSync,
  registerHooks,
  resolve,
} from './host-node.mts';
import { siIngestBytes, siLookup } from './b8g-si-ingest.mts';
import { stripTypeScript } from './ts-strip.mts';
import { AWESOME_OS_LOCK } from '../../distributions/rolling-base/rolling-base.lock.mts';

const REPO_ROOT = resolve(dirOf(import.meta.url), '..', '..');
const BLOB_CACHE = new Map<string, string>();
let registered = false;

function resolveCasSpecifier(specifier: string): { url: string; source: string } | null {
  if (!specifier.startsWith('cas:')) return null;
  const key = specifier.slice(4).replace(/^\/\//, '');

  /* 1. Stack/component label in AWESOME_OS_LOCK (e.g. `cas:awesome-os/rolling-base`) */
  const lockEntry = AWESOME_OS_LOCK.entries.find((e) => e.label === key);
  if (lockEntry) {
    const url = `cas-stack:///${encodeURIComponent(lockEntry.label)}`;
    const source = [
      `export const label = ${JSON.stringify(lockEntry.label)};`,
      `export const kind = ${JSON.stringify(lockEntry.kind)};`,
      `export const triplet = ${JSON.stringify(lockEntry.triplet)};`,
      `export const ociRef = ${JSON.stringify(lockEntry.ociRef)};`,
      `export const casUrl = ${JSON.stringify(lockEntry.casUrl)};`,
      `export const source = ${JSON.stringify(lockEntry.source)};`,
      `export default { label, kind, triplet, ociRef, casUrl, source };`,
    ].join('\n');
    return { url, source };
  }

  /* 2. Direct BlastTriplet / SHA-512 / URI lookup in `.awesome-oci/` */
  const hit = siLookup(key) ?? siLookup(`cas://${key}`);
  if (hit) {
    const raw = new TextDecoder('utf-8').decode(hit.bytes);
    const isTs = hit.record.uri.endsWith('.ts') || hit.record.uri.endsWith('.mts');
    const js = isTs ? stripTypeScript(raw).code : raw;
    return { url: `cas-blob:///${hit.record.sha512}.mjs`, source: js };
  }

  /* 3. Repo-relative source path -> auto-ingest into `.awesome-oci/` on first import */
  const absPath = resolve(REPO_ROOT, key);
  if (existsSync(absPath)) {
    const rawBytes = readFileSync(absPath) as Uint8Array;
    const rec = siIngestBytes(`cas://${key}`, `file://${key}`, rawBytes);
    const raw = new TextDecoder('utf-8').decode(rawBytes);
    const isTs = key.endsWith('.ts') || key.endsWith('.mts');
    const js = isTs ? stripTypeScript(raw).code : raw;
    return { url: `cas-blob:///${rec.sha512}.mjs`, source: js };
  }

  throw new Error(`[cas-loader] Unresolved CAS specifier '${specifier}' (not in .awesome-oci/ or lock)`);
}

export function registerCasLoader(): void {
  if (registered || typeof registerHooks !== 'function') return;
  registered = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('cas:')) {
        const hit = resolveCasSpecifier(specifier);
        if (hit) {
          BLOB_CACHE.set(hit.url, hit.source);
          return { url: hit.url, shortCircuit: true };
        }
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      const src = BLOB_CACHE.get(url);
      if (src !== undefined) {
        return { format: 'module', source: src, shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });
}

/* Auto-register when loaded via `--import` or imported directly */
registerCasLoader();

const IS_MAIN =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('/cas-loader.mts');

if (IS_MAIN && process.argv.includes('--selftest')) {
  /* 1. Import by exact BlastTriplet hash from `.awesome-oci/blobs/sha512/` */
  const demoSrc = new TextEncoder().encode('export const answer = () => 42;\n');
  const rec = siIngestBytes('cas://selftest/hello.mjs', 'in-memory', demoSrc);
  const m1 = (await import(`cas:${rec.triplet}`)) as { answer: () => number };
  if (m1.answer() !== 42) throw new Error('cas:<triplet> import failed');

  /* 2. Import immutable stack descriptor by human label */
  const m2 = (await import('cas:awesome-os/rolling-base')) as { triplet: string; ociRef: string };
  if (m2.triplet !== AWESOME_OS_LOCK.rollingBaseTriplet) {
    throw new Error(`cas:awesome-os/rolling-base triplet mismatch: ${m2.triplet}`);
  }

  /* 3. Import TypeScript `.mts` module via CAS (auto-ingested + ts-strip.mts) */
  const m3 = (await import('cas:interface/stealify-lang/constants.mts')) as { B8G_ARENA_MAGIC_V3: number };
  if (m3.B8G_ARENA_MAGIC_V3 !== 0x33564742) {
    throw new Error(`cas:constants.mts magic mismatch: ${m3.B8G_ARENA_MAGIC_V3}`);
  }

  console.log(
    `[cas-loader.mts] PASS: import('cas:${rec.triplet}')=42 | ` +
    `import('cas:awesome-os/rolling-base')=${m2.triplet} | ` +
    `import('cas:interface/stealify-lang/constants.mts')=0x${m3.B8G_ARENA_MAGIC_V3.toString(16).toUpperCase()}`,
  );
}
