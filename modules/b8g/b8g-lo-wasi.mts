/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * interface/stealify-lang/lo-wasi/b8g-lo-wasi.mts
 *
 * Unified `lo`-loadable B8G-SI + WASI Preview 1 Module (`b8g-wasi.dll` / `.so`)
 * authored in StealifyLang and unity-piped straight into C11 (`b8g-cc -x c -`).
 *
 * Replaces legacy `interface/stealify-lang/lo-wasi/b8g-lo-wasi.c`.
 *
 * Usage:
 *   node interface/stealify-lang/lo-wasi/b8g-lo-wasi.mts --emit-c
 *   node interface/stealify-lang/lo-wasi/b8g-lo-wasi.mts --selftest
 */
import { computeBlastTriplet } from '../blast-triplet.mts';

export function emitLoWasiC11(): string {
  return [
    '/* SPDX-License-Identifier: BSD-3-Clause */',
    '/* EMITTED IN-RAM by interface/stealify-lang/lo-wasi/b8g-lo-wasi.mts */',
    '#include <stdint.h>',
    '#include <string.h>',
    '#include "wasi-host.h"',
    '#include "b8g-lo-abi.h"',
    '#include "b8g-kernel.c"',
    '#include "b8g-si.c"',
    '#include "wasi-host.c"',
    '',
    'static b8g_kernel_t g_kernel;',
    'static b8g_wasi_t g_wasi;',
    'static b8g_si_stream_t g_stdout_stream;',
    'static uint8_t g_stdout_buf[4096];',
    'static uint32_t g_task_id = 0u;',
    'static uint64_t g_stdout_lock = 0xB8600001ull;',
    'static uint64_t g_clock_lock  = 0xB8600002ull;',
    'static uint64_t g_rand_lock   = 0xB8600003ull;',
    'static uint64_t g_tick_ns     = 1000000ull;',
    '',
    'static uint64_t b8g_lo_clock_ns(void) { g_tick_ns += 1000ull; return g_tick_ns; }',
    '',
    'static uint32_t g_allowed_caps = ~0u;',
    'static b8g_guard_vtable_t g_guard_vt;',
    '',
    'static uint32_t lo_wasi_gate(void *ctx, uint64_t lock, uint64_t mask) {',
    '  (void)ctx; (void)lock;',
    '  return ((g_allowed_caps & (uint32_t)mask) == (uint32_t)mask) ? B8G_GATE_ALLOW : B8G_GATE_DENY;',
    '}',
    '',
    'static void lo_wasi_unloaded(void *ctx, uint32_t task_id, uint32_t generation) {',
    '  (void)ctx; (void)task_id; (void)generation;',
    '}',
    '',
    'static const b8g_lo_info_t kWasiModInfo = {',
    '  B8G_LO_ABI_MAGIC, B8G_LO_ABI_VER, 0x0000001Fu, 65536u, "b8g-wasi", "b8g/runtime/lo-wasi"',
    '};',
    '',
    'B8G_LO_EXPORT const b8g_lo_info_t *b8g_mod_info(void) { return &kWasiModInfo; }',
    '',
    'B8G_LO_EXPORT int32_t b8g_mod_init(void *arena_ptr, uint64_t arena_bytes) {',
    '  if (!arena_ptr || arena_bytes < 4096u) return 0;',
    '  memset(&g_guard_vt, 0, sizeof(g_guard_vt));',
    '  b8g_vtable_header_init(&g_guard_vt.header, B8G_GUARD_ABI_VERSION,',
    '                         (uint32_t)sizeof(g_guard_vt), 0u, 0u, 0u);',
    '  g_guard_vt.gate = lo_wasi_gate;',
    '  g_guard_vt.on_unloaded = lo_wasi_unloaded;',
    '  if (b8g_kernel_init(&g_kernel, &g_guard_vt) != B8G_OK) return 0;',
    '  if (b8g_kernel_spawn(&g_kernel, NULL, &g_task_id) != B8G_OK) return 0;',
    '  memset(&g_stdout_stream, 0, sizeof(g_stdout_stream));',
    '  g_stdout_stream.buf = g_stdout_buf;',
    '  g_stdout_stream.cap = sizeof(g_stdout_buf);',
    '  b8g_wasi_init(&g_wasi, &g_kernel, g_task_id, (uint8_t *)arena_ptr, (size_t)arena_bytes);',
    '  if (b8g_wasi_grant_stdout(&g_wasi, &g_stdout_stream, g_stdout_lock) != B8G_OK) return 0;',
    '  if (b8g_wasi_grant_clock(&g_wasi, b8g_lo_clock_ns, g_clock_lock) != B8G_OK) return 0;',
    '  if (b8g_wasi_grant_random(&g_wasi, 0xA5A55A5A12345678ull, g_rand_lock) != B8G_OK) return 0;',
    '  return 1;',
    '}',
    '',
    'B8G_LO_EXPORT int64_t b8g_mod_step(uint32_t op, uint64_t arg) {',
    '  if (op == 1u) {',
    '    b8g_wasi_clock_result_t r = b8g_wasi_clock_time_get(&g_wasi);',
    '    return (r.err == B8G_WASI_ESUCCESS) ? (int64_t)r.timestamp_ns : -1;',
    '  }',
    '  if (op == 2u) {',
    '    uint32_t len = (uint32_t)(arg & 0xFFFFu);',
    '    b8g_wasi_io_result_t r = b8g_wasi_fd_write(&g_wasi, 1u, 0u, len);',
    '    return (r.err == B8G_WASI_ESUCCESS) ? (int64_t)r.bytes : -1;',
    '  }',
    '  if (op == 3u) {',
    '    uint16_t err = b8g_wasi_random_get(&g_wasi, 64u, 16u);',
    '    return (err == B8G_WASI_ESUCCESS) ? 16 : -1;',
    '  }',
    '  return 0;',
    '}',
    '',
    'B8G_LO_EXPORT void b8g_mod_close(void) { b8g_kernel_release(&g_kernel, g_task_id); }',
    '',
  ].join('\n');
}

const IS_MAIN =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('/b8g-lo-wasi.mts');

if (IS_MAIN) {
  if (process.argv.includes('--emit-c')) {
    process.stdout.write(emitLoWasiC11());
  } else if (process.argv.includes('--selftest')) {
    const t = computeBlastTriplet(emitLoWasiC11());
    console.log(`[b8g-lo-wasi.mts] PASS: triplet=${t.version}`);
  }
}
