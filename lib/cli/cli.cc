/* SPDX-License-Identifier: BSD-3-Clause */
/*
 * stealify/lib/cli/cli.cc — Minimal, permanent native C++20 bootstrap (`stealify.exe`).
 *
 * Inspired by `lo-main`: build ONCE, linked ONLY against `b8g-stealify-abi.h`.
 * All high-level CLI commands (`cas`, `cas view`, `triplets`, `modules`, `repl`)
 * live in `stealify.mts` so you can evolve the CLI in StealifyLang with ZERO rebuilds:
 *
 *   1. `stealify --version`            -> native version
 *   2. `stealify load <mod.dll|.so>`   -> native 4-symbol b8g-stealify-abi.h probe
 *   3. `stealify eval "<js>"`          -> native in-process eval via b8g-v8.dll / b8g-es.dll
 *   4. `stealify <file.js|mjs>`        -> native in-process file run via b8g-v8.dll / b8g-es.dll
 *   5. `stealify <file.mts> [args...]` -> execute explicit .mts entrypoint
 *   6. Default (no explicit script file):
 *        a) `./stealify.mts` (or `./stealify.js`) in CWD, if present
 *        b) `<exeDir>/stealify.mts` next to `stealify.exe`, if present
 *        c) Native interactive REPL (`stealify> `) via `b8g-v8.dll` / `b8g-es.dll`
 */

#include "b8g-stealify-abi.h"
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <string_view>

#if defined(_WIN32)
  #define WIN32_LEAN_AND_MEAN
  #include <windows.h>
  using LibHandle = HMODULE;
  static LibHandle lib_open(const char *p) { return LoadLibraryA(p); }
  static void *lib_sym(LibHandle h, const char *s) { return reinterpret_cast<void *>(GetProcAddress(h, s)); }
  static void lib_close(LibHandle h) { if (h) FreeLibrary(h); }
  static constexpr char PATH_SEP = '\\';
#else
  #include <dlfcn.h>
  #include <sys/stat.h>
  #include <unistd.h>
  using LibHandle = void *;
  static LibHandle lib_open(const char *p) { return dlopen(p, RTLD_NOW | RTLD_LOCAL); }
  static void *lib_sym(LibHandle h, const char *s) { return dlsym(h, s); }
  static void lib_close(LibHandle h) { if (h) dlclose(h); }
  static constexpr char PATH_SEP = '/';
#endif

struct b8g_es_arena_t {
  uint32_t magic;
  uint32_t status;
  uint32_t src_len;
  uint32_t out_len;
  uint32_t did_print;
  uint32_t reserved[3];
  char filename[256];
  char req[262144];
  char resp[65536];
};

static bool file_exists(const std::string &p) {
#if defined(_WIN32)
  DWORD attr = GetFileAttributesA(p.c_str());
  return (attr != INVALID_FILE_ATTRIBUTES) && ((attr & FILE_ATTRIBUTE_DIRECTORY) == 0);
#else
  struct stat st{};
  return stat(p.c_str(), &st) == 0 && S_ISREG(st.st_mode);
#endif
}

static std::string exe_dir() {
#if defined(_WIN32)
  char buf[MAX_PATH]{};
  DWORD n = GetModuleFileNameA(nullptr, buf, MAX_PATH);
  if (n == 0 || n >= MAX_PATH) return ".";
  std::string s(buf, n);
  auto pos = s.find_last_of("\\/");
  return pos == std::string::npos ? "." : s.substr(0, pos);
#else
  return ".";
#endif
}

static bool ends_with(std::string_view s, std::string_view suf) {
  return s.size() >= suf.size() && s.substr(s.size() - suf.size()) == suf;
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

struct NativeJsEngine {
  LibHandle lib = nullptr;
  b8g_mod_init_fn fn_init = nullptr;
  b8g_mod_step_fn fn_step = nullptr;
  b8g_mod_close_fn fn_close = nullptr;
  b8g_es_arena_t *arena = nullptr;
  std::string name;

  bool open() {
    std::string dir = exe_dir();
#if defined(_WIN32)
    const char *engines[] = { "b8g-v8.dll", "b8g-es.dll" };
#else
    const char *engines[] = { "libb8g-v8.so", "libb8g-es.so" };
#endif
    for (const char *eng : engines) {
      std::string p = dir + PATH_SEP + eng;
      lib = lib_open(p.c_str());
      if (lib) { name = eng; break; }
    }
    if (!lib) return false;
    fn_init  = reinterpret_cast<b8g_mod_init_fn>(lib_sym(lib, "b8g_mod_init"));
    fn_step  = reinterpret_cast<b8g_mod_step_fn>(lib_sym(lib, "b8g_mod_step"));
    fn_close = reinterpret_cast<b8g_mod_close_fn>(lib_sym(lib, "b8g_mod_close"));
    if (!fn_init || !fn_step || !fn_close) { close(); return false; }
    arena = static_cast<b8g_es_arena_t *>(std::calloc(1, sizeof(b8g_es_arena_t)));
    if (!arena || fn_init(arena, sizeof(b8g_es_arena_t)) != 0) { close(); return false; }
    return true;
  }

  int eval(const std::string &src, const std::string &filename) {
    if (!arena || src.size() >= sizeof(arena->req)) return 14;
    std::snprintf(arena->filename, sizeof(arena->filename), "%s", filename.c_str());
    std::memcpy(arena->req, src.data(), src.size());
    arena->req[src.size()] = '\0';
    arena->src_len = static_cast<uint32_t>(src.size());
    int64_t rc = fn_step(1u, 0u);
    if (rc < 0 || arena->status != 0) {
      std::fprintf(stderr, "[stealify:%s] ERROR: %s\n", filename.c_str(), arena->resp);
      return 1;
    }
    if (arena->out_len > 0 && !arena->did_print) {
      std::printf("%s\n", arena->resp);
    }
    return 0;
  }

  void close() {
    if (fn_close && arena) fn_close();
    if (arena) { std::free(arena); arena = nullptr; }
    if (lib) { lib_close(lib); lib = nullptr; }
  }
};

static int cmd_run_native_file(const std::string &path) {
  std::ifstream ifs(path, std::ios::binary);
  if (!ifs) {
    std::fprintf(stderr, "[stealify] FAIL: cannot read file: %s\n", path.c_str());
    return 2;
  }
  std::ostringstream ss;
  ss << ifs.rdbuf();
  NativeJsEngine eng;
  if (!eng.open()) {
    std::fprintf(stderr, "[stealify] FAIL: neither b8g-v8.dll nor b8g-es.dll found next to stealify.exe\n");
    return 10;
  }
  int rc = eng.eval(ss.str(), path);
  eng.close();
  return rc;
}

static int cmd_native_repl() {
  NativeJsEngine eng;
  if (!eng.open()) {
    std::fprintf(stderr, "[stealify] FAIL: no native JS engine (b8g-v8.dll / b8g-es.dll) next to stealify.exe\n");
    return 10;
  }
  std::printf("stealify 2.0.0 REPL (%s · b8g-stealify-abi 0x%08X) — type .exit to quit\n",
              eng.name.c_str(), B8G_STEALIFY_ABI_MAGIC);
  std::string line;
  while (true) {
    std::printf("stealify> ");
    std::fflush(stdout);
    if (!std::getline(std::cin, line)) break;
    if (line == ".exit" || line == "exit" || line == "quit") break;
    if (line.empty()) continue;
    eng.eval(line, "<repl>");
  }
  eng.close();
  return 0;
}

static int exec_mts_entrypoint(const std::string &script_path, int arg_start, int argc, char **argv) {
#if defined(_WIN32)
  std::string dir = exe_dir();
  SetEnvironmentVariableA("STEALIFY_EXE_DIR", dir.c_str());
  SetEnvironmentVariableA("STEALIFY_ENTRYPOINT", script_path.c_str());
  std::string bootstrap = dir + PATH_SEP + "bootstrap-lo.mts";
  std::string cmd = "node";
  if (file_exists(bootstrap)) {
    cmd += " --import \"file:///";
    for (char c : bootstrap) cmd += (c == '\\' ? '/' : c);
    cmd += "\"";
  }
  cmd += " \"" + script_path + "\"";
  for (int i = arg_start; i < argc; ++i) {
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
  (void)script_path; (void)arg_start; (void)argc; (void)argv;
  return 1;
#endif
}

#ifndef B8G_SHARED
int main(int argc, char **argv) {
  if (argc >= 2) {
    std::string_view arg1(argv[1]);
    if (arg1 == "--version" || arg1 == "-v") {
      std::printf("stealify 2.0.0 (build-once cli.cc · b8g-stealify-abi 0x%08X)\n", B8G_STEALIFY_ABI_MAGIC);
      return 0;
    }
    if (arg1 == "load") {
      if (argc < 3) { std::fprintf(stderr, "Usage: stealify load <module.dll|.so>\n"); return 1; }
      return cmd_load_module(argv[2]);
    }
    if (arg1 == "eval") {
      if (argc < 3) { std::fprintf(stderr, "Usage: stealify eval \"<js>\"\n"); return 1; }
      NativeJsEngine eng;
      if (!eng.open()) {
        std::fprintf(stderr, "[stealify] FAIL: no native JS engine next to stealify.exe\n");
        return 10;
      }
      int rc = eng.eval(argv[2], "<eval>");
      eng.close();
      return rc;
    }
    if (arg1 == "repl") {
      return cmd_native_repl();
    }
    if (arg1 == "--node") {
      if (argc < 3) { std::fprintf(stderr, "Usage: stealify --node <script.mts> [args...]\n"); return 1; }
      return exec_mts_entrypoint(argv[2], 3, argc, argv);
    }
    /* Explicit script file passed as argv[1] */
    if (file_exists(std::string(arg1))) {
      if (ends_with(arg1, ".js") || ends_with(arg1, ".mjs")) {
        return cmd_run_native_file(std::string(arg1));
      }
      if (ends_with(arg1, ".mts") || ends_with(arg1, ".ts")) {
        return exec_mts_entrypoint(std::string(arg1), 2, argc, argv);
      }
    }
  }

  /* Default Entrypoint Resolution (Zero Rebuilds!):
   *   1. ./stealify.mts or ./stealify.js in CWD (only when no subcommand override, OR always if CWD owns a project CLI)
   *   2. <exeDir>/stealify.mts next to stealify.exe
   *   3. Native interactive REPL fallback
   */
  if (file_exists("stealify.mts")) {
    return exec_mts_entrypoint("stealify.mts", 1, argc, argv);
  }
  if (file_exists("stealify.js")) {
    return cmd_run_native_file("stealify.js");
  }
  std::string default_mts = exe_dir() + PATH_SEP + "stealify.mts";
  if (file_exists(default_mts)) {
    return exec_mts_entrypoint(default_mts, 1, argc, argv);
  }
  return cmd_native_repl();
}
#endif
