/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * bin/stealify-cli.mts — Native C++20 `stealify.exe` Main Entrypoint (`b8g-stealify-abi.h`).
 *
 * Replaces legacy Node.js `stealify.ps1` / `stealify.cmd` wrappers with a real
 * standalone native C++20 binary (`-std=c++20 -O2 -fno-exceptions -fno-rtti -Werror`):
 *   - `stealify --version` / `--help`
 *   - `stealify load <module.dll>`   — natively loads & inspects any 4-symbol `b8g-stealify-abi.h` DLL
 *   - `stealify cas [oci-dir]`       — fast native `v11/files/<00..ff>/<sha512>` CAS store summary
 *   - `stealify <file.mts> [args]`   — executes StealifyLang `.mts` scripts / `--test` suites
 */

import { defineBuild, runMain } from '../../lang/src/build-api.mts';

export function emitStealifyCliCpp20(): string {
  return String.raw`/* SPDX-License-Identifier: BSD-3-Clause */
#include "b8g-stealify-abi.h"
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <string_view>

#if defined(_WIN32)
  #define WIN32_LEAN_AND_MEAN
  #include <windows.h>
  using LibHandle = HMODULE;
  static LibHandle lib_open(const char *p) { return LoadLibraryA(p); }
  static void *lib_sym(LibHandle h, const char *s) { return reinterpret_cast<void *>(GetProcAddress(h, s)); }
  static void lib_close(LibHandle h) { if (h) FreeLibrary(h); }
#else
  #include <dlfcn.h>
  #include <unistd.h>
  using LibHandle = void *;
  static LibHandle lib_open(const char *p) { return dlopen(p, RTLD_NOW | RTLD_LOCAL); }
  static void *lib_sym(LibHandle h, const char *s) { return dlsym(h, s); }
  static void lib_close(LibHandle h) { if (h) dlclose(h); }
#endif

static void print_help() {
  std::printf(
    "stealify v1.0.0 (native C++20 · b8g-stealify-abi.h 0x%08X)\n"
    "Usage:\n"
    "  stealify --version                Show native binary version\n"
    "  stealify load <module.dll|.so>    Natively load & inspect 4-symbol b8g-stealify-abi.h module\n"
    "  stealify cas [dir]                Inspect v11/files/<aa>/<sha512> CAS store (native scan)\n"
    "  stealify <script.mts> [args...]   Execute StealifyLang .mts module or --test suite\n",
    B8G_STEALIFY_ABI_MAGIC
  );
}

static int cmd_load_module(const char *dll_path) {
  LibHandle lib = lib_open(dll_path);
  if (!lib) {
    std::fprintf(stderr, "[stealify] FAIL: could not load library: %s\n", dll_path);
    return 2;
  }
  auto fn_info  = reinterpret_cast<b8g_mod_info_fn>(lib_sym(lib, "b8g_mod_info"));
  auto fn_init  = reinterpret_cast<b8g_mod_init_fn>(lib_sym(lib, "b8g_mod_init"));
  auto fn_step  = reinterpret_cast<b8g_mod_step_fn>(lib_sym(lib, "b8g_mod_step"));
  auto fn_close = reinterpret_cast<b8g_mod_close_fn>(lib_sym(lib, "b8g_mod_close"));

  if (!fn_info || !fn_init || !fn_step || !fn_close) {
    std::fprintf(stderr, "[stealify] FAIL: missing 4-symbol b8g-stealify-abi.h exports in %s\n", dll_path);
    lib_close(lib);
    return 3;
  }
  const b8g_lo_info_t *mi = fn_info();
  if (!mi || mi->magic != B8G_STEALIFY_ABI_MAGIC) {
    std::fprintf(stderr, "[stealify] FAIL: invalid B8G_STEALIFY_ABI_MAGIC\n");
    lib_close(lib);
    return 4;
  }
  std::printf(
    "{\"status\":\"LOADED\",\"name\":\"%s\",\"ociRef\":\"%s\",\"magic\":\"0x%08X\",\"abiVersion\":%u,\"arenaMinBytes\":%u}\n",
    mi->name ? mi->name : "",
    mi->oci_ref ? mi->oci_ref : "",
    mi->magic,
    mi->abi_version,
    mi->arena_min_bytes
  );
  lib_close(lib);
  return 0;
}

#if defined(_WIN32)
static void scan_dir_stats(const std::string &dir, uint64_t &files, uint64_t &bytes, int depth) {
  if (depth > 4) return;
  WIN32_FIND_DATAA fd{};
  std::string pat = dir + "\\*";
  HANDLE h = FindFirstFileA(pat.c_str(), &fd);
  if (h == INVALID_HANDLE_VALUE) return;
  do {
    if (std::strcmp(fd.cFileName, ".") == 0 || std::strcmp(fd.cFileName, "..") == 0) continue;
    std::string full = dir + "\\" + fd.cFileName;
    if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
      scan_dir_stats(full, files, bytes, depth + 1);
    } else {
      files++;
      uint64_t sz = (static_cast<uint64_t>(fd.nFileSizeHigh) << 32) | static_cast<uint64_t>(fd.nFileSizeLow);
      bytes += sz;
    }
  } while (FindNextFileA(h, &fd));
  FindClose(h);
}
#endif

static std::string to_file_uri(const std::string &abs_path) {
  std::string out = "file:///";
  for (char c : abs_path) {
    if (c == '\\') out += '/';
    else out += c;
  }
  return out;
}

static bool dir_exists(const std::string &p) {
#if defined(_WIN32)
  DWORD attr = GetFileAttributesA(p.c_str());
  return (attr != INVALID_FILE_ATTRIBUTES) && ((attr & FILE_ATTRIBUTE_DIRECTORY) != 0);
#else
  (void)p;
  return false;
#endif
}

static std::string resolve_cas_root(const char *dir_arg) {
#if defined(_WIN32)
  auto full_of = [](const std::string &p) -> std::string {
    char buf[MAX_PATH]{};
    DWORD n = GetFullPathNameA(p.c_str(), MAX_PATH, buf, nullptr);
    return (n > 0 && n < MAX_PATH) ? std::string(buf) : p;
  };
  if (dir_arg) return full_of(dir_arg);
  char env_buf[MAX_PATH]{};
  DWORD env_n = GetEnvironmentVariableA("AWESOME_OS_CAS", env_buf, MAX_PATH);
  if (env_n > 0 && env_n < MAX_PATH && dir_exists(env_buf)) {
    return full_of(env_buf);
  }
  const char *candidates[] = {
    ".awesome-oci",
    "v11",
    "..\\awesome-os.oci",
    "..\\.awesome-oci",
    "..\\..\\awesome-os.oci",
  };
  for (const char *c : candidates) {
    if (dir_exists(c)) return full_of(c);
  }
  return full_of(".");
#else
  return dir_arg ? std::string(dir_arg) : std::string(".");
#endif
}

static int cmd_cas_summary(const char *dir_arg) {
#if defined(_WIN32)
  std::string abs_root = resolve_cas_root(dir_arg);
  std::string origin = to_file_uri(abs_root);
  bool has_v11 = dir_exists(abs_root + "\\v11") || dir_exists(abs_root + "\\files");
  bool has_images = dir_exists(abs_root + "\\images") || dir_exists(abs_root + "\\blobs");
  bool cas_detected = has_v11 || has_images || abs_root.find("oci") != std::string::npos;
  uint64_t files = 0, bytes = 0;
  scan_dir_stats(abs_root, files, bytes, 0);
  double mb = static_cast<double>(bytes) / (1024.0 * 1024.0);
  std::printf("{\"origin\":\"%s\",\"casDetected\":%s,\"hasV11\":%s,\"files\":%llu,\"bytes\":%llu,\"megabytes\":%.2f}\n",
              origin.c_str(),
              cas_detected ? "true" : "false",
              has_v11 ? "true" : "false",
              static_cast<unsigned long long>(files),
              static_cast<unsigned long long>(bytes),
              mb);
  return 0;
#else
  (void)dir_arg;
  std::printf("{\"origin\":\"file://%s\",\"status\":\"posix-scan-stub\"}\n", dir_arg ? dir_arg : ".");
  return 0;
#endif
}

static int cmd_exec_mts(int argc, char **argv) {
#if defined(_WIN32)
  std::string cmd = "node";
  for (int i = 1; i < argc; ++i) {
    cmd += " \"";
    cmd += argv[i];
    cmd += "\"";
  }
  STARTUPINFOA si{};
  si.cb = sizeof(si);
  PROCESS_INFORMATION pi{};
  if (!CreateProcessA(nullptr, cmd.data(), nullptr, nullptr, TRUE, 0, nullptr, nullptr, &si, &pi)) {
    std::fprintf(stderr, "[stealify] FAIL: CreateProcessA failed (err=%lu)\n", GetLastError());
    return 127;
  }
  WaitForSingleObject(pi.hProcess, INFINITE);
  DWORD code = 0;
  GetExitCodeProcess(pi.hProcess, &code);
  CloseHandle(pi.hProcess);
  CloseHandle(pi.hThread);
  return static_cast<int>(code);
#else
  (void)argc; (void)argv;
  return 1;
#endif
}

#ifndef B8G_SHARED
int main(int argc, char **argv) {
  if (argc < 2) {
    print_help();
    return 0;
  }
  std::string_view arg1(argv[1]);
  if (arg1 == "--help" || arg1 == "-h") {
    print_help();
    return 0;
  }
  if (arg1 == "--version" || arg1 == "-v") {
    std::printf("stealify 1.0.0 (native C++20 · b8g-stealify-abi 0x%08X)\n", B8G_STEALIFY_ABI_MAGIC);
    return 0;
  }
  if (arg1 == "load") {
    if (argc < 3) {
      std::fprintf(stderr, "Usage: stealify load <module.dll|.so>\n");
      return 1;
    }
    return cmd_load_module(argv[2]);
  }
  if (arg1 == "cas") {
    return cmd_cas_summary(argc >= 3 ? argv[2] : nullptr);
  }
  return cmd_exec_mts(argc, argv);
}
#endif
`;
}

export const stealifyCliBuild = defineBuild({
  name: 'stealify',
  lang: 'cpp20',
  emitSource: emitStealifyCliCpp20,
});

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`) {
  runMain(stealifyCliBuild);
}
