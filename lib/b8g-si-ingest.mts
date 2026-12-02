/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * interface/stealify-lang/b8g-si-ingest.mts
 *
 * Unified B8G-SI Lookup (`CAS_READ`) & Upstream Ingestion (`STREAM_PUSH`) Layer.
 *
 * Enables zero-V8, zero-git reverse bootstrap by reflecting every lookup against
 * `.awesome-oci/blobs/sha512/` FIRST, and on miss streaming raw upstream source
 * files directly from:
 *   - `github://<owner>/<repo>@<ref>/<path>`
 *   - `googlesource://<host>/<repo>@<ref>/<path>` (Gitiles `?format=TEXT` base64)
 *   - `oci://<owner>/<repo>/<tag>/<asset>`
 *   - `cas://<sha512-or-triplet>`
 *
 * Every ingested source file is indexed by SHA-512 + `BlastTriplet` (`<abi12>.<ast12>.<src12>`)
 * in `.awesome-oci/index/ingest-index.json`, and `emitB8gSiIngestC11()` emits the
 * matching zero-V8 native C11 `b8g-lo-abi.h` ring-buffer module for `lo`.
 *
 * Usage:
 *   node interface/stealify-lang/b8g-si-ingest.mts --selftest
 *   node interface/stealify-lang/b8g-si-ingest.mts --ingest googlesource://chromium/v8/v8@main/include/v8-version.h
 *   node interface/stealify-lang/b8g-si-ingest.mts --lookup <uri-or-triplet-or-sha512>
 */
import {
  dirOf,
  existsSync,
  join,
  mkdirSync,
  readFileSync,
  resolve,
  resolveOciRoot,
  sha512Hex,
  writeFileSync,
} from './host-node.mts';
import { computeBlastTriplet } from './blast-triplet.mts';

export interface IngestRecord {
  readonly uri: string;
  readonly resolvedUrl: string;
  readonly sha512: string;
  readonly triplet: string;
  readonly ociRef: string;
  readonly bytes: number;
  readonly blobPath: string;
}

export interface IngestResult extends IngestRecord {
  readonly status: 'LOCAL-HIT' | 'INGESTED';
  readonly elapsedMs: number;
}

const REPO_ROOT = resolve(dirOf(import.meta.url), '..', '..');
const OCI_ROOT = resolveOciRoot(REPO_ROOT);
const BLOBS_SHA512_DIR = join(OCI_ROOT, 'blobs', 'sha512');
const INGEST_INDEX_PATH = join(OCI_ROOT, 'index', 'ingest-index.json');
const OCI_REGISTRY = 'ghcr.io/awesome-os/awesome-oci';

function loadIngestIndex(): Record<string, IngestRecord> {
  if (!existsSync(INGEST_INDEX_PATH)) return {};
  try {
    return JSON.parse(readFileSync(INGEST_INDEX_PATH, 'utf8') as string) as Record<string, IngestRecord>;
  } catch {
    return {};
  }
}

function saveIngestIndex(index: Record<string, IngestRecord>): void {
  mkdirSync(resolve(INGEST_INDEX_PATH, '..'), { recursive: true });
  writeFileSync(INGEST_INDEX_PATH, JSON.stringify(index, null, 2) + '\n', 'utf8');
}

/** Resolve canonical upstream URI -> HTTPS fetch URL + decoding mode. */
export function resolveUpstreamUri(uri: string): { url: string; base64: boolean } {
  if (uri.startsWith('github://')) {
    /* github://owner/repo@ref/path/to/file */
    const rest = uri.slice('github://'.length);
    const atIdx = rest.indexOf('@');
    if (atIdx === -1) throw new Error(`Invalid github:// URI (missing @ref): ${uri}`);
    const ownerRepo = rest.slice(0, atIdx);
    const afterAt = rest.slice(atIdx + 1);
    const slashIdx = afterAt.indexOf('/');
    if (slashIdx === -1) throw new Error(`Invalid github:// URI (missing /path): ${uri}`);
    const ref = afterAt.slice(0, slashIdx);
    const filePath = afterAt.slice(slashIdx + 1);
    return { url: `https://raw.githubusercontent.com/${ownerRepo}/${ref}/${filePath}`, base64: false };
  }
  if (uri.startsWith('googlesource://')) {
    /* googlesource://chromium/v8/v8@main/include/v8-version.h */
    const rest = uri.slice('googlesource://'.length);
    const hostSlash = rest.indexOf('/');
    const atIdx = rest.indexOf('@');
    if (hostSlash === -1 || atIdx === -1) {
      throw new Error(`Invalid googlesource:// URI (expected host/repo@ref/path): ${uri}`);
    }
    const host = rest.slice(0, hostSlash);
    const repo = rest.slice(hostSlash + 1, atIdx);
    const afterAt = rest.slice(atIdx + 1);
    const pathSlash = afterAt.indexOf('/');
    if (pathSlash === -1) throw new Error(`Invalid googlesource:// URI (missing /path): ${uri}`);
    const ref = afterAt.slice(0, pathSlash);
    const filePath = afterAt.slice(pathSlash + 1);
    return {
      url: `https://${host}.googlesource.com/${repo}/+/${ref}/${filePath}?format=TEXT`,
      base64: true,
    };
  }
  if (uri.startsWith('oci://')) {
    /* oci://owner/repo/tag/asset */
    const parts = uri.slice('oci://'.length).split('/');
    if (parts.length < 4) throw new Error(`Invalid oci:// URI: ${uri}`);
    const [owner, repo, tag, ...assetParts] = parts;
    return {
      url: `https://github.com/${owner}/${repo}/releases/download/${tag}/${assetParts.join('/')}`,
      base64: false,
    };
  }
  throw new Error(`Unsupported upstream URI scheme: ${uri}`);
}

/** B8G_SI_OP_CAS_READ: reflect lookup in `.awesome-oci/` by URI, BlastTriplet, or SHA-512 prefix. */
export function siLookup(key: string): { record: IngestRecord; bytes: Uint8Array } | null {
  const q = key.trim();
  const index = loadIngestIndex();
  const rec =
    index[q] ??
    Object.values(index).find(
      (r) =>
        r.triplet === q ||
        r.triplet.startsWith(q) ||
        r.sha512.startsWith(q.toLowerCase()),
    );
  if (!rec) return null;
  const absBlob = existsSync(rec.blobPath) ? rec.blobPath : join(OCI_ROOT, rec.blobPath.replace(/^\.awesome-oci[\\/]/, ''));
  if (!existsSync(absBlob)) return null;
  return { record: rec, bytes: readFileSync(absBlob) as Uint8Array };
}

/** B8G_SI_OP_STREAM_PUSH: ingest raw bytes directly into `.awesome-oci/blobs/sha512/` + BlastTriplet index. */
export function siIngestBytes(uri: string, resolvedUrl: string, rawBytes: Uint8Array): IngestRecord {
  const sha512 = sha512Hex(rawBytes);
  const text = new TextDecoder('utf-8', { fatal: false }).decode(rawBytes);
  const bt = computeBlastTriplet(text);
  const blobRel = `.awesome-oci/blobs/sha512/${sha512}`;
  const blobAbs = join(BLOBS_SHA512_DIR, sha512);
  mkdirSync(BLOBS_SHA512_DIR, { recursive: true });
  if (!existsSync(blobAbs)) {
    writeFileSync(blobAbs, rawBytes);
  }
  const record: IngestRecord = {
    uri,
    resolvedUrl,
    sha512,
    triplet: bt.version,
    ociRef: `${OCI_REGISTRY}:${bt.version}`,
    bytes: rawBytes.byteLength,
    blobPath: blobRel,
  };
  const index = loadIngestIndex();
  index[uri] = record;
  saveIngestIndex(index);
  return record;
}

export interface DocBlockRecord extends IngestRecord {
  readonly blockIndex: number;
  readonly lang: string;
  readonly lineStart: number;
}

/**
 * Ingest every fenced code block (```lang ... ```) in a Markdown/Notebook file
 * into `.awesome-oci/blobs/sha512/` with its own deterministic BlastTriplet.
 * Editing prose outside code fences leaves all block triplets untouched.
 */
export function siIngestMarkdownBlocks(relOrAbsPath: string): readonly DocBlockRecord[] {
  const absPath = resolve(REPO_ROOT, relOrAbsPath);
  const relPath = absPath.startsWith(REPO_ROOT)
    ? absPath.slice(REPO_ROOT.length + 1).replace(/\\/g, '/')
    : relOrAbsPath.replace(/\\/g, '/');
  const lines = (readFileSync(absPath, 'utf8') as string).split(/\r?\n/);
  const blocks: DocBlockRecord[] = [];
  let inFence = false;
  let fenceLang = '';
  let fenceStart = 0;
  let buf: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inFence) {
      const m = /^```([A-Za-z0-9_+-]*)/.exec(line.trim());
      if (m) {
        inFence = true;
        fenceLang = m[1] || 'text';
        fenceStart = i + 1;
        buf = [];
      }
    } else if (line.trim().startsWith('```')) {
      const code = buf.join('\n').trim();
      if (code.length > 0) {
        const idx = blocks.length;
        const uri = `doc://${relPath}#block-${idx}:${fenceLang}`;
        const raw = new TextEncoder().encode(code + '\n');
        const rec = siIngestBytes(uri, `file://${relPath}#L${fenceStart}`, raw);
        blocks.push({ ...rec, blockIndex: idx, lang: fenceLang, lineStart: fenceStart });
      }
      inFence = false;
    } else {
      buf.push(line);
    }
  }
  return blocks;
}

/**
 * Lookup-First Upstream Ingestor:
 *   1. Reflect in `.awesome-oci/` first (LOCAL-HIT < 0.5 ms, zero network)
 *   2. On miss, stream upstream (`github://`, `googlesource://`, `oci://`) -> SHA-512 + BlastTriplet ingest
 */
export async function siIngest(uri: string, opts: { force?: boolean } = {}): Promise<IngestResult> {
  const t0 = performance.now();
  if (!opts.force) {
    const hit = siLookup(uri);
    if (hit) {
      return { ...hit.record, status: 'LOCAL-HIT', elapsedMs: performance.now() - t0 };
    }
  }
  const { url, base64 } = resolveUpstreamUri(uri);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`siIngest HTTP ${res.status} for ${url}`);
  let rawBytes: Uint8Array;
  if (base64) {
    const b64 = (await res.text()).replace(/\s+/g, '');
    rawBytes = Uint8Array.from(Buffer.from(b64, 'base64'));
  } else {
    rawBytes = new Uint8Array(await res.arrayBuffer());
  }
  const record = siIngestBytes(uri, url, rawBytes);
  return { ...record, status: 'INGESTED', elapsedMs: performance.now() - t0 };
}

/**
 * Zero-V8 Native C11 `b8g-lo-abi.h` Mirror (`b8g-si-ingest.dll` / `.so`):
 * Fixed-slot in-RAM `B8G_ARENA_V1` CAS lookup + stream-ingest ring for bare-metal
 * & reverse-bootstrap execution before V8 is loaded.
 */
export function emitB8gSiIngestC11(opts: { includeLoAbiHeader?: boolean } = {}): string {
  const abiHeader = opts.includeLoAbiHeader !== false ? '#include "b8g-lo-abi.h"' : '';
  return [
    '/* SPDX-License-Identifier: BSD-3-Clause */',
    '/* EMITTED IN-RAM by interface/stealify-lang/b8g-si-ingest.mts (Zero-V8 B8G-SI Ingestor) */',
    '#include <stdint.h>',
    '#include <string.h>',
    abiHeader,
    '',
    '#define B8G_SI_INGEST_SLOTS 64u',
    'typedef struct {',
    '  uint64_t triplet_abi;',
    '  uint64_t triplet_ast;',
    '  uint64_t triplet_src;',
    '  uint32_t blob_off;',
    '  uint32_t blob_len;',
    '} b8g_si_cas_slot_t;',
    '',
    'typedef struct {',
    '  uint32_t count;',
    '  uint32_t hits;',
    '  uint32_t misses;',
    '  uint32_t ingested;',
    '  b8g_si_cas_slot_t slots[B8G_SI_INGEST_SLOTS];',
    '} b8g_si_ingest_ring_t;',
    '',
    'static b8g_si_ingest_ring_t *g_ring = NULL;',
    'static const b8g_lo_info_t kSiIngestInfo = {',
    '  B8G_LO_ABI_MAGIC, B8G_LO_ABI_VER, 0x0000001Fu,',
    '  (uint32_t)sizeof(b8g_si_ingest_ring_t), "b8g-si-ingest", "b8g/si/ingest-cas"',
    '};',
    '',
    'static int32_t si_cas_lookup(uint64_t abi, uint64_t src) {',
    '  if (!g_ring) return -1;',
    '  for (uint32_t i = 0; i < g_ring->count; ++i) {',
    '    if (g_ring->slots[i].triplet_abi == abi && g_ring->slots[i].triplet_src == src) {',
    '      g_ring->hits++;',
    '      return (int32_t)i;',
    '    }',
    '  }',
    '  g_ring->misses++;',
    '  return -1;',
    '}',
    '',
    'static int32_t si_stream_ingest(uint64_t abi, uint64_t ast, uint64_t src, uint32_t off, uint32_t len) {',
    '  if (!g_ring || g_ring->count >= B8G_SI_INGEST_SLOTS) return -1;',
    '  int32_t existing = si_cas_lookup(abi, src);',
    '  if (existing >= 0) return existing;',
    '  uint32_t idx = g_ring->count++;',
    '  g_ring->slots[idx].triplet_abi = abi;',
    '  g_ring->slots[idx].triplet_ast = ast;',
    '  g_ring->slots[idx].triplet_src = src;',
    '  g_ring->slots[idx].blob_off = off;',
    '  g_ring->slots[idx].blob_len = len;',
    '  g_ring->ingested++;',
    '  return (int32_t)idx;',
    '}',
    '',
    'B8G_LO_EXPORT const b8g_lo_info_t *b8g_mod_info(void) { return &kSiIngestInfo; }',
    'B8G_LO_EXPORT int32_t b8g_mod_init(void *arena_ptr, uint64_t arena_bytes) {',
    '  if (!arena_ptr || arena_bytes < (uint64_t)sizeof(b8g_si_ingest_ring_t) + 131072ull) return 0;',
    '  g_ring = (b8g_si_ingest_ring_t *)((uint8_t *)arena_ptr + 131072u);',
    '  memset(g_ring, 0, sizeof(*g_ring));',
    '  return 1;',
    '}',
    'B8G_LO_EXPORT int64_t b8g_mod_step(uint32_t op, uint64_t arg) {',
    '  if (!g_ring) return -1;',
    '  if (op == 1u) {',
    '    int32_t s0 = si_stream_ingest(0x1111ull, 0x2222ull, arg ? arg : 0x3333ull, 0u, 64u);',
    '    int32_t s1 = si_cas_lookup(0x1111ull, arg ? arg : 0x3333ull);',
    '    return (s0 == 0 && s1 == 0 && g_ring->ingested == 1u && g_ring->hits == 1u) ? 1 : 0;',
    '  }',
    '  return (int64_t)g_ring->count;',
    '}',
    'B8G_LO_EXPORT void b8g_mod_close(void) { g_ring = NULL; }',
    '',
  ].join('\n');
}

const IS_MAIN =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('/b8g-si-ingest.mts');

if (IS_MAIN) {
  const args = process.argv.slice(2);
  if (args.includes('--selftest')) {
    /* 1. URI resolver tests */
    const gUrl = resolveUpstreamUri('googlesource://chromium/v8/v8@main/include/v8-version.h');
    const ghUrl = resolveUpstreamUri('github://awesome-os/repositorys@main/kernel/b8g-kernel.h');
    if (!gUrl.base64 || !gUrl.url.includes('chromium.googlesource.com/v8/v8/+/main/include/v8-version.h?format=TEXT')) {
      throw new Error(`googlesource URI mismatch: ${gUrl.url}`);
    }
    if (ghUrl.base64 || !ghUrl.url.includes('raw.githubusercontent.com/awesome-os/repositorys/main/kernel/b8g-kernel.h')) {
      throw new Error(`github URI mismatch: ${ghUrl.url}`);
    }

    /* 2. Offline B8G-SI STREAM_PUSH -> CAS_READ roundtrip */
    const sample = new TextEncoder().encode('#define V8_MAJOR_VERSION 13\nint v8_ver(void) { return 13; }\n');
    const rec = siIngestBytes('cas://selftest/v8-version.h', 'in-memory', sample);
    const hit = siLookup(rec.triplet.slice(0, 12));
    if (!hit || hit.record.sha512 !== rec.sha512) throw new Error('siLookup reverse-triplet failed');

    /* 3. Native zero-V8 C11 compile check via cc-pipe.mts when b8g-cc.exe exists */
    const cSrc = emitB8gSiIngestC11({ includeLoAbiHeader: false });
    const cTriplet = computeBlastTriplet(cSrc);
    let compiled = 'skipped (no local b8g-cc.exe)';
    const b8gCc = join(REPO_ROOT, 'compiler', 'out', 'oci', 'bin', 'b8g-cc.exe');
    if (existsSync(b8gCc)) {
      const { compileLoModuleFromRam } = await import('./cc-pipe.mts');
      const outDll = join(REPO_ROOT, 'compiler', 'out', 'boot', 'b8g-si-ingest.dll');
      const res = await compileLoModuleFromRam({ name: 'b8g-si-ingest', ociRef: 'b8g/si/ingest-cas', source: cSrc, outDll });
      compiled = `${res.cached ? 'CAS-HIT' : 'COMPILED'} ${res.elapsedMs.toFixed(1)} ms -> b8g-si-ingest.dll`;
    }

    console.log(`[b8g-si-ingest.mts] PASS: c11=${cTriplet.version} roundtrip=${rec.triplet} | ${compiled}`);
  } else if (args[0] === '--ingest-doc' && args[1]) {
    const blocks = siIngestMarkdownBlocks(args[1]);
    console.log(`[b8g-si-ingest.mts] DOC INGESTED: ${args[1]} (${blocks.length} fenced code blocks)`);
    for (const b of blocks) {
      console.log(`  [#${b.blockIndex} L${b.lineStart} ${b.lang.padEnd(10)}] ${b.triplet} (${b.bytes} B)`);
    }
  } else if (args[0] === '--ingest' && args[1]) {
    const r = await siIngest(args[1], { force: args.includes('--force') });
    console.log(`[${r.status}] ${r.uri} -> triplet=${r.triplet} bytes=${r.bytes} (${r.elapsedMs.toFixed(1)} ms) -> ${r.blobPath}`);
  } else if (args[0] === '--lookup' && args[1]) {
    const hit = siLookup(args[1]);
    console.log(JSON.stringify(hit ? hit.record : null, null, 2));
  } else if (args.includes('--emit-c')) {
    process.stdout.write(emitB8gSiIngestC11({ includeLoAbiHeader: true }));
  }
}
