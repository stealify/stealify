/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * stealify/lib/core/stealify.mts — Canonical ES Module Entrypoint for `stealify/core`.
 *
 * Exports the pure class hierarchy (`TreeStream`, `AstStream`, `AstTransform`,
 * `CompileUnit`, `FfiHandle`, `B8gModule`, `StealifyLoaderHooks`) and `cc\`...\``.
 * ZERO `node:*` imports.
 */

export {
  ArenaBuffer,
  ArenaRangeStream,
  B8gArenaV1,
  B8G_ARENA_ALIGN,
  B8G_ARENA_HEADER_BYTES,
  B8G_ARENA_MAGIC,
  FrameArena,
  RingArena,
  SlabArena,
  align64,
  type ArenaChunk,
  type BackingBuffer,
} from './arena.mts';
export {
  AstStream,
  AstTransform,
  Pipeline7Tuple,
  TreeStream,
  type AstNode,
  type TreeNode,
} from './streams.mts';
export {
  B8gModule,
  CompileUnit,
  FfiHandle,
  cc,
  type B8gModInfo,
  type CompileUnitOptions,
  type FfiArg,
  type GlobalFfi,
} from './compile-unit.mts';
export {
  StealifyLoaderHooks,
  type EntrypointKind,
  type ResolvedEntrypoint,
  type StealifyManifest,
} from './loader-hooks.mts';
