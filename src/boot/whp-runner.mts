/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * kernel/modules/hyperv/whp-runner.mts — Decoupled Hyper-V WinHvPlatform.dll (VT-x) Runner.
 * Zero Win32/GDI display code: exposes `op=1` (headless multi-frame verification) and
 * `op=2` (persistent 1-frame step into `frame_out` for `stealify-display.dll`).
 */

export const WHP_RUNNER_C = [
  '#define WIN32_LEAN_AND_MEAN',
  '#include <windows.h>',
  '#include <WinHvPlatformDefs.h>',
  '#include <stdint.h>',
  '#include <string.h>',
  '#include <stdio.h>',
  'typedef void *WHV_PARTITION_HANDLE;',
  'typedef HRESULT (WINAPI *fn_CreatePartition)(WHV_PARTITION_HANDLE*);',
  'typedef HRESULT (WINAPI *fn_DeletePartition)(WHV_PARTITION_HANDLE);',
  'typedef HRESULT (WINAPI *fn_SetProp)(WHV_PARTITION_HANDLE, WHV_PARTITION_PROPERTY_CODE, const void*, uint32_t);',
  'typedef HRESULT (WINAPI *fn_Setup)(WHV_PARTITION_HANDLE);',
  'typedef HRESULT (WINAPI *fn_MapGpa)(WHV_PARTITION_HANDLE, void*, uint64_t, uint64_t, WHV_MAP_GPA_RANGE_FLAGS);',
  'typedef HRESULT (WINAPI *fn_CreateVp)(WHV_PARTITION_HANDLE, uint32_t, uint32_t);',
  'typedef HRESULT (WINAPI *fn_SetRegs)(WHV_PARTITION_HANDLE, uint32_t, const WHV_REGISTER_NAME*, uint32_t, const WHV_REGISTER_VALUE*);',
  'typedef HRESULT (WINAPI *fn_RunVp)(WHV_PARTITION_HANDLE, uint32_t, void*, uint32_t);',
  'typedef struct { uint32_t magic, ver, flags, arena_min; const char *name, *oci; } b8g_info_t;',
  'typedef struct { uint32_t status, exits, serial_len, final_rip, present_count, fb_w, fb_h, ring0_res, idt_loaded, hv_caps, max_frames, mouse_x, mouse_y, quit_req, gpu_cmd_count, rsv1; char path[256]; char stage2[256]; char bmp_out[256]; char serial[512]; uint8_t frame_out[640 * 360 * 4]; } whp_arena_t;',
  'static whp_arena_t *g_a = NULL;',
  'static WHV_PARTITION_HANDLE g_part = NULL;',
  'static uint8_t *g_mem = NULL;',
  'static uint8_t g_dlab = 0;',
  'static fn_RunVp g_pRunVp = NULL;',
  'static fn_SetRegs g_pSetRegs = NULL;',
  'static fn_DeletePartition g_pDelete = NULL;',
  'static const b8g_info_t g_i = { 0x33564742u, 1u, 1u, (uint32_t)sizeof(whp_arena_t), "b8g-whp-boot", "oci://stealify/modules/kernel-whp:3.0.0" };',
  'static void write_bmp32(const char *path, const uint8_t *bgra, uint32_t w, uint32_t h) {',
  '  FILE *f = fopen(path, "wb"); if (!f) return;',
  '  uint32_t img_bytes = w * h * 4u, file_bytes = 54u + img_bytes;',
  '  uint8_t hdr[54]; memset(hdr, 0, sizeof(hdr));',
  '  hdr[0] = \'B\'; hdr[1] = \'M\'; *(uint32_t*)(hdr + 2) = file_bytes; *(uint32_t*)(hdr + 10) = 54u;',
  '  *(uint32_t*)(hdr + 14) = 40u; *(int32_t*)(hdr + 18) = (int32_t)w; *(int32_t*)(hdr + 22) = -(int32_t)h;',
  '  *(uint16_t*)(hdr + 26) = 1u; *(uint16_t*)(hdr + 28) = 32u; *(uint32_t*)(hdr + 34) = img_bytes;',
  '  fwrite(hdr, 1, 54, f); fwrite(bgra, 1, img_bytes, f); fclose(f);',
  '}',
  '__declspec(dllexport) const b8g_info_t *b8g_mod_info(void) { return &g_i; }',
  '__declspec(dllexport) int32_t b8g_mod_init(void *a, uint64_t n) { if (!a || n < sizeof(whp_arena_t)) return -1; g_a = (whp_arena_t*)a; return 0; }',
  '__declspec(dllexport) void b8g_mod_close(void) {',
  '  if (g_part && g_pDelete) { g_pDelete(g_part); g_part = NULL; }',
  '  if (g_mem) { VirtualFree(g_mem, 0, MEM_RELEASE); g_mem = NULL; }',
  '  g_a = NULL;',
  '}',
  'static int whp_boot_init(uint32_t max_frames) {',
  '  const uint64_t RAM_BYTES = 4u * 1024u * 1024u;',
  '  HMODULE whp = LoadLibraryA("WinHvPlatform.dll"); if (!whp) return -2;',
  '  fn_CreatePartition pCreate = (fn_CreatePartition)GetProcAddress(whp, "WHvCreatePartition");',
  '  g_pDelete = (fn_DeletePartition)GetProcAddress(whp, "WHvDeletePartition");',
  '  fn_SetProp pSetProp = (fn_SetProp)GetProcAddress(whp, "WHvSetPartitionProperty");',
  '  fn_Setup pSetup = (fn_Setup)GetProcAddress(whp, "WHvSetupPartition");',
  '  fn_MapGpa pMapGpa = (fn_MapGpa)GetProcAddress(whp, "WHvMapGpaRange");',
  '  fn_CreateVp pCreateVp = (fn_CreateVp)GetProcAddress(whp, "WHvCreateVirtualProcessor");',
  '  g_pSetRegs = (fn_SetRegs)GetProcAddress(whp, "WHvSetVirtualProcessorRegisters");',
  '  g_pRunVp = (fn_RunVp)GetProcAddress(whp, "WHvRunVirtualProcessor");',
  '  if (!pCreate || !pSetup || !pMapGpa || !pCreateVp || !g_pSetRegs || !g_pRunVp) return -3;',
  '  g_mem = (uint8_t*)VirtualAlloc(NULL, RAM_BYTES, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);',
  '  if (!g_mem) return -5;',
  '  FILE *f = fopen(g_a->path, "rb"); if (!f) return -4;',
  '  size_t rd = fread(g_mem + 0x7C00, 1, 512, f); fclose(f);',
  '  if (rd != 512) return -6;',
  '  if (g_a->stage2[0]) {',
  '    FILE *f2 = fopen(g_a->stage2, "rb"); if (!f2) return -11;',
  '    fread(g_mem + 0x20000, 1, 65536, f2); fclose(f2);',
  '  }',
  '  if (FAILED(pCreate(&g_part))) return -7;',
  '  WHV_PARTITION_PROPERTY prop; memset(&prop, 0, sizeof(prop)); prop.ProcessorCount = 1;',
  '  pSetProp(g_part, WHvPartitionPropertyCodeProcessorCount, &prop, sizeof(prop));',
  '  if (FAILED(pSetup(g_part))) return -8;',
  '  if (FAILED(pMapGpa(g_part, g_mem, 0, RAM_BYTES, WHvMapGpaRangeFlagRead | WHvMapGpaRangeFlagWrite | WHvMapGpaRangeFlagExecute))) return -9;',
  '  if (FAILED(pCreateVp(g_part, 0, 0))) return -10;',
  '  WHV_REGISTER_NAME names[2] = { WHvX64RegisterCs, WHvX64RegisterRip };',
  '  WHV_REGISTER_VALUE vals[2]; memset(vals, 0, sizeof(vals));',
  '  vals[0].Segment.Base = 0; vals[0].Segment.Limit = 0xFFFF; vals[0].Segment.Selector = 0; vals[0].Segment.Attributes = 0x9B;',
  '  vals[1].Reg64 = 0x7C00;',
  '  g_pSetRegs(g_part, 0, names, 2, vals);',
  '  g_a->exits = 0; g_a->serial_len = 0; g_a->present_count = 0; g_a->fb_w = 0; g_a->fb_h = 0; g_a->ring0_res = 0; g_a->idt_loaded = 0; g_a->hv_caps = 0; g_a->status = 99; g_dlab = 0;',
  '  *(uint32_t*)(g_mem + 0x38040) = 240u; *(uint32_t*)(g_mem + 0x38044) = 160u; *(uint32_t*)(g_mem + 0x38048) = max_frames; *(uint32_t*)(g_mem + 0x3804C) = 0u; *(uint32_t*)(g_mem + 0x38050) = 0u;',
  '  return 0;',
  '}',
  '__declspec(dllexport) int64_t b8g_mod_step(uint32_t op, uint64_t arg) {',
  '  (void)arg; if (!g_a || (op != 1u && op != 2u && op != 3u)) return -1;',
  '  const uint64_t RAM_BYTES = 4u * 1024u * 1024u;',
  '  if (!g_part) { int irc = whp_boot_init((op == 2u || op == 3u) ? 0u : (g_a->max_frames ? g_a->max_frames : 4u)); if (irc != 0) return irc; }',
  '  if (op == 2u || op == 3u) { *(uint32_t*)(g_mem + 0x38040) = g_a->mouse_x; *(uint32_t*)(g_mem + 0x38044) = g_a->mouse_y; *(uint32_t*)(g_mem + 0x3804C) = g_a->quit_req; *(uint32_t*)(g_mem + 0x38050) = (op == 3u) ? 1u : 0u; }',
  '  for (uint32_t step = 0; step < 4096; step++) {',
  '    WHV_RUN_VP_EXIT_CONTEXT ctx; memset(&ctx, 0, sizeof(ctx));',
  '    if (FAILED(g_pRunVp(g_part, 0, &ctx, sizeof(ctx)))) { g_a->status = 2; break; }',
  '    g_a->exits++; g_a->final_rip = (uint32_t)ctx.VpContext.Rip;',
  '    if (ctx.ExitReason == WHvRunVpExitReasonX64IoPortAccess) {',
  '      int got_present = 0;',
  '      if (ctx.IoPortAccess.AccessInfo.IsWrite && ctx.IoPortAccess.PortNumber == 0x3FBu) {',
  '        g_dlab = (uint8_t)((ctx.IoPortAccess.Rax >> 7) & 1u);',
  '      } else if (ctx.IoPortAccess.AccessInfo.IsWrite && ctx.IoPortAccess.PortNumber == 0x3F8u && !g_dlab && g_a->serial_len + 1 < sizeof(g_a->serial)) {',
  '        g_a->serial[g_a->serial_len++] = (char)(ctx.IoPortAccess.Rax & 0xFFu);',
  '      } else if (ctx.IoPortAccess.AccessInfo.IsWrite && ctx.IoPortAccess.PortNumber == 0xB801u) {',
  '        /* Hardware GPU Doorbell: copy compact 32B command ring @ GPA 0x39000 into frame_out (zero pixel copy!) */',
  '        uint32_t cnt = *(uint32_t*)(g_mem + 0x38030); if (cnt > 256u) cnt = 256u;',
  '        g_a->gpu_cmd_count = cnt; g_a->present_count++;',
  '        g_a->fb_w = *(uint32_t*)(g_mem + 0x38004); g_a->fb_h = *(uint32_t*)(g_mem + 0x38008);',
  '        g_a->ring0_res = (uint32_t)(*(uint64_t*)(g_mem + 0x38020));',
  '        g_a->idt_loaded = *(uint32_t*)(g_mem + 0x38028); g_a->hv_caps = *(uint32_t*)(g_mem + 0x3802C);',
  '        memcpy(g_a->frame_out, g_mem + 0x39000, (size_t)cnt * 32u);',
  '        got_present = 1;',
  '      } else if (ctx.IoPortAccess.AccessInfo.IsWrite && ctx.IoPortAccess.PortNumber == 0xB800u) {',
  '        if (*(uint32_t*)(g_mem + 0x38000) == 0x42464742u) {',
  '          g_a->present_count++; g_a->fb_w = *(uint32_t*)(g_mem + 0x38004); g_a->fb_h = *(uint32_t*)(g_mem + 0x38008);',
  '          uint64_t fb_gpa = *(uint64_t*)(g_mem + 0x38010); g_a->ring0_res = (uint32_t)(*(uint64_t*)(g_mem + 0x38020));',
  '          g_a->idt_loaded = *(uint32_t*)(g_mem + 0x38028); g_a->hv_caps = *(uint32_t*)(g_mem + 0x3802C);',
  '          uint64_t fbytes = (uint64_t)g_a->fb_w * g_a->fb_h * 4u;',
  '          if (op == 2u && fbytes <= sizeof(g_a->frame_out) && fb_gpa + fbytes <= RAM_BYTES) {',
  '            memcpy(g_a->frame_out, g_mem + fb_gpa, (size_t)fbytes); got_present = 1;',
  '          } else {',
  '            *(uint32_t*)(g_mem + 0x38040) += 24u;',
  '            if (g_a->bmp_out[0] && fb_gpa + fbytes <= RAM_BYTES) write_bmp32(g_a->bmp_out, g_mem + fb_gpa, g_a->fb_w, g_a->fb_h);',
  '          }',
  '        }',
  '      }',
  '      WHV_REGISTER_NAME rname = WHvX64RegisterRip; WHV_REGISTER_VALUE rval; memset(&rval, 0, sizeof(rval));',
  '      rval.Reg64 = ctx.VpContext.Rip + ctx.VpContext.InstructionLength; g_pSetRegs(g_part, 0, &rname, 1, &rval);',
  '      if (got_present) return 0;',
  '    } else if (ctx.ExitReason == WHvRunVpExitReasonX64Halt) { g_a->status = 0; break; }',
  '    else { g_a->status = (uint32_t)ctx.ExitReason; break; }',
  '  }',
  '  g_a->serial[g_a->serial_len] = 0;',
  '  if (op == 1u) { if (g_part && g_pDelete) { g_pDelete(g_part); g_part = NULL; } if (g_mem) { VirtualFree(g_mem, 0, MEM_RELEASE); g_mem = NULL; } }',
  '  return (op == 2u || op == 3u) ? 1 : (int64_t)g_a->status;',
  '}',
  '',
].join('\n');

export function buildWhpRunner(ccDll: string, outPath: string): void {
  const cc = ffi.b8g(ccDll);
  const cab = new ArrayBuffer(cc.info().arenaMinBytes);
  const cdv = new DataView(cab);
  const cbytes = new Uint8Array(cab);
  const w = (off: number, max: number, s: string): number => {
    const n = Math.min(s.length, max - 1);
    for (let i = 0; i < n; i++) cbytes[off + i] = s.charCodeAt(i);
    cbytes[off + n] = 0;
    return n;
  };
  cc.init(cab);
  cdv.setUint32(8, 0, true);
  cdv.setUint32(12, 0, true);
  w(32, 256, outPath);
  w(544, 512, '');
  cdv.setUint32(16, w(1056, 262144, WHP_RUNNER_C), true);
  const crc = cc.step(1, 0n);
  cc.close();
  if (crc !== 0n) throw new Error('b8g-whp-boot.dll compile failed');
}
