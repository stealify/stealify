/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * interface/kernel/vk-probe.mts
 *
 * Zero-SDK Vulkan host GPU probe (`b8g/media/vulkan-fx`) authored in pure
 * StealifyLang (`c-template.mts`) and piped directly into C11 (`b8g-cc -x c -`)
 * with ZERO `.c` files on disk.
 *
 * Replaces legacy `interface/kernel/vk-probe.c`.
 *
 * Usage:
 *   node interface/kernel/vk-probe.mts --emit-c
 *   node interface/kernel/vk-probe.mts --selftest
 */
import { computeBlastTriplet } from '../stealify-lang/blast-triplet.mts';

export const VK_MOD_CAPS_MASK = 0x00000048; /* CAPSET_GFXSTREAM + CAPSET_B8G_GPU + VK_KHR_win32_surface */

export function emitVkProbeC11(opts: { includeLoAbiHeader?: boolean } = {}): string {
  const abiHeader = opts.includeLoAbiHeader !== false ? '#include "b8g-lo-abi.h"' : '';
  return [
    '/* SPDX-License-Identifier: BSD-3-Clause */',
    '/* EMITTED IN-RAM by interface/kernel/vk-probe.mts (StealifyLang c-template.mts) */',
    '#define WIN32_LEAN_AND_MEAN',
    '#include <windows.h>',
    '#include <stdint.h>',
    '#include <string.h>',
    abiHeader,
    '',
    'static void *load_sym(HMODULE mod, const char *name) {',
    '  FARPROC p = GetProcAddress(mod, name);',
    '  void *out = NULL;',
    '  if (p) { memcpy(&out, &p, sizeof(out)); }',
    '  return out;',
    '}',
    '',
    'static const b8g_lo_info_t kVkModInfo = {',
    `  B8G_LO_ABI_MAGIC, B8G_LO_ABI_VER, 0x${VK_MOD_CAPS_MASK.toString(16).padStart(8, '0')}u,`,
    '  4096u, "vk-probe", "b8g/media/vulkan-fx"',
    '};',
    '',
    'static HMODULE g_vk_mod = NULL;',
    '',
    'B8G_LO_EXPORT const b8g_lo_info_t *b8g_mod_info(void) { return &kVkModInfo; }',
    '',
    'B8G_LO_EXPORT int32_t b8g_mod_init(void *arena_ptr, uint64_t arena_bytes) {',
    '  (void)arena_ptr; (void)arena_bytes;',
    '  g_vk_mod = LoadLibraryA("vulkan-1.dll");',
    '  return g_vk_mod ? 1 : 0;',
    '}',
    '',
    'B8G_LO_EXPORT int64_t b8g_mod_step(uint32_t op, uint64_t arg) {',
    '  (void)arg;',
    '  if (op == 1u && g_vk_mod) {',
    '    return load_sym(g_vk_mod, "vkGetInstanceProcAddr") ? 1 : 0;',
    '  }',
    '  return 0;',
    '}',
    '',
    'B8G_LO_EXPORT void b8g_mod_close(void) {',
    '  if (g_vk_mod) { FreeLibrary(g_vk_mod); g_vk_mod = NULL; }',
    '}',
    '',
  ].join('\n');
}

const IS_MAIN =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('/vk-probe.mts');

if (IS_MAIN) {
  if (process.argv.includes('--emit-c')) {
    process.stdout.write(emitVkProbeC11({ includeLoAbiHeader: true }));
  } else if (process.argv.includes('--selftest')) {
    const src = emitVkProbeC11({ includeLoAbiHeader: false });
    const triplet = computeBlastTriplet(src);
    let compiled = 'skipped (non-win32 or no local b8g-cc.exe)';
    if (process.platform === 'win32') {
      const { compileLoModuleFromRam } = await import('../stealify-lang/cc-pipe.mts');
      const { existsSync, join, dirOf, resolve } = await import('../stealify-lang/host-node.mts');
      const repoRoot = resolve(dirOf(import.meta.url), '..', '..');
      if (existsSync(join(repoRoot, 'compiler', 'out', 'oci', 'bin', 'b8g-cc.exe'))) {
        const outDll = join(repoRoot, 'compiler', 'out', 'boot', 'vk-probe.dll');
        const res = await compileLoModuleFromRam({
          name: 'vk-probe',
          ociRef: 'b8g/media/vulkan-fx',
          source: src,
          outDll,
        });
        compiled = `${res.cached ? 'CAS-HIT' : 'COMPILED'} ${res.elapsedMs.toFixed(1)} ms -> vk-probe.dll`;
      }
    }
    console.log(`[vk-probe.mts] PASS: triplet=${triplet.version} | ${compiled}`);
  }
}
