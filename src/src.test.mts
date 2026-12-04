/* SPDX-License-Identifier: BSD-3-Clause */
import {
  ArenaHydrateTransform,
  AstTransform,
  B8G_ARENA_MAGIC,
  BootStream,
  CapnCapabilityBus,
  CapnSegment,
  CasStream,
  CdpArenaTransport,
  CdpBus,
  CompileUnit,
  FrameArena,
  Pipeline7Tuple,
  RingArena,
  SlabArena,
  SpinWaveDag,
  StealifyLoaderHooks,
  VmRunSink,
  cc,
} from '../stealify.mts';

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

/* Boot -> CAS -> ArenaHydrate -> VmRunSink */
const boot = BootStream.fromHost('file:///E:/awesome-os.oci', 'whp');
const cas = new CasStream('file:///E:/awesome-os.oci', [
  { kind: 'ring', name: 'ttyS0', origin: 'cas://ttyS0', digest: 'sha512:aaa', byteLength: 4096, shared: true },
  { kind: 'frame', name: 'virtio-gpu', origin: 'cas://gpu', digest: 'sha512:bbb', byteLength: 0, width: 320, height: 240 },
]);
const vmSink = new VmRunSink();
await new Pipeline7Tuple(cas).branch(new ArenaHydrateTransform()).drain(vmSink);
if (!vmSink.getArena('ttyS0')?.verifyHeader() || !vmSink.getArena('virtio-gpu')?.verifyHeader()) {
  throw new Error('VM arena hydration failed');
}

/* 1,024 parallel CDP contexts + Cap'n Proto zero-copy bus + CDP<->Cap'n bridge */
const cdp = new CdpBus();
const capn = new CapnCapabilityBus();
const echoCap = capn.exportCapability((_m, payload) => payload);
capn.mountOnCdp(cdp);

const sessions = Array.from({ length: 1024 }, (_, i) => cdp.attach(`vm-${i}`));
const replies = await Promise.all(
  sessions.map((s, i) => s.send('Capn.invoke', { capId: echoCap, methodId: 1, callId: i, text: `ctx-${i}` })),
);
if (cdp.sessionCount !== 1024 || replies[1023].result?.text !== 'ctx-1023') {
  throw new Error('1024 parallel CDP+Capn contexts failed');
}

/* Cap'n binary frame roundtrip over RingArena */
const seg = new CapnSegment(4096);
const wire = seg.encodeEnvelope({ capId: echoCap, methodId: 7, callId: 99, payload: new Uint8Array([9, 8, 7]) });
const decoded = CapnSegment.decodeEnvelope(wire);
if (decoded.capId !== echoCap || decoded.methodId !== 7 || decoded.payload[2] !== 7) {
  throw new Error('CapnSegment decode mismatch');
}
const cdpTransport = new CdpArenaTransport(vmSink.getArena<RingArena>('ttyS0')!);
cdpTransport.write({ id: 1, sessionId: 's-1', method: 'Runtime.evaluate' });
const cdpBack = cdpTransport.read();
if (cdpBack?.method !== 'Runtime.evaluate') throw new Error('CdpArenaTransport roundtrip failed');

/* SpinWave Dirty-Wave DAG driving CdpBus & CapnCapabilityBus in lockstep wave fronts */
const dag = new SpinWaveDag<{ id: number; sessionId: string; method: string; params: Record<string, unknown> }>();
const nRoot = dag.addNode({ id: 1, sessionId: 's-1', method: 'Capn.invoke', params: { capId: echoCap, text: 'wave0' } });
const nL = dag.addNode({ id: 2, sessionId: 's-2', method: 'Capn.invoke', params: { capId: echoCap, text: 'wave1-L' } });
const nR = dag.addNode({ id: 3, sessionId: 's-3', method: 'Capn.invoke', params: { capId: echoCap, text: 'wave1-R' } });
const nSink = dag.addNode({ id: 4, sessionId: 's-4', method: 'Capn.invoke', params: { capId: echoCap, text: 'wave2-sink' } });
dag.addEdge(nRoot, nL).addEdge(nRoot, nR).addEdge(nL, nSink).addEdge(nR, nSink);
dag.markDirty(nRoot);

const waveSizes: number[] = [];
await new Pipeline7Tuple(dag.toWaveStream())
  .branch(cdp.toSpinWaveTransform())
  .drain(new WritableStream({ write(batch) { waveSizes.push(batch.items.length); } }));
if (waveSizes.join(',') !== '1,2,1') throw new Error(`unexpected SpinWave fronts: ${waveSizes.join(',')}`);

console.log(JSON.stringify({
  status: 'PASS',
  bootFacts: boot.facts.length,
  vmArenas: [...vmSink.arenas.keys()],
  cdpParallelSessions: cdp.sessionCount,
  capnRoundtripBytes: wire.byteLength,
  spinWaveFronts: waveSizes,
  priority: [p1.kind, p2.kind, p3.kind],
}));
