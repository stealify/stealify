/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * stealify/stealify.mts — Canonical Root ES Module Entrypoint for `@stealify/stealify`.
 *
 * Modlet layout under `./src/<modlet>/`, compiled outputs under `./out/`.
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
} from './src/arena/arena.mts';
export {
  AstStream,
  AstTransform,
  Pipeline7Tuple,
  TreeStream,
  type AstNode,
  type TreeNode,
} from './src/streams/streams.mts';
export {
  SpinWaveDag,
  SpinWaveStream,
  SpinWaveTransform,
  type SpinWaveBatch,
} from './src/streams/spinwave-stream.mts';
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
} from './src/compiler/compile-unit.mts';
export {
  EsSubsetParser,
  EsToC11Transform,
  compileEsSubsetToUnit,
} from './src/compiler/es-to-c11.mts';
export {
  DISPLAY_HEADER_BYTES,
  DisplayDevice,
  type DisplayDeviceOptions,
  type DisplayInputState,
  type DisplayMonitorInfo,
} from './src/display/display-device.mts';
export {
  BootStream,
  CasStream,
  type BootFact,
  type CasRef,
  type HypervisorKind,
} from './src/boot/boot-stream.mts';
export {
  ArenaHydrateTransform,
  VirtioTransform,
  VmRunSink,
  type HydratedArena,
} from './src/vm/vm.mts';
export {
  CdpArenaTransport,
  CdpBus,
  CdpSession,
  type CdpError,
  type CdpMessage,
  type CdpMethodHandler,
} from './src/protocols/cdp-bus.mts';
export {
  CAPN_WORD_BYTES,
  CapnCapabilityBus,
  CapnSegment,
  alignWord8,
  type CapnEnvelope,
  type CapnHandler,
} from './src/protocols/capn-bus.mts';
export {
  StealifyLoaderHooks,
  type EntrypointKind,
  type ResolvedEntrypoint,
  type StealifyManifest,
} from './src/loader/loader-hooks.mts';
