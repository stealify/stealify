/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * modules/b8g/b8g-es-module.mts — Zero-Dep C11 ECMAScript VM (`b8g-es.dll`)
 * wrapped behind the universal 4-symbol `b8g-stealify-abi.h` contract.
 *
 * Loaded dynamically by `stealify.exe` (zero `node.exe` dependency) for:
 *   - `stealify eval "<js>"`
 *   - `stealify run <script.js|mjs>`
 */

import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineBuild, runMain } from '../../../lang/src/build-api.mts';

const HERE = dirname(fileURLToPath(import.meta.url));
const B8G_ES_DIR = resolve(HERE, '..', '..', '..', 'modules', 'native', 'b8g-es');

export function emitB8gEsModuleC11(): string {
  return String.raw`/* SPDX-License-Identifier: BSD-3-Clause */
#include "b8g-stealify-abi.h"
#include "b8g_es.h"
#include "b8g_es_vm.c"
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#define B8G_ES_OP_EVAL  1u
#define B8G_ES_OP_RESET 2u

typedef struct {
  uint32_t magic;
  uint32_t status;
  uint32_t src_len;
  uint32_t out_len;
  uint32_t did_print;
  uint32_t reserved[3];
  char filename[256];
  char req[262144];
  char resp[65536];
} b8g_es_arena_t;

static b8g_es_arena_t *g_arena = NULL;
static B8gEsVm *g_vm = NULL;

static const b8g_lo_info_t g_info = {
  B8G_STEALIFY_ABI_MAGIC,
  B8G_STEALIFY_ABI_VER,
  0x00000001u,
  (uint32_t)sizeof(b8g_es_arena_t),
  "b8g-es",
  "oci://stealify/modules/b8g-es:1.0.0"
};

B8G_STEALIFY_EXPORT const b8g_lo_info_t *b8g_mod_info(void) {
  return &g_info;
}

B8G_STEALIFY_EXPORT int32_t b8g_mod_init(void *arena_ptr, uint64_t arena_bytes) {
  if (!arena_ptr || arena_bytes < sizeof(b8g_es_arena_t)) return -1;
  g_arena = (b8g_es_arena_t *)arena_ptr;
  g_arena->magic = B8G_STEALIFY_ABI_MAGIC;
  g_arena->status = 0;
  if (g_vm) b8g_es_destroy(g_vm);
  g_vm = b8g_es_create();
  return g_vm ? 0 : -2;
}

B8G_STEALIFY_EXPORT int64_t b8g_mod_step(uint32_t op, uint64_t arg) {
  (void)arg;
  if (!g_arena || !g_vm) return -1;
  if (op == B8G_ES_OP_RESET) {
    b8g_es_destroy(g_vm);
    g_vm = b8g_es_create();
    return g_vm ? 0 : -2;
  }
  if (op == B8G_ES_OP_EVAL) {
    g_arena->resp[0] = '\0';
    const char *fname = g_arena->filename[0] ? g_arena->filename : "<eval>";
    int rc = b8g_es_eval(g_vm, g_arena->req, fname, g_arena->resp, sizeof(g_arena->resp));
    g_arena->did_print = (uint32_t)(b8g_es_did_print(g_vm) ? 1u : 0u);
    if (rc != 0) {
      const char *err = b8g_es_last_error(g_vm);
      if (err && err[0]) {
        snprintf(g_arena->resp, sizeof(g_arena->resp), "%s", err);
      }
      g_arena->status = (uint32_t)rc;
      g_arena->out_len = (uint32_t)strlen(g_arena->resp);
      return -rc;
    }
    g_arena->status = 0;
    g_arena->out_len = (uint32_t)strlen(g_arena->resp);
    return (int64_t)g_arena->out_len;
  }
  return -3;
}

B8G_STEALIFY_EXPORT void b8g_mod_close(void) {
  if (g_vm) {
    b8g_es_destroy(g_vm);
    g_vm = NULL;
  }
  g_arena = NULL;
}

#ifndef B8G_SHARED
int main(void) {
  static b8g_es_arena_t arena;
  memset(&arena, 0, sizeof(arena));
  if (b8g_mod_init(&arena, sizeof(arena)) != 0) return 1;
  snprintf(arena.filename, sizeof(arena.filename), "selftest.js");
  snprintf(arena.req, sizeof(arena.req), "const x = 6 * 7; x");
  int64_t rc = b8g_mod_step(B8G_ES_OP_EVAL, 0);
  printf("[b8g-es] rc=%lld out=%s\n", (long long)rc, arena.resp);
  b8g_mod_close();
  return (rc > 0 && strcmp(arena.resp, "42") == 0) ? 0 : 2;
}
#endif
`;
}

export const b8gEsBuild = defineBuild({
  name: 'b8g-es',
  lang: 'c11',
  emitSource: emitB8gEsModuleC11,
  extraIncludeDirs: [B8G_ES_DIR],
  extraFlags: ['-D_CRT_SECURE_NO_WARNINGS', '-Wno-unused-function', '-Wno-unused-parameter', '-Wno-sign-compare'],
});

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}`) {
  runMain(b8gEsBuild);
}
