/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * bin/stealify-cli.mts — Native C++20 `stealify.exe` Main Entrypoint (`b8g-stealify-abi.h`).
 *
 * Linked ONLY against `b8g-stealify-abi.h` (`-std=c++20 -O2 -fno-exceptions -fno-rtti -Werror`):
 *   - `stealify --version` / `--help`
 *   - `stealify eval "<js>"`              — native in-process JS execution via `b8g-es.dll` / `b8g-v8.dll` (ZERO node.exe)
 *   - `stealify run <script.js|mjs>`      — native in-process file execution via `b8g-es.dll` / `b8g-v8.dll` (ZERO node.exe)
 *   - `stealify load <module.dll|.so>`    — natively loads & inspects any 4-symbol `b8g-stealify-abi.h` module
 *   - `stealify cas [dir] [--all]`        — smart native CAS discovery (skips empty `.awesome-oci`) + bucket breakdown
 *   - `stealify cas view [dir] [--out f]` — generates self-contained `<b8g-cas-viewer>` HTML5 dashboard (zero HTTP server)
 *   - `stealify --node <script.mts> ...`  — explicit compat escape hatch for full Node/TS test suites
 */

import { defineBuild, runMain } from '../../lang/src/build-api.mts';

export function emitStealifyCliCpp20(): string {
  return String.raw`/* SPDX-License-Identifier: BSD-3-Clause */
#include "b8g-stealify-abi.h"
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <sstream>
#include <string>
#include <string_view>
#include <vector>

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

/* Shared arena contract with b8g-es.dll / b8g-v8.dll */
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

static std::string json_escape(std::string_view s) {
  std::string out;
  out.reserve(s.size() + 8);
  for (char c : s) {
    switch (c) {
      case '"':  out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\n': out += "\\n";  break;
      case '\r': out += "\\r";  break;
      case '\t': out += "\\t";  break;
      default:
        if (static_cast<unsigned char>(c) < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", static_cast<unsigned char>(c));
          out += buf;
        } else {
          out += c;
        }
    }
  }
  return out;
}

static void print_help() {
  std::printf(
    "stealify v1.1.0 (native C++20 · b8g-stealify-abi.h 0x%08X · zero-node runtime)\n"
    "Usage:\n"
    "  stealify --version                      Show native binary version\n"
    "  stealify eval \"<js>\"                    Evaluate JS natively via b8g-es.dll / b8g-v8.dll\n"
    "  stealify run <script.js|mjs>            Execute JS file natively via b8g-es.dll / b8g-v8.dll\n"
    "  stealify load <module.dll|.so>          Load & inspect 4-symbol b8g-stealify-abi.h module\n"
    "  stealify cas [dir] [--all]              Discover & inspect OCI/v11 CAS store (skips empty dirs)\n"
    "  stealify cas view [dir] [--out <html|>] Generate interactive <b8g-cas-viewer> HTML5 report\n"
    "  stealify --node <script.mts> [args...]  Explicit Node compat runner for TS/.mts test suites\n",
    B8G_STEALIFY_ABI_MAGIC
  );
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

static int run_native_js(const std::string &source, const std::string &filename) {
  std::string dir = exe_dir();
#if defined(_WIN32)
  const char *engines[] = { "b8g-v8.dll", "b8g-es.dll" };
  char sep = '\\';
#else
  const char *engines[] = { "libb8g-v8.so", "libb8g-es.so" };
  char sep = '/';
#endif
  LibHandle lib = nullptr;
  std::string loaded_path;
  for (const char *eng : engines) {
    std::string p = dir + sep + eng;
    lib = lib_open(p.c_str());
    if (lib) { loaded_path = p; break; }
  }
  if (!lib) {
    std::fprintf(stderr, "[stealify] FAIL: neither b8g-v8.dll nor b8g-es.dll found next to stealify.exe (%s)\n", dir.c_str());
    return 10;
  }
  auto fn_info  = reinterpret_cast<b8g_mod_info_fn>(lib_sym(lib, "b8g_mod_info"));
  auto fn_init  = reinterpret_cast<b8g_mod_init_fn>(lib_sym(lib, "b8g_mod_init"));
  auto fn_step  = reinterpret_cast<b8g_mod_step_fn>(lib_sym(lib, "b8g_mod_step"));
  auto fn_close = reinterpret_cast<b8g_mod_close_fn>(lib_sym(lib, "b8g_mod_close"));
  if (!fn_info || !fn_init || !fn_step || !fn_close) {
    std::fprintf(stderr, "[stealify] FAIL: %s missing b8g-stealify-abi.h exports\n", loaded_path.c_str());
    lib_close(lib);
    return 11;
  }
  auto *arena = static_cast<b8g_es_arena_t *>(std::calloc(1, sizeof(b8g_es_arena_t)));
  if (!arena) { lib_close(lib); return 12; }
  if (fn_init(arena, sizeof(b8g_es_arena_t)) != 0) {
    std::fprintf(stderr, "[stealify] FAIL: b8g_mod_init failed for %s\n", loaded_path.c_str());
    std::free(arena);
    lib_close(lib);
    return 13;
  }
  if (source.size() >= sizeof(arena->req)) {
    std::fprintf(stderr, "[stealify] FAIL: source exceeds 256 KB arena request buffer\n");
    fn_close();
    std::free(arena);
    lib_close(lib);
    return 14;
  }
  std::snprintf(arena->filename, sizeof(arena->filename), "%s", filename.c_str());
  std::memcpy(arena->req, source.data(), source.size());
  arena->req[source.size()] = '\0';
  arena->src_len = static_cast<uint32_t>(source.size());

  int64_t rc = fn_step(1u, 0u);
  int exit_code = 0;
  if (rc < 0 || arena->status != 0) {
    std::fprintf(stderr, "[stealify:%s] ERROR: %s\n", filename.c_str(), arena->resp);
    exit_code = 1;
  } else if (arena->out_len > 0 && !arena->did_print) {
    std::printf("%s\n", arena->resp);
  }
  fn_close();
  std::free(arena);
  lib_close(lib);
  return exit_code;
}

static int cmd_run_file(const char *path) {
  std::ifstream ifs(path, std::ios::binary);
  if (!ifs) {
    std::fprintf(stderr, "[stealify] FAIL: cannot read file: %s\n", path);
    return 2;
  }
  std::ostringstream ss;
  ss << ifs.rdbuf();
  return run_native_js(ss.str(), path);
}

/* ── Native CAS Scanner & Viewer ─────────────────────────────────────────── */

struct CasBucket {
  std::string name;
  uint64_t files = 0;
  uint64_t bytes = 0;
};

struct CasLargeFile {
  std::string rel_path;
  uint64_t bytes = 0;
};

struct CasScanResult {
  std::string abs_root;
  std::string origin;
  bool cas_detected = false;
  bool has_oci_layout = false;
  bool has_index_json = false;
  bool has_v11 = false;
  uint64_t files = 0;
  uint64_t bytes = 0;
  std::vector<CasBucket> buckets;
  std::vector<CasLargeFile> top_files;
  std::vector<std::string> skipped_empty;
};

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

static bool file_exists(const std::string &p) {
#if defined(_WIN32)
  DWORD attr = GetFileAttributesA(p.c_str());
  return (attr != INVALID_FILE_ATTRIBUTES) && ((attr & FILE_ATTRIBUTE_DIRECTORY) == 0);
#else
  (void)p;
  return false;
#endif
}

#if defined(_WIN32)
static std::string full_path_of(const std::string &p) {
  char buf[MAX_PATH]{};
  DWORD n = GetFullPathNameA(p.c_str(), MAX_PATH, buf, nullptr);
  return (n > 0 && n < MAX_PATH) ? std::string(buf) : p;
}

static bool dir_has_any_file(const std::string &dir, int depth = 0) {
  if (depth > 4) return false;
  WIN32_FIND_DATAA fd{};
  std::string pat = dir + "\\*";
  HANDLE h = FindFirstFileA(pat.c_str(), &fd);
  if (h == INVALID_HANDLE_VALUE) return false;
  bool found = false;
  do {
    if (std::strcmp(fd.cFileName, ".") == 0 || std::strcmp(fd.cFileName, "..") == 0) continue;
    if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
      if (dir_has_any_file(dir + "\\" + fd.cFileName, depth + 1)) { found = true; break; }
    } else {
      found = true;
      break;
    }
  } while (FindNextFileA(h, &fd));
  FindClose(h);
  return found;
}

static void record_top_file(std::vector<CasLargeFile> &top, const std::string &rel, uint64_t sz) {
  if (top.size() < 20) {
    top.push_back({rel, sz});
    return;
  }
  auto min_it = std::min_element(top.begin(), top.end(),
    [](const CasLargeFile &a, const CasLargeFile &b) { return a.bytes < b.bytes; });
  if (min_it != top.end() && sz > min_it->bytes) {
    *min_it = {rel, sz};
  }
}

static void scan_dir_recursive(const std::string &root, const std::string &rel_prefix,
                               uint64_t &files, uint64_t &bytes,
                               std::vector<CasLargeFile> &top_files, int depth) {
  if (depth > 6) return;
  WIN32_FIND_DATAA fd{};
  std::string dir = rel_prefix.empty() ? root : (root + "\\" + rel_prefix);
  std::string pat = dir + "\\*";
  HANDLE h = FindFirstFileA(pat.c_str(), &fd);
  if (h == INVALID_HANDLE_VALUE) return;
  do {
    if (std::strcmp(fd.cFileName, ".") == 0 || std::strcmp(fd.cFileName, "..") == 0) continue;
    std::string rel = rel_prefix.empty() ? std::string(fd.cFileName) : (rel_prefix + "/" + fd.cFileName);
    if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
      scan_dir_recursive(root, rel, files, bytes, top_files, depth + 1);
    } else {
      files++;
      uint64_t sz = (static_cast<uint64_t>(fd.nFileSizeHigh) << 32) | static_cast<uint64_t>(fd.nFileSizeLow);
      bytes += sz;
      record_top_file(top_files, rel, sz);
    }
  } while (FindNextFileA(h, &fd));
  FindClose(h);
}

static CasScanResult scan_cas_root(const std::string &abs_root, const std::vector<std::string> &skipped) {
  CasScanResult r;
  r.abs_root = abs_root;
  r.origin = to_file_uri(abs_root);
  r.skipped_empty = skipped;
  r.has_oci_layout = file_exists(abs_root + "\\oci-layout");
  r.has_index_json = file_exists(abs_root + "\\index.json");
  r.has_v11 = dir_exists(abs_root + "\\v11") || dir_exists(abs_root + "\\files");
  bool has_blobs = dir_exists(abs_root + "\\blobs") || dir_exists(abs_root + "\\images");
  r.cas_detected = r.has_oci_layout || r.has_index_json || r.has_v11 || has_blobs;

  WIN32_FIND_DATAA fd{};
  std::string pat = abs_root + "\\*";
  HANDLE h = FindFirstFileA(pat.c_str(), &fd);
  if (h != INVALID_HANDLE_VALUE) {
    do {
      if (std::strcmp(fd.cFileName, ".") == 0 || std::strcmp(fd.cFileName, "..") == 0) continue;
      if (fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
        CasBucket b;
        b.name = fd.cFileName;
        scan_dir_recursive(abs_root, b.name, b.files, b.bytes, r.top_files, 1);
        r.files += b.files;
        r.bytes += b.bytes;
        r.buckets.push_back(std::move(b));
      } else {
        uint64_t sz = (static_cast<uint64_t>(fd.nFileSizeHigh) << 32) | static_cast<uint64_t>(fd.nFileSizeLow);
        r.files++;
        r.bytes += sz;
        record_top_file(r.top_files, fd.cFileName, sz);
      }
    } while (FindNextFileA(h, &fd));
    FindClose(h);
  }
  std::sort(r.buckets.begin(), r.buckets.end(),
    [](const CasBucket &a, const CasBucket &b) { return a.bytes > b.bytes; });
  std::sort(r.top_files.begin(), r.top_files.end(),
    [](const CasLargeFile &a, const CasLargeFile &b) { return a.bytes > b.bytes; });
  return r;
}

static std::vector<std::string> discover_cas_candidates() {
  std::vector<std::string> out;
  auto add_unique = [&](const std::string &p) {
    if (!dir_exists(p)) return;
    std::string fp = full_path_of(p);
    for (const auto &e : out) if (_stricmp(e.c_str(), fp.c_str()) == 0) return;
    out.push_back(fp);
  };
  char env_buf[MAX_PATH]{};
  DWORD env_n = GetEnvironmentVariableA("AWESOME_OS_CAS", env_buf, MAX_PATH);
  if (env_n > 0 && env_n < MAX_PATH) add_unique(env_buf);

  const char *rels[] = {
    ".awesome-oci", "awesome-os.oci", "v11",
    "..\\.awesome-oci", "..\\awesome-os.oci",
    "..\\..\\.awesome-oci", "..\\..\\awesome-os.oci",
    "..\\..\\..\\.awesome-oci", "..\\..\\..\\awesome-os.oci"
  };
  for (const char *rel : rels) add_unique(rel);
  return out;
}

static std::string resolve_cas_root(const char *dir_arg, std::vector<std::string> &skipped_empty) {
  if (dir_arg) return full_path_of(dir_arg);
  auto cands = discover_cas_candidates();
  for (const auto &c : cands) {
    if (dir_has_any_file(c)) return c;
    skipped_empty.push_back(to_file_uri(c));
  }
  return full_path_of(".");
}
#endif

static std::string scan_to_json(const CasScanResult &r) {
  std::ostringstream os;
  double mb = static_cast<double>(r.bytes) / (1024.0 * 1024.0);
  os << "{"
     << "\"origin\":\"" << json_escape(r.origin) << "\","
     << "\"casDetected\":" << (r.cas_detected ? "true" : "false") << ","
     << "\"hasOciLayout\":" << (r.has_oci_layout ? "true" : "false") << ","
     << "\"hasIndexJson\":" << (r.has_index_json ? "true" : "false") << ","
     << "\"hasV11\":" << (r.has_v11 ? "true" : "false") << ","
     << "\"files\":" << r.files << ","
     << "\"bytes\":" << r.bytes << ","
     << "\"megabytes\":";
  char mb_buf[64];
  std::snprintf(mb_buf, sizeof(mb_buf), "%.2f", mb);
  os << mb_buf << ",\"buckets\":[";
  for (size_t i = 0; i < r.buckets.size(); ++i) {
    if (i) os << ",";
    double bmb = static_cast<double>(r.buckets[i].bytes) / (1024.0 * 1024.0);
    std::snprintf(mb_buf, sizeof(mb_buf), "%.2f", bmb);
    os << "{\"name\":\"" << json_escape(r.buckets[i].name)
       << "\",\"files\":" << r.buckets[i].files
       << ",\"bytes\":" << r.buckets[i].bytes
       << ",\"megabytes\":" << mb_buf << "}";
  }
  os << "],\"topFiles\":[";
  for (size_t i = 0; i < r.top_files.size(); ++i) {
    if (i) os << ",";
    double fmb = static_cast<double>(r.top_files[i].bytes) / (1024.0 * 1024.0);
    std::snprintf(mb_buf, sizeof(mb_buf), "%.2f", fmb);
    os << "{\"path\":\"" << json_escape(r.top_files[i].rel_path)
       << "\",\"bytes\":" << r.top_files[i].bytes
       << ",\"megabytes\":" << mb_buf << "}";
  }
  os << "],\"skippedEmpty\":[";
  for (size_t i = 0; i < r.skipped_empty.size(); ++i) {
    if (i) os << ",";
    os << "\"" << json_escape(r.skipped_empty[i]) << "\"";
  }
  os << "]}";
  return os.str();
}

static int cmd_cas_view(const CasScanResult &r, const std::string &out_html) {
  std::string index_json = "null";
  if (r.has_index_json) {
    std::ifstream ifs(r.abs_root + "\\index.json", std::ios::binary);
    if (ifs) {
      std::ostringstream ss;
      ss << ifs.rdbuf();
      if (!ss.str().empty()) index_json = ss.str();
    }
  }
  std::string scan_json = scan_to_json(r);
  std::ofstream ofs(out_html, std::ios::binary);
  if (!ofs) {
    std::fprintf(stderr, "[stealify] FAIL: cannot write CAS viewer HTML: %s\n", out_html.c_str());
    return 3;
  }
  ofs << R"HTML(<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Stealify CAS Viewer</title>
<style>
  :root{--bg:#0b0f17;--card:#121926;--border:#243147;--fg:#e6edf7;--muted:#8fa3bf;--accent:#58a6ff;--ok:#3fb950;--warn:#d29922;}
  *{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:24px}
  h1,h2{margin:0 0 12px} h1{font-size:20px;display:flex;align-items:center;gap:10px}
  .pill{font-size:12px;padding:2px 8px;border-radius:999px;border:1px solid var(--border);color:var(--muted)}
  .pill.ok{border-color:var(--ok);color:var(--ok)} .pill.warn{border-color:var(--warn);color:var(--warn)}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:16px 0}
  .card{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:16px}
  .kpi{font-size:26px;font-weight:700;color:var(--accent)} .lbl{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.04em}
  .bar-row{display:grid;grid-template-columns:130px 1fr 120px;gap:10px;align-items:center;margin:8px 0}
  .bar-track{height:12px;background:#1b2538;border-radius:6px;overflow:hidden}
  .bar-fill{height:100%;background:linear-gradient(90deg,#388bfd,#58a6ff)}
  input[type=search]{width:100%;padding:9px 12px;border-radius:8px;border:1px solid var(--border);background:#0d1420;color:var(--fg);margin-bottom:12px}
  table{width:100%;border-collapse:collapse;font-size:13px} th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--border)}
  th{color:var(--muted);font-weight:600} code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;color:#a5d6ff;word-break:break-all}
  .two{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:16px} @media(max-width:960px){.two{grid-template-columns:1fr}}
</style>
</head>
<body>
<b8g-cas-viewer></b8g-cas-viewer>
<script id="b8g-cas-data" type="application/json">)HTML" << scan_json << R"HTML(</script>
<script id="b8g-cas-index" type="application/json">)HTML" << index_json << R"HTML(</script>
<script type="module">
class B8gCasViewer extends HTMLElement {
  connectedCallback() {
    const d = JSON.parse(document.getElementById('b8g-cas-data').textContent);
    const idx = JSON.parse(document.getElementById('b8g-cas-index').textContent);
    const manifests = idx?.manifests ?? [];
    const gb = (d.megabytes / 1024).toFixed(2);
    const maxBucket = Math.max(1, ...d.buckets.map(b => b.bytes));
    const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

    const bucketHtml = d.buckets.map(b => {
      const pct = Math.max(1, Math.round((b.bytes / maxBucket) * 100));
      return '<div class="bar-row"><code>' + esc(b.name) + '/</code><div class="bar-track"><div class="bar-fill" style="width:' + pct + '%"></div></div><div style="text-align:right">' + b.megabytes.toFixed(2) + ' MB (' + b.files + ')</div></div>';
    }).join('');

    this.innerHTML =
      '<h1>Stealify CAS Viewer ' +
        '<span class="pill ' + (d.casDetected ? 'ok' : 'warn') + '">' + (d.casDetected ? 'CAS DETECTED' : 'NO CAS MARKERS') + '</span> ' +
        (d.hasOciLayout ? '<span class="pill ok">oci-layout</span> ' : '') +
        (d.hasIndexJson ? '<span class="pill ok">index.json (' + manifests.length + ')</span> ' : '') +
        (d.hasV11 ? '<span class="pill ok">v11</span>' : '') +
      '</h1>' +
      '<div>Origin: <code>' + esc(d.origin) + '</code></div>' +
      (d.skippedEmpty.length ? '<div style="margin-top:6px;color:var(--warn)">Skipped empty CAS dirs: ' + d.skippedEmpty.map(u => '<code>' + esc(u) + '</code>').join(', ') + '</div>' : '') +
      '<div class="grid">' +
        '<div class="card"><div class="lbl">Total Size</div><div class="kpi">' + gb + ' GB</div><div class="lbl">' + d.megabytes.toFixed(2) + ' MB</div></div>' +
        '<div class="card"><div class="lbl">Total Files</div><div class="kpi">' + d.files.toLocaleString() + '</div><div class="lbl">' + d.buckets.length + ' top-level buckets</div></div>' +
        '<div class="card"><div class="lbl">OCI Manifests</div><div class="kpi">' + manifests.length + '</div><div class="lbl">' + (d.hasIndexJson ? 'index.json live' : 'no index.json') + '</div></div>' +
        '<div class="card"><div class="lbl">Top Blob</div><div class="kpi">' + (d.topFiles[0] ? d.topFiles[0].megabytes.toFixed(1) + ' MB' : '0 MB') + '</div><div class="lbl">' + esc(d.topFiles[0]?.path ?? 'n/a') + '</div></div>' +
      '</div>' +
      '<div class="card"><h2>Storage Buckets</h2>' + bucketHtml + '</div>' +
      '<div class="two">' +
        '<div class="card"><h2>Top 20 Largest Blobs / Files</h2><input id="f-files" type="search" placeholder="Filter paths..."/><table><thead><tr><th>Path</th><th style="text-align:right">Size</th></tr></thead><tbody id="tb-files"></tbody></table></div>' +
        '<div class="card"><h2>OCI Index Manifests (' + manifests.length + ')</h2><input id="f-man" type="search" placeholder="Filter ref, source path, artifactType, digest..."/><table><thead><tr><th>Ref / Source</th><th>Type</th><th style="text-align:right">Size</th></tr></thead><tbody id="tb-man"></tbody></table></div>' +
      '</div>';

    const renderFiles = (q = '') => {
      const lq = q.toLowerCase();
      this.querySelector('#tb-files').innerHTML = d.topFiles
        .filter(f => !lq || f.path.toLowerCase().includes(lq))
        .map(f => '<tr><td><code>' + esc(f.path) + '</code></td><td style="text-align:right">' + f.megabytes.toFixed(2) + ' MB</td></tr>')
        .join('');
    };
    const renderMan = (q = '') => {
      const lq = q.toLowerCase();
      this.querySelector('#tb-man').innerHTML = manifests
        .filter(m => !lq || JSON.stringify(m).toLowerCase().includes(lq))
        .map(m => {
          const ref = m.annotations?.['org.opencontainers.image.ref.name'] ?? m.digest?.slice(0, 24);
          const src = m.annotations?.['app.b8g.source.path'] ?? '';
          const typ = (m.annotations?.['app.b8g.artifactType'] ?? m.mediaType ?? '').replace('application/vnd.', '');
          const sz = m.annotations?.['app.b8g.total.bytes'] ? (Number(m.annotations['app.b8g.total.bytes']) / 1048576).toFixed(1) + ' MB (vol)' : (m.size / 1024).toFixed(1) + ' KB';
          return '<tr><td><code>' + esc(ref) + '</code>' + (src ? '<div style="color:var(--muted);font-size:11px">' + esc(src) + '</div>' : '') + '</td><td><code>' + esc(typ) + '</code></td><td style="text-align:right">' + sz + '</td></tr>';
        }).join('');
    };
    renderFiles();
    renderMan();
    this.querySelector('#f-files').addEventListener('input', e => renderFiles(e.target.value));
    this.querySelector('#f-man').addEventListener('input', e => renderMan(e.target.value));
  }
}
customElements.define('b8g-cas-viewer', B8gCasViewer);
</script>
</body>
</html>
)HTML";
  ofs.close();
#if defined(_WIN32)
  std::string abs_html = full_path_of(out_html);
  std::printf("{\"viewer\":\"%s\",\"origin\":\"%s\",\"files\":%llu,\"megabytes\":%.2f}\n",
              to_file_uri(abs_html).c_str(), r.origin.c_str(),
              static_cast<unsigned long long>(r.files),
              static_cast<double>(r.bytes) / (1024.0 * 1024.0));
#else
  std::printf("{\"viewer\":\"file://%s\",\"origin\":\"%s\"}\n", out_html.c_str(), r.origin.c_str());
#endif
  return 0;
}

static int cmd_cas(int argc, char **argv) {
#if defined(_WIN32)
  bool flag_all = false;
  bool flag_view = false;
  const char *dir_arg = nullptr;
  std::string out_html = "cas-viewer.html";
  for (int i = 2; i < argc; ++i) {
    std::string_view a(argv[i]);
    if (a == "--all") flag_all = true;
    else if (a == "view" || a == "--view") flag_view = true;
    else if (a == "--out" && i + 1 < argc) out_html = argv[++i];
    else if (a.rfind("--out=", 0) == 0) out_html = std::string(a.substr(6));
    else if (!dir_arg && !a.empty() && a[0] != '-') dir_arg = argv[i];
  }
  if (flag_all) {
    auto cands = discover_cas_candidates();
    std::printf("[");
    for (size_t i = 0; i < cands.size(); ++i) {
      if (i) std::printf(",");
      auto r = scan_cas_root(cands[i], {});
      std::printf("%s", scan_to_json(r).c_str());
    }
    std::printf("]\n");
    return 0;
  }
  std::vector<std::string> skipped;
  std::string abs_root = resolve_cas_root(dir_arg, skipped);
  auto r = scan_cas_root(abs_root, skipped);
  if (flag_view) return cmd_cas_view(r, out_html);
  std::printf("%s\n", scan_to_json(r).c_str());
  return 0;
#else
  (void)argc; (void)argv;
  std::printf("{\"status\":\"posix-scan-stub\"}\n");
  return 0;
#endif
}

static int cmd_exec_node_compat(int start_idx, int argc, char **argv) {
#if defined(_WIN32)
  std::string cmd = "node";
  for (int i = start_idx; i < argc; ++i) {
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
  (void)start_idx; (void)argc; (void)argv;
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
    std::printf("stealify 1.1.0 (native C++20 · b8g-stealify-abi 0x%08X · zero-node runtime)\n", B8G_STEALIFY_ABI_MAGIC);
    return 0;
  }
  if (arg1 == "eval") {
    if (argc < 3) { std::fprintf(stderr, "Usage: stealify eval \"<js>\"\n"); return 1; }
    return run_native_js(argv[2], "<eval>");
  }
  if (arg1 == "run") {
    if (argc < 3) { std::fprintf(stderr, "Usage: stealify run <script.js|mjs>\n"); return 1; }
    return cmd_run_file(argv[2]);
  }
  if (arg1 == "load") {
    if (argc < 3) { std::fprintf(stderr, "Usage: stealify load <module.dll|.so>\n"); return 1; }
    return cmd_load_module(argv[2]);
  }
  if (arg1 == "cas") {
    return cmd_cas(argc, argv);
  }
  if (arg1 == "--node") {
    if (argc < 3) { std::fprintf(stderr, "Usage: stealify --node <script.mts> [args...]\n"); return 1; }
    return cmd_exec_node_compat(2, argc, argv);
  }
  if (arg1.size() > 3 && arg1.substr(arg1.size() - 3) == ".js") {
    return cmd_run_file(argv[1]);
  }
  return cmd_exec_node_compat(1, argc, argv);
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
