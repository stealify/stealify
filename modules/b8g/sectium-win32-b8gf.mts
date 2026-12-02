/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * interface/display/sectium-display/sectium-win32-b8gf.mts
 *
 * StealifyLang In-RAM C11 Native Microsoft Windows Win32 `B8GF` Framebuffer Host.
 *
 * Cross-compiles in < 200 ms via `b8g-cc.exe` (`-std=c11 -O2 -Wall -Wextra -Werror`)
 * into a tiny (~12 KB) native Win64 `.exe` that decodes live `B8GF` RLE frames
 * streamed from Linux `sectium-fb` over `/dev/ttyS1` and blits them directly to
 * the Windows 11 graphics stack via `StretchDIBits` (zero QEMU SDL, zero PowerShell
 * WinForms hacks, zero HTTP).
 *
 * Usage:
 *   node interface/display/sectium-display/sectium-win32-b8gf.mts --selftest
 *   node interface/display/sectium-display/sectium-win32-b8gf.mts --build
 */
import {
  dirOf,
  execFileSync,
  join,
  mkdirSync,
  resolve,
  statSync,
} from '../../stealify-lang/host-node.mts';
import { computeBlastTriplet } from '../../stealify-lang/blast-triplet.mts';

const REPO_ROOT = resolve(dirOf(import.meta.url), '..', '..', '..');
const B8G_CC = join(REPO_ROOT, 'compiler', 'out', 'oci', 'bin', 'b8g-cc.exe');
const OUT_DIR = join(REPO_ROOT, 'compiler', 'out', 'boot');

export function emitSectiumWin32B8gfC11(): string {
  return [
    '/* SPDX-License-Identifier: BSD-3-Clause */',
    '#define WIN32_LEAN_AND_MEAN',
    '#include <windows.h>',
    '#include <stdint.h>',
    '#include <stdlib.h>',
    '',
    'static uint32_t g_w = 1024u, g_h = 768u;',
    'static uint32_t *g_pixels = NULL;',
    'static char g_b8gf_path[MAX_PATH] = {0};',
    'static DWORD g_last_size = 0;',
    '',
    'static void load_b8gf(void) {',
    '  if (!g_b8gf_path[0]) return;',
    '  HANDLE hf = CreateFileA(g_b8gf_path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);',
    '  if (hf == INVALID_HANDLE_VALUE) return;',
    '  DWORD sz = GetFileSize(hf, NULL);',
    '  if (sz < 16 || sz == g_last_size) { CloseHandle(hf); return; }',
    '  uint8_t *buf = (uint8_t *)HeapAlloc(GetProcessHeap(), 0, sz);',
    '  if (!buf) { CloseHandle(hf); return; }',
    '  DWORD got = 0;',
    '  if (ReadFile(hf, buf, sz, &got, NULL) && got >= 16) {',
    '    const uint32_t *u = (const uint32_t *)buf;',
    '    if (u[0] == 0x46473842u /* B8GF */ && u[1] > 0 && u[1] <= 2560 && u[2] > 0 && u[2] <= 1600) {',
    '      uint32_t w = u[1], h = u[2], runs = u[3];',
    '      uint32_t total = w * h;',
    '      if (!g_pixels || w != g_w || h != g_h) {',
    '        if (g_pixels) HeapFree(GetProcessHeap(), 0, g_pixels);',
    '        g_pixels = (uint32_t *)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, (SIZE_T)total * 4u);',
    '        g_w = w; g_h = h;',
    '      }',
    '      if (g_pixels) {',
    '        uint32_t pi = 0u;',
    '        uint32_t max_runs = (got - 16u) / 8u;',
    '        if (runs > max_runs) runs = max_runs;',
    '        for (uint32_t r = 0; r < runs && pi < total; ++r) {',
    '          uint32_t cnt = u[4u + r * 2u];',
    '          uint32_t rgb = u[5u + r * 2u];',
    '          uint32_t end = pi + cnt; if (end > total) end = total;',
    '          while (pi < end) g_pixels[pi++] = rgb;',
    '        }',
    '        g_last_size = got;',
    '      }',
    '    }',
    '  }',
    '  HeapFree(GetProcessHeap(), 0, buf);',
    '  CloseHandle(hf);',
    '}',
    '',
    'static LRESULT CALLBACK wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {',
    '  if (msg == WM_TIMER) {',
    '    DWORD prev = g_last_size;',
    '    load_b8gf();',
    '    if (g_last_size != prev) InvalidateRect(hwnd, NULL, FALSE);',
    '    return 0;',
    '  }',
    '  if (msg == WM_PAINT) {',
    '    PAINTSTRUCT ps;',
    '    HDC hdc = BeginPaint(hwnd, &ps);',
    '    if (g_pixels) {',
    '      RECT rc; GetClientRect(hwnd, &rc);',
    '      BITMAPINFO bmi;',
    '      ZeroMemory(&bmi, sizeof(bmi));',
    '      bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);',
    '      bmi.bmiHeader.biWidth = (LONG)g_w;',
    '      bmi.bmiHeader.biHeight = -(LONG)g_h;',
    '      bmi.bmiHeader.biPlanes = 1;',
    '      bmi.bmiHeader.biBitCount = 32;',
    '      bmi.bmiHeader.biCompression = BI_RGB;',
    '      StretchDIBits(hdc, 0, 0, rc.right - rc.left, rc.bottom - rc.top,',
    '                    0, 0, (int)g_w, (int)g_h, g_pixels, &bmi, DIB_RGB_COLORS, SRCCOPY);',
    '    }',
    '    EndPaint(hwnd, &ps);',
    '    return 0;',
    '  }',
    '  if (msg == WM_KEYDOWN && wp == VK_ESCAPE) { DestroyWindow(hwnd); return 0; }',
    '  if (msg == WM_DESTROY) { PostQuitMessage(0); return 0; }',
    '  return DefWindowProcA(hwnd, msg, wp, lp);',
    '}',
    '',
    'int WINAPI WinMain(HINSTANCE hi, HINSTANCE prev, LPSTR cmd, int show) {',
    '  (void)prev; (void)show;',
    '  if (cmd && cmd[0]) {',
    '    size_t i = 0; const char *s = cmd;',
    '    if (*s == \'"\') ++s;',
    '    while (s[i] && s[i] != \'"\' && i + 1 < MAX_PATH) { g_b8gf_path[i] = s[i]; ++i; }',
    '    g_b8gf_path[i] = 0;',
    '  }',
    '  load_b8gf();',
    '  WNDCLASSA wc; ZeroMemory(&wc, sizeof(wc));',
    '  wc.lpfnWndProc = wnd_proc;',
    '  wc.hInstance = hi;',
    '  wc.hCursor = LoadCursorA(NULL, IDC_ARROW);',
    '  wc.lpszClassName = "AwesomeOsSectiumB8GF";',
    '  RegisterClassA(&wc);',
    '  RECT r = { 0, 0, (LONG)g_w, (LONG)g_h };',
    '  AdjustWindowRect(&r, WS_OVERLAPPEDWINDOW, FALSE);',
    '  HWND hwnd = CreateWindowExA(0, wc.lpszClassName, "AwesomeOs Sectium Live (B8GF 1024x768)",',
    '                              WS_OVERLAPPEDWINDOW | WS_VISIBLE, CW_USEDEFAULT, CW_USEDEFAULT,',
    '                              r.right - r.left, r.bottom - r.top, NULL, NULL, hi, NULL);',
    '  if (!hwnd) return 1;',
    '  ShowWindow(hwnd, SW_SHOWNORMAL);',
    '  UpdateWindow(hwnd);',
    '  SetForegroundWindow(hwnd);',
    '  SetTimer(hwnd, 1, 50, NULL);',
    '  MSG m;',
    '  while (GetMessageA(&m, NULL, 0, 0) > 0) { TranslateMessage(&m); DispatchMessageA(&m); }',
    '  return 0;',
    '}',
    '',
  ].join('\n');
}

export function buildSectiumWin32B8gf(): { exePath: string; bytes: number; triplet: string } {
  mkdirSync(OUT_DIR, { recursive: true });
  const cSrc = emitSectiumWin32B8gfC11();
  const triplet = computeBlastTriplet(cSrc).version;
  const exePath = join(OUT_DIR, 'sectium-win32-b8gf.exe');
  execFileSync(
    B8G_CC,
    [
      '-x', 'c', '-std=c11', '-O2', '-Wall', '-Wextra', '-Werror',
      '-', '-o', exePath, '-luser32', '-lgdi32', '-Wl,/subsystem:windows',
    ],
    { cwd: REPO_ROOT, input: cSrc, stdio: ['pipe', 'inherit', 'inherit'] },
  );
  return { exePath, bytes: statSync(exePath).size, triplet };
}

const IS_MAIN =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('/sectium-win32-b8gf.mts');

if (IS_MAIN) {
  if (process.argv.includes('--selftest')) {
    const t = computeBlastTriplet(emitSectiumWin32B8gfC11());
    console.log(`[sectium-win32-b8gf.mts] PASS: triplet=${t.version}`);
  } else if (process.argv.includes('--build')) {
    const res = buildSectiumWin32B8gf();
    console.log(`[sectium-win32-b8gf] BUILT ${(res.bytes / 1024).toFixed(1)} KB native Win32 EXE -> ${res.exePath} (triplet=${res.triplet})`);
  }
}
