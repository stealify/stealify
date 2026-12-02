/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * interface/stealify-lang/lo/lib/loader.mts
 *
 * Unified Clean JS API on `globalThis.lo`:
 *   - `lo.loader`  — ESM `cas:` hook + B8G-SI CAS lookup/ingest (`register`, `resolve`, `reverse`, `lookup`, `ingest`, `ingestDoc`)
 *   - `lo.module`  — Native `b8g-lo-abi.h` binary loader (`load`, `list`, `ensureStack`)
 *   - `lo.cas`     — BlastTriplet & lockfile reflection (`triplet`, `lock`)
 *   - `lo.c`       — Generic C11 templates & JS->C11 intrinsics (`C`, `fn`, `fromJs`, `template`, `module`)
 *   - `lo.caps`    — Fluent least-privilege capability builder
 *
 * `import ... from 'cas:...'` automatically dispatches:
 *   - JS/TS / Stack metadata -> `lo.loader`
 *   - Native `b8g-lo-abi.h` module (`awesome-os/vk-probe@win64`) -> `lo.module.load(...)`
 *
 * Usage:
 *   node --import ./interface/stealify-lang/lo/lib/loader.mts <app.mts>
 *   node interface/stealify-lang/lo/lib/loader.mts --selftest
 */
import {
  dirOf,
  existsSync,
  readFileSync,
  registerHooks,
  resolve,
} from '../../host-node.mts';
import { computeBlastTriplet } from '../../blast-triplet.mts';
import { siIngest, siIngestBytes, siIngestMarkdownBlocks, siLookup } from '../../b8g-si-ingest.mts';
import { ensureStack, ensureUnit, resolveByLabel, reverseResolve } from '../../stack-resolver.mts';
import { listLoModules } from '../../lo-loader.mts';
import { stripTypeScript } from '../../ts-strip.mts';
import { C, cFn, cFromJs, cModule, cTemplate } from '../../c-template.mts';
import { caps } from '../../stdlib.mts';
import {
  HOLO_PROTOCOL_SCHEMES,
  isUnifiedSpecifier,
  parseUnifiedSpecifier,
  PM_ECOSYSTEM_SCHEMES,
} from '../../specifier-protocol.mts';
import { AWESOME_OS_LOCK } from '../../../../distributions/rolling-base/rolling-base.lock.mts';

const REPO_ROOT = resolve(dirOf(import.meta.url), '..', '..', '..', '..');
const MODULE_CACHE = new Map<string, string>();
let hooksInstalled = false;

export const loModule = Object.freeze({
  /** Load (reflect in .awesome-oci -> remote CAS -> JIT ingest) a native b8g-lo-abi.h module. */
  load: (labelOrTriplet: string, opts?: { remoteCas?: boolean }) => ensureUnit(labelOrTriplet, opts),
  /** Materialize an entire native stack (e.g. `awesome-os/lo@win64`). */
  ensureStack: (stackLabel: string, opts?: { remoteCas?: boolean }) => ensureStack(stackLabel, opts),
  /** List all native `lo` module pins & their BlastTriplets. */
  list: () => listLoModules(),
});

function resolveCasEntry(specifier: string): { url: string; source: string } | null {
  if (!specifier.startsWith('cas:')) return null;
  const key = specifier.slice(4).replace(/^\/\//, '');

  /* 1. Native `b8g-lo-abi.h` module in lockfile -> route through `globalThis.lo.module.load()` */
  const lockEntry = AWESOME_OS_LOCK.entries.find((e) => e.label === key);
  if (lockEntry?.kind === 'module') {
    const url = `cas-native:///${encodeURIComponent(lockEntry.label)}`;
    const source = [
      `const loaded = await globalThis.lo.module.load(${JSON.stringify(lockEntry.label)});`,
      `export const kind = 'native';`,
      `export const label = loaded.label;`,
      `export const triplet = loaded.triplet;`,
      `export const ociRef = loaded.ociRef;`,
      `export const casPath = loaded.casPath;`,
      `export const status = loaded.status;`,
      `export default loaded;`,
    ].join('\n');
    return { url, source };
  }

  /* 2. Stack / component descriptor in lockfile */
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

  /* 3. Direct BlastTriplet / SHA-512 / URI in `.awesome-oci/` */
  const hit = siLookup(key) ?? siLookup(`cas://${key}`);
  if (hit) {
    const raw = new TextDecoder('utf-8').decode(hit.bytes);
    const isTs = hit.record.uri.endsWith('.ts') || hit.record.uri.endsWith('.mts');
    const js = isTs ? stripTypeScript(raw).code : raw;
    return { url: `cas-blob:///${hit.record.sha512}.mjs`, source: js };
  }

  /* 4. Repo-relative JS/TS source -> ingest into `.awesome-oci/` on first import */
  const absPath = resolve(REPO_ROOT, key);
  if (existsSync(absPath)) {
    const rawBytes = readFileSync(absPath) as Uint8Array;
    const rec = siIngestBytes(`cas://${key}`, `file://${key}`, rawBytes);
    const raw = new TextDecoder('utf-8').decode(rawBytes);
    const isTs = key.endsWith('.ts') || key.endsWith('.mts');
    const js = isTs ? stripTypeScript(raw).code : raw;
    return { url: `cas-blob:///${rec.sha512}.mjs`, source: js };
  }

  throw new Error(`[lo.loader] Unresolved specifier '${specifier}'`);
}

function resolveUnifiedEntry(specifier: string): { url: string; source: string } | null {
  if (specifier.startsWith('cas:')) return resolveCasEntry(specifier);
  if (!isUnifiedSpecifier(specifier)) return null;
  const parsed = parseUnifiedSpecifier(specifier, REPO_ROOT);
  const url = `cas-protocol:///${parsed.scheme}/${encodeURIComponent(parsed.target)}@${encodeURIComponent(parsed.version)}`;
  const source = [
    `export const scheme = ${JSON.stringify(parsed.scheme)};`,
    `export const category = ${JSON.stringify(parsed.category)};`,
    `export const target = ${JSON.stringify(parsed.target)};`,
    `export const version = ${JSON.stringify(parsed.version)};`,
    `export const triplet = ${JSON.stringify(parsed.triplet)};`,
    `export const ociRef = ${JSON.stringify(parsed.ociRef)};`,
    `export const shardTag = ${JSON.stringify(parsed.shardTag)};`,
    `export const localCasPath = ${JSON.stringify(parsed.localCasPath)};`,
    `export const localHit = ${JSON.stringify(parsed.localHit)};`,
    `export default { scheme, category, target, version, triplet, ociRef, shardTag, localCasPath, localHit };`,
  ].join('\n');
  return { url, source };
}

export function registerLoLoader(): void {
  if (hooksInstalled || typeof registerHooks !== 'function') return;
  hooksInstalled = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (isUnifiedSpecifier(specifier)) {
        const hit = resolveUnifiedEntry(specifier);
        if (hit) {
          MODULE_CACHE.set(hit.url, hit.source);
          return { url: hit.url, shortCircuit: true };
        }
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      const src = MODULE_CACHE.get(url);
      if (src !== undefined) {
        return { format: 'module', source: src, shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });
}

export const loLoader = Object.freeze({
  register: registerLoLoader,
  resolve: resolveByLabel,
  reverse: reverseResolve,
  lookup: siLookup,
  ingest: siIngest,
  ingestDoc: siIngestMarkdownBlocks,
  parseSpecifier: parseUnifiedSpecifier,
  schemes: Object.freeze([...HOLO_PROTOCOL_SCHEMES, ...PM_ECOSYSTEM_SCHEMES]),
});

export const loApi = Object.freeze({
  loader: loLoader,
  module: loModule,
  cas: Object.freeze({
    triplet: computeBlastTriplet,
    lock: AWESOME_OS_LOCK,
  }),
  c: Object.freeze({
    C,
    fn: cFn,
    fromJs: cFromJs,
    template: cTemplate,
    module: cModule,
  }),
  caps,
});

/* Attach cleanly to globalThis.lo without clobbering native host fields if present */
const g = globalThis as Record<string, unknown>;
const prevLo = (typeof g.lo === 'object' && g.lo !== null) ? (g.lo as Record<string, unknown>) : {};
g.lo = Object.freeze({ ...prevLo, ...loApi });
registerLoLoader();

const IS_MAIN =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('/lo/lib/loader.mts');

if (IS_MAIN && process.argv.includes('--selftest')) {
  const lo = g.lo as typeof loApi;
  /* 1. JS/Stack import via `cas:` -> routed to lo.loader */
  const rb = (await import('cas:awesome-os/rolling-base')) as { triplet: string };
  if (rb.triplet !== lo.cas.lock.rollingBaseTriplet) throw new Error('Stack cas: import mismatch');

  /* 2. Native b8g-lo-abi.h module import via `cas:` -> auto-routed to lo.module.load()! */
  let nativeStatus = 'skipped (non-win32)';
  if (process.platform === 'win32') {
    const vk = (await import('cas:awesome-os/vk-probe@win64')) as {
      kind: string;
      triplet: string;
      status: string;
    };
    if (vk.kind !== 'native') throw new Error('Expected native routing for vk-probe@win64');
    nativeStatus = `${vk.status} (${vk.triplet})`;
  }

  /* 3. Unified package-manager & Holo URI imports -> routed to awesome-os/awesome-oci */
  const npmPkg = (await import('npm:@awesome-os/b8g@rolling')) as { scheme: string; ociRef: string };
  const pacPkg = (await import('pacman:hyprland@rolling')) as { scheme: string; ociRef: string };
  const sysRes = (await import('system://local/monitor/desktop-omarchy')) as { scheme: string; ociRef: string };
  if (npmPkg.scheme !== 'npm' || pacPkg.scheme !== 'pacman' || sysRes.scheme !== 'system') {
    throw new Error('Unified specifier protocol ESM import mismatch');
  }

  console.log(
    `[lo/lib/loader.mts] PASS: globalThis.lo.{loader,module,cas,c,caps} ready (${lo.loader.schemes.length} schemes) | ` +
    `stack=${rb.triplet} | native=${nativeStatus} | npm=${npmPkg.ociRef}`,
  );
}
