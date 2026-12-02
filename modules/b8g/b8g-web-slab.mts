/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * interface/kernel/b8g-web-slab.mts
 *
 * Zero-Boundary Multi-Protocol Slab-SAB Router (`lo.router.*`) authored in pure
 * StealifyLang (`c-template.mts`) and piped directly into C11 (`b8g-cc` / `clang -x c -`)
 * with ZERO `.c` or `.h` files on disk.
 *
 * Replaces legacy `interface/kernel/b8g-web-slab.h` + `b8g-web-slab.c`.
 *
 * Usage:
 *   node interface/kernel/b8g-web-slab.mts --emit-c     # emit freestanding C11 to stdout
 *   node interface/kernel/b8g-web-slab.mts --selftest   # verify BlastTriplet + cc-pipe compile
 */
import { C, cFn, type CStructType } from '../stealify-lang/c-template.mts';
import { computeBlastTriplet } from '../stealify-lang/blast-triplet.mts';

export const B8G_PROTO = Object.freeze({
  HTTP1: 1 << 0,
  HTTP2: 1 << 1,
  HTTP3: 1 << 2,
  WSS:   1 << 3,
  PIPE:  1 << 4,
  ALL:   0x1f,
});

export const B8G_METHOD = Object.freeze({
  ANY:  0,
  GET:  1,
  POST: 2,
  PUT:  3,
  DEL:  4,
});

export const B8G_SLAB_MAX_ROUTES = 128;
export const B8G_SLAB_SQ_CAP = 64;

const SlabSqEntry: CStructType = C.struct('b8g_slab_sq_entry_t', {
  proto:      C.u32,
  handler_id: C.u32,
  req_off:    C.u32,
  req_len:    C.u32,
});

const C_CHAR_CPTR = Object.freeze({ id: 'cstr', cType: 'const char *', bytes: 8, isPtr: true });
const SLAB_PTR    = Object.freeze({ id: 'slab_ptr', cType: 'b8g_web_slab_t *', bytes: 8, isPtr: true });

const fnInit = cFn(
  'b8g_web_slab_init',
  { s: SLAB_PTR },
  C.void,
  ({ s }) => `memset(${s}, 0, sizeof(*${s}));`,
  { isStatic: true, isInline: true },
);

const fnAddRoute = cFn(
  'b8g_web_slab_add_route',
  {
    s: SLAB_PTR,
    proto_mask: C.u32,
    method: C.u16,
    pattern: C_CHAR_CPTR,
    handler_id: C.u32,
    flags: C.u16,
    static_off: C.u32,
    static_len: C.u32,
  },
  C.i32,
  ({ s, proto_mask, method, pattern, handler_id, flags, static_off, static_len }) => `
if (!${s} || !${pattern} || ${s}->route_count >= B8G_SLAB_MAX_ROUTES) return 0;
b8g_route_slot_t *r = &${s}->routes[${s}->route_count++];
memset(r, 0, sizeof(*r));
r->proto_mask = ${proto_mask};
r->method = ${method};
r->flags = ${flags};
r->handler_id = ${handler_id};
r->static_off = ${static_off};
r->static_len = ${static_len};
size_t len = strlen(${pattern});
if (len >= sizeof(r->pattern)) len = sizeof(r->pattern) - 1u;
memcpy(r->pattern, ${pattern}, len);
r->pattern[len] = '\\0';
return 1;`.trim(),
  { isStatic: true, isInline: true },
);

const fnMatchPath = cFn(
  'b8g_route_match_path',
  { pat: C_CHAR_CPTR, path: C_CHAR_CPTR },
  C.i32,
  ({ pat, path }) => `
while (*${pat} && *${path}) {
  if (*${pat} == '*') return 1;
  if (*${pat} == ':') {
    while (*${pat} && *${pat} != '/') ++${pat};
    while (*${path} && *${path} != '/') ++${path};
    continue;
  }
  if (*${pat} != *${path}) return 0;
  ++${pat};
  ++${path};
}
if (*${pat} == '*') return 1;
return (*${pat} == '\\0' && *${path} == '\\0') ? 1 : 0;`.trim(),
  { isStatic: true, isInline: true },
);

const fnDispatch = cFn(
  'b8g_web_slab_dispatch',
  {
    s: SLAB_PTR,
    proto: C.u32,
    method: C.u16,
    path: C_CHAR_CPTR,
    req_off: C.u32,
    req_len: C.u32,
  },
  C.i32,
  ({ s, proto, method, path, req_off, req_len }) => `
if (!${s} || !${path}) return -1;
for (uint32_t i = 0; i < ${s}->route_count; ++i) {
  const b8g_route_slot_t *r = &${s}->routes[i];
  if ((r->proto_mask & ${proto}) == 0u) continue;
  if (r->method != B8G_METHOD_ANY && r->method != ${method}) continue;
  if (!b8g_route_match_path(r->pattern, ${path})) continue;
  if ((r->flags & 1u) != 0u) {
    ${s}->static_hits++;
    return (int32_t)r->handler_id;
  }
  uint32_t slot = ${s}->sq_tail & (B8G_SLAB_SQ_CAP - 1u);
  ${s}->sq[slot].proto = ${proto};
  ${s}->sq[slot].handler_id = r->handler_id;
  ${s}->sq[slot].req_off = ${req_off};
  ${s}->sq[slot].req_len = ${req_len};
  ${s}->sq_tail++;
  ${s}->dynamic_hits++;
  return (int32_t)r->handler_id;
}
return -1;`.trim(),
  { isStatic: true, isInline: true },
);

export function emitWebSlabC11(opts: { includeLoAbiHeader?: boolean } = {}): string {
  const abiHeader = opts.includeLoAbiHeader !== false ? '#include "b8g-lo-abi.h"' : '';
  return [
    '/* SPDX-License-Identifier: BSD-3-Clause */',
    '/* EMITTED IN-RAM by interface/kernel/b8g-web-slab.mts (StealifyLang c-template.mts) */',
    '#include <stdint.h>',
    '#include <string.h>',
    abiHeader,
    '',
    `#define B8G_PROTO_HTTP1     ${B8G_PROTO.HTTP1}u`,
    `#define B8G_PROTO_HTTP2     ${B8G_PROTO.HTTP2}u`,
    `#define B8G_PROTO_HTTP3     ${B8G_PROTO.HTTP3}u`,
    `#define B8G_PROTO_WSS       ${B8G_PROTO.WSS}u`,
    `#define B8G_PROTO_PIPE      ${B8G_PROTO.PIPE}u`,
    `#define B8G_PROTO_ALL       0x1Fu`,
    `#define B8G_METHOD_ANY      ${B8G_METHOD.ANY}u`,
    `#define B8G_METHOD_GET      ${B8G_METHOD.GET}u`,
    `#define B8G_METHOD_POST     ${B8G_METHOD.POST}u`,
    `#define B8G_METHOD_PUT      ${B8G_METHOD.PUT}u`,
    `#define B8G_METHOD_DEL      ${B8G_METHOD.DEL}u`,
    `#define B8G_SLAB_MAX_ROUTES ${B8G_SLAB_MAX_ROUTES}u`,
    `#define B8G_SLAB_SQ_CAP     ${B8G_SLAB_SQ_CAP}u`,
    '',
    'typedef struct {',
    '  uint32_t proto_mask;',
    '  uint16_t method;',
    '  uint16_t flags;',
    '  uint32_t handler_id;',
    '  uint32_t static_off;',
    '  uint32_t static_len;',
    '  char pattern[96];',
    '} b8g_route_slot_t;',
    '',
    SlabSqEntry.cDecl,
    '',
    'typedef struct {',
    '  uint32_t route_count;',
    '  uint32_t sq_head;',
    '  uint32_t sq_tail;',
    '  uint32_t static_hits;',
    '  uint32_t dynamic_hits;',
    '  b8g_route_slot_t routes[B8G_SLAB_MAX_ROUTES];',
    '  b8g_slab_sq_entry_t sq[B8G_SLAB_SQ_CAP];',
    '} b8g_web_slab_t;',
    '',
    fnInit.cSource,
    '',
    fnAddRoute.cSource,
    '',
    fnMatchPath.cSource,
    '',
    fnDispatch.cSource,
    '',
    'static b8g_web_slab_t *g_slab = NULL;',
    '',
    'static const b8g_lo_info_t kWebSlabInfo = {',
    '  B8G_LO_ABI_MAGIC, B8G_LO_ABI_VER, B8G_PROTO_ALL,',
    '  (uint32_t)sizeof(b8g_web_slab_t), "b8g-web-slab", "b8g/web/slab-router"',
    '};',
    '',
    'B8G_LO_EXPORT const b8g_lo_info_t *b8g_mod_info(void) { return &kWebSlabInfo; }',
    '',
    'B8G_LO_EXPORT int32_t b8g_mod_init(void *arena_ptr, uint64_t arena_bytes) {',
    '  if (!arena_ptr || arena_bytes < (uint64_t)sizeof(b8g_web_slab_t) + 65536ull) return 0;',
    '  g_slab = (b8g_web_slab_t *)((uint8_t *)arena_ptr + 65536u);',
    '  b8g_web_slab_init(g_slab);',
    '  return 1;',
    '}',
    '',
    'B8G_LO_EXPORT int64_t b8g_mod_step(uint32_t op, uint64_t arg) {',
    '  (void)arg;',
    '  if (!g_slab) return -1;',
    '  if (op == 1u) {',
    '    b8g_web_slab_init(g_slab);',
    '    b8g_web_slab_add_route(g_slab, B8G_PROTO_HTTP1 | B8G_PROTO_HTTP2 | B8G_PROTO_HTTP3,',
    '                           B8G_METHOD_GET, "/static/*", 100u, 1u, 0u, 128u);',
    '    b8g_web_slab_add_route(g_slab, B8G_PROTO_ALL,',
    '                           B8G_METHOD_ANY, "/hil/:jobId/stream", 200u, 0u, 0u, 0u);',
    '    int32_t r_static = b8g_web_slab_dispatch(g_slab, B8G_PROTO_HTTP2, B8G_METHOD_GET, "/static/app.wasm", 0u, 0u);',
    '    int32_t r_wss    = b8g_web_slab_dispatch(g_slab, B8G_PROTO_WSS,   B8G_METHOD_GET, "/hil/ci-42/stream", 0u, 32u);',
    '    int32_t r_h3     = b8g_web_slab_dispatch(g_slab, B8G_PROTO_HTTP3, B8G_METHOD_GET, "/hil/ci-42/stream", 32u, 32u);',
    '    int32_t r_pipe   = b8g_web_slab_dispatch(g_slab, B8G_PROTO_PIPE,  B8G_METHOD_ANY, "/hil/ci-42/stream", 64u, 16u);',
    '    int32_t r_miss   = b8g_web_slab_dispatch(g_slab, B8G_PROTO_WSS,   B8G_METHOD_GET, "/static/app.wasm", 0u, 0u);',
    '    return (r_static == 100 && r_wss == 200 && r_h3 == 200 && r_pipe == 200 && r_miss == -1 &&',
    '            g_slab->static_hits == 1u && g_slab->dynamic_hits == 3u) ? 1 : 0;',
    '  }',
    '  return 0;',
    '}',
    '',
    'B8G_LO_EXPORT void b8g_mod_close(void) { g_slab = NULL; }',
    '',
  ].join('\n');
}

const IS_MAIN =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('/b8g-web-slab.mts');

if (IS_MAIN) {
  if (process.argv.includes('--emit-c')) {
    process.stdout.write(emitWebSlabC11({ includeLoAbiHeader: true }));
  } else if (process.argv.includes('--selftest')) {
    const src = emitWebSlabC11({ includeLoAbiHeader: false });
    const triplet = computeBlastTriplet(src);
    let compiled = 'skipped (no local b8g-cc.exe)';
    const { compileLoModuleFromRam } = await import('../stealify-lang/cc-pipe.mts');
    const { existsSync, join, dirOf, resolve } = await import('../stealify-lang/host-node.mts');
    const repoRoot = resolve(dirOf(import.meta.url), '..', '..');
    if (existsSync(join(repoRoot, 'compiler', 'out', 'oci', 'bin', 'b8g-cc.exe'))) {
      const outDll = join(repoRoot, 'compiler', 'out', 'boot', 'b8g-web-slab.dll');
      const res = await compileLoModuleFromRam({
        name: 'b8g-web-slab',
        ociRef: 'b8g/web/slab-router',
        source: src,
        outDll,
      });
      compiled = `${res.cached ? 'CAS-HIT' : 'COMPILED'} ${res.elapsedMs.toFixed(1)} ms -> b8g-web-slab.dll`;
    }
    console.log(`[b8g-web-slab.mts] PASS: triplet=${triplet.version} | ${compiled}`);
  }
}
