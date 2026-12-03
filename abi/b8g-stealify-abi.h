/* SPDX-License-Identifier: BSD-3-Clause */
/*
 * stealify/abi/b8g-stealify-abi.h
 *
 * Universal 4-symbol C11 ABI for `lo` / `inmem-linker` / `stealifylang`
 * dynamically loadable in-RAM modules (.dll / .so / .b8g slab).
 *
 * Compile any B8G C11 module with `-DB8G_SHARED -shared` to emit a loadable
 * library, or without `-DB8G_SHARED` to emit a standalone CLI executable.
 */
#pragma once
#include <stdint.h>

#define B8G_STEALIFY_ABI_MAGIC 0x33564742u /* "BGV3" */
#define B8G_STEALIFY_ABI_VER   1u

#if defined(_WIN32)
  #if defined(B8G_SHARED)
    #define B8G_STEALIFY_EXPORT __declspec(dllexport)
  #else
    #define B8G_STEALIFY_EXPORT
  #endif
#else
  #define B8G_STEALIFY_EXPORT __attribute__((visibility("default")))
#endif

typedef struct {
  uint32_t magic;
  uint32_t abi_version;
  uint32_t caps_mask;
  uint32_t arena_min_bytes;
  const char *name;
  const char *oci_ref;
} b8g_lo_info_t;

/* Shared VirtIO Bus Directory at offset 0 of B8G_ARENA_V1 (64B-aligned) */
typedef struct {
  uint32_t magic;            /* B8G_STEALIFY_ABI_MAGIC */
  uint32_t abi_version;      /* B8G_STEALIFY_ABI_VER */
  uint64_t display_fb_ptr;   /* virtio-gpu: raw 1024x640 BGRX framebuffer ptr */
  uint32_t display_w;
  uint32_t display_h;
  uint32_t virtio_flags;     /* bit0=gpu, bit1=blk, bit2=net/slab, bit3=wasi, bit4=vulkan */
  uint32_t slab_router_off;  /* offset of b8g_web_slab_t inside B8G_ARENA_V1 */
  uint32_t wasi_scratch_off; /* offset of WASI/B8G-SI scratch inside B8G_ARENA_V1 */
  uint32_t reserved[7];
} b8g_lo_bus_t;

/* Canonical 4-symbol module contract */
typedef const b8g_lo_info_t *(*b8g_mod_info_fn)(void);
typedef int32_t (*b8g_mod_init_fn)(void *arena_ptr, uint64_t arena_bytes);
typedef int64_t (*b8g_mod_step_fn)(uint32_t op, uint64_t arg);
typedef void    (*b8g_mod_close_fn)(void);

/* OASIS VirtIO MMIO v2 + Multi-Capset GPU + WHP Constants & Flight-Recorder Ring */
#define B8G_VIRTIO_MMIO_MAGIC       0x74726976u
#define B8G_VIRTIO_MMIO_VERSION     2u
#define B8G_VIRTQ_DESC_F_NEXT       1u
#define B8G_VIRTQ_DESC_F_WRITE      2u
#define B8G_CAPSET_VENUS            4u
#define B8G_CAPSET_GFXSTREAM_VULKAN 8u
#define B8G_CAPSET_GFXSTREAM_GLES   9u
#define B8G_CAPSET_B8G_GPU          64u
#define B8G_VIRTIO_DEV_NET          1u
#define B8G_VIRTIO_DEV_BLK          2u
#define B8G_VIRTIO_DEV_RNG          4u
#define B8G_VIRTIO_DEV_GPU          16u
#define B8G_VIRTIO_DEV_INPUT        18u
#define B8G_VIRTIO_DEV_SND          25u
#define B8G_VIRTIO_DEV_FS           26u

enum {
  WHvCapabilityCodeHypervisorPresent      = 0x00000000,
  WHvCapabilityCodeFeatures               = 0x00000001,
  WHvCapabilityCodeExtendedVmExits        = 0x00000002,
  WHvCapabilityCodeProcessorVendor        = 0x00001000,
  WHvCapabilityCodeProcessorFeatures      = 0x00001001,
  WHvCapabilityCodeProcessorXsaveFeatures = 0x00001003,
  B8G_WHP_CAP_SENTINEL                    = 0x7FFFFFFF
};

enum {
  WHvPartitionPropertyCodeProcessorCount  = 0x00001FFF
};

#define B8G_KLOG_CAP  64u
#define B8G_KLOG_LINE 96u

typedef struct {
  uint32_t seq;
  uint32_t count;
  char lines[B8G_KLOG_CAP][B8G_KLOG_LINE];
} b8g_klog_t;

static inline void b8g_klog_push(b8g_klog_t *log, const char *msg) {
  if (!log || !msg) return;
  uint32_t slot = log->seq & (B8G_KLOG_CAP - 1u);
  uint32_t i = 0u;
  for (; msg[i] != '\0' && i + 1u < B8G_KLOG_LINE; ++i) log->lines[slot][i] = msg[i];
  log->lines[slot][i] = '\0';
  log->seq++;
  if (log->count < B8G_KLOG_CAP) log->count++;
}

/* Backward-compatible aliases */\n#define B8G_LO_ABI_MAGIC B8G_STEALIFY_ABI_MAGIC\n#define B8G_LO_ABI_VER   B8G_STEALIFY_ABI_VER\n#define B8G_LO_EXPORT    B8G_STEALIFY_EXPORT\n