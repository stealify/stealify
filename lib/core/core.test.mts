/* SPDX-License-Identifier: BSD-3-Clause */
import {
  AstTransform,
  B8G_ARENA_MAGIC,
  CompileUnit,
  FrameArena,
  Pipeline7Tuple,
  RingArena,
  SlabArena,
  StealifyLoaderHooks,
  cc,
} from './stealify.mts';

const u1 = cc`int a(){return 1;}`;
const u2 = cc({ lang: 'c11', name: 'b' })`int b(){return 2;}`;
const linked = u1.link(u2);
if (!(linked instanceof CompileUnit)) throw new Error('expected CompileUnit');

/* 7-Tuple drain: 1 AstStream producer -> .tee() into 2 AstTransform branches -> 1 sink */
const sunk: string[] = [];
const sink = new WritableStream<string>({
  write(chunk) { sunk.push(chunk); },
});
await new Pipeline7Tuple(linked.toAstStream())
  .branch(new AstTransform((n) => `name:${n.name}`))
  .branch(new AstTransform((n) => `depth:${n.depth}`))
  .drain(sink);

if (sunk.length !== 4) throw new Error(`expected 4 drained items, got ${sunk.length}`);

/* Crisp Arena classes */
const ring = new RingArena(1024, true);
if (!ring.verifyHeader() || ring.magic !== B8G_ARENA_MAGIC) throw new Error('bad RingArena header');
const payload = new Uint8Array([1, 2, 3, 4]);
ring.writeFrame(payload);
const readBack = ring.readFrame();
if (!readBack || readBack.length !== 4 || readBack[3] !== 4) throw new Error('bad RingArena roundtrip');

const slab = new SlabArena(32, 8);
const s0 = slab.allocSlot();
if (s0 !== 0 || slab.slotSize !== 64) throw new Error('bad SlabArena alignment');
slab.freeSlot(s0);

const frame = new FrameArena(640, 480);
if (frame.pixels().byteLength !== 640 * 4 * 480) throw new Error('bad FrameArena size');

/* Positioned range reads & seekable ArenaRangeStream */
const slice = ring.readRange(64, 72);
if (slice.offset !== 64 || slice.end !== 72 || slice.length !== 8) throw new Error('bad readRange');
const rs = ring.toRangeStream(64, 128, 16);
rs.seek(96);
const rangeOffsets: number[] = [];
for await (const chunk of rs) rangeOffsets.push(chunk.offset);
if (rangeOffsets.length !== 2 || rangeOffsets[0] !== 96 || rangeOffsets[1] !== 112) {
  throw new Error(`bad seeked range offsets: ${rangeOffsets.join(',')}`);
}

/* Entrypoint priority: .json > .ts > .mts */
const hooks = new StealifyLoaderHooks();
const p1 = hooks.resolveFolder('mod', (p) => p === 'mod/stealify.json' || p === 'mod/stealify.ts' || p === 'mod/stealify.mts');
const p2 = hooks.resolveFolder('mod', (p) => p === 'mod/stealify.ts' || p === 'mod/stealify.mts');
const p3 = hooks.resolveFolder('mod', (p) => p === 'mod/stealify.mts');
if (p1?.kind !== 'json' || p2?.kind !== 'ts' || p3?.kind !== 'mts') throw new Error('bad priority order');

console.log(JSON.stringify({
  status: 'PASS',
  linked: linked.name,
  drained: sunk,
  ringMagic: '0x' + ring.magic.toString(16),
  slabAligned: slab.slotSize,
  frameBytes: frame.pixels().byteLength,
  priority: [p1.kind, p2.kind, p3.kind],
}));
