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
  AsmUnit,
  B8gModule,
  CompileUnit,
  FfiHandle,
  asm,
  cc,
  type B8gModInfo,
  type CompileUnitOptions,
  type FfiArg,
  type GlobalFfi,
  type IsaTier,
  type UnitLang,
} from './compile-unit.mts';
export {
  StealifyLoaderHooks,
  type EntrypointKind,
  type ResolvedEntrypoint,
  type StealifyManifest,
} from './loader-hooks.mts';
export {
  ArenaHydrateTransform,
  BootStream,
  CasStream,
  VirtioTransform,
  VmRunSink,
  type BootFact,
  type CasRef,
  type HydratedArena,
  type HypervisorKind,
} from './boot-vm.mts';
export {
  CdpArenaTransport,
  CdpBus,
  CdpSession,
  type CdpError,
  type CdpMessage,
  type CdpMethodHandler,
} from './cdp-bus.mts';
export {
  CAPN_WORD_BYTES,
  CapnCapabilityBus,
  CapnSegment,
  alignWord8,
  type CapnEnvelope,
  type CapnHandler,
} from './capn-bus.mts';
export {
  SpinWaveDag,
  SpinWaveStream,
  SpinWaveTransform,
  type SpinWaveBatch,
} from './spinwave-stream.mts';
export {
  EsSubsetParser,
  EsToC11Transform,
  compileEsSubsetToUnit,
} from './es-to-c11.mts';
export {
  DISPLAY_HEADER_BYTES,
  DisplayDevice,
  type DisplayDeviceOptions,
  type DisplayInputState,
  type DisplayMonitorInfo,
} from './display-device.mts';
