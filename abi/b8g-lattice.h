/* SPDX-License-Identifier: BSD-3-Clause */
/*
 * sysroot/include/b8g-lattice.h - First-Class Freestanding 7-Axis Lattice.
 *
 * Zero libc, zero OS headers. Parses `.b8g` `b8g.lattice` JSON directly on bare-metal
 * UEFI, Linux static ELF, WebAssembly, and native host, enforcing full monotonic
 * lattice admissibility (`b8g_lattice_check_admissibility`) and meet (`a ⊓ b`).
 */
#pragma once

#include "b8g-abi.h"

#ifdef __cplusplus
extern "C" {
#endif

/* 32-byte execution lattice carrying all 7 axes (B, D, L, T, k, L, O). */
typedef struct b8g_lattice {
  uint8_t boundary;
  uint8_t display;
  uint8_t lifetime;
  uint8_t transport;
  uint8_t locality;
  uint8_t persona;
  uint8_t flags;
  uint8_t reserved;
  uint64_t cap_mask;  /* granted or required capability bitmask */
  uint64_t epoch;     /* monotonic epoch fence                  */
  uint64_t tenant_id; /* 0 = wildcard/system, else tenant id    */
} b8g_lattice_t;

B8G_STATIC_ASSERT(sizeof(b8g_lattice_t) == 32u, "b8g_lattice_t must be 32 bytes");

#ifdef __cplusplus
}
#endif

#define B8G_BOOTSTRAP_WANT_LATTICE 1
#include "../../bootstrap-c/include/b8g-bootstrap.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct b8g_lattice_guard {
  b8g_lattice_t effective;
  uint64_t revoked_lock;
  uint32_t unloaded_count;
} b8g_lattice_guard_t;

static inline uint32_t b8g_lattice_gate_fn(void *ctx, uint64_t lock,
                                           uint64_t required_mask) {
  b8g_lattice_guard_t *g = (b8g_lattice_guard_t *)ctx;
  if (g == NULL) return B8G_GATE_DENY;
  if (lock != 0u && lock == g->revoked_lock) return B8G_GATE_REVOKED;
  bool ok = ((g->effective.cap_mask & required_mask) ^ required_mask) == 0u;
  return ok ? B8G_GATE_ALLOW : B8G_GATE_DENY;
}

static inline void b8g_lattice_unloaded_fn(void *ctx, uint32_t task_id,
                                           uint32_t generation) {
  (void)task_id;
  (void)generation;
  if (ctx != NULL) ((b8g_lattice_guard_t *)ctx)->unloaded_count += 1u;
}

static inline b8g_guard_vtable_t b8g_lattice_make_guard(b8g_lattice_guard_t *state) {
  b8g_guard_vtable_t vt;
  b8g_vtable_header_init(&vt.header, B8G_GUARD_ABI_VERSION,
                         (uint32_t)sizeof(b8g_guard_vtable_t), 0u, 0u, 0u);
  vt.ctx = state;
  vt.gate = b8g_lattice_gate_fn;
  vt.on_unloaded = b8g_lattice_unloaded_fn;
  vt.rollback = NULL;
  return vt;
}

#ifdef __cplusplus
}
#endif

static inline bool b8g_lat_find_str(const char *json, size_t jlen, const char *key,
                                    const char **out_val, size_t *out_len) {
  size_t klen = 0u;
  while (key[klen] != '\0') ++klen;
  for (size_t i = 0u; i + klen + 3u < jlen; ++i) {
    if (json[i] != '"') continue;
    if (i + 1u + klen >= jlen || json[i + 1u + klen] != '"') continue;
    if (!b8g_lat_streq(json + i + 1u, klen, key)) continue;
    size_t p = i + 2u + klen;
    while (p < jlen && (json[p] == ' ' || json[p] == ':' || json[p] == '\t')) ++p;
    if (p >= jlen || json[p] != '"') continue;
    size_t vstart = p + 1u;
    size_t vend = vstart;
    while (vend < jlen && json[vend] != '"') ++vend;
    if (vend >= jlen) return false;
    *out_val = json + vstart;
    *out_len = vend - vstart;
    return true;
  }
  return false;
}

static inline bool b8g_lattice_admit_json(const b8g_lattice_t *host_lat,
                                          const char *json, size_t jlen,
                                          b8g_lattice_t *out_eff,
                                          uint32_t *out_violations) {
  if (!host_lat || !json || jlen == 0u) {
    if (out_violations) *out_violations = B8G_LATTICE_ERR_PERSONA;
    return false;
  }
  b8g_lattice_t req = *host_lat;
  const char *v = NULL;
  size_t vl = 0u;
  if (!b8g_lat_find_str(json, jlen, "persona", &v, &vl)) {
    if (out_violations) *out_violations = B8G_LATTICE_ERR_PERSONA;
    return false;
  }
  req.persona = b8g_lattice_parse_persona(v, vl);
  if (b8g_lat_find_str(json, jlen, "display", &v, &vl))
    req.display = b8g_lattice_parse_display(v, vl);
  if (b8g_lat_find_str(json, jlen, "locality", &v, &vl))
    req.locality = b8g_lattice_parse_locality(v, vl);
  if (b8g_lat_find_str(json, jlen, "lifetime", &v, &vl))
    req.lifetime = b8g_lattice_parse_lifetime(v, vl);

  uint32_t viol = b8g_lattice_check_admissibility(host_lat, &req);
  if (out_violations) *out_violations = viol;
  if (viol != B8G_LATTICE_OK) return false;
  if (out_eff) *out_eff = b8g_lattice_meet(host_lat, &req);
  return true;
}
