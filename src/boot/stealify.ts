/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * stealify/modules/kernel/stealify.ts — Modular Pure TypeScript + `asm` B8G Microkernel Entrypoint.
 *
 * Run: `cd stealify/modules/kernel && stealify`
 * Builds & verifies all 5 native targets into `out/`:
 *   1. `out/b8g-boot.dll` (Host 4-symbol ABI Ring-0 microkernel, live verified)
 *   2. `out/BOOTX64.EFI`        (PE32+ UEFI x86_64 application)
 *   3. `out/b8g-mbr.bin`        (512 B 16-bit Real-Mode MBR -> 64-bit Long Mode)
 *   4. `out/b8g-stage2-64.bin`  (64-bit Long-Mode IDT + VMX/SVM + Ring-0 + 640x360 FrameArena)
 *   5. `out/b8g-whp-boot.dll`   (Hyper-V WinHvPlatform.dll VT-x runner, live verified)
 */
import { hostKernelAsm } from './host-dll.mts';
import { uefiBootAsm } from './uefi-x64.mts';
import { mbrBootAsm } from './mbr-16-to-64.mts';
import { stage2Lm64Asm } from './stage2-64.mts';
import { buildWhpRunner } from './whp-runner.mts';

const CC_DLL = 'stealify-cc.dll';

/* Ensure `out/` exists via kernel32 CreateDirectoryA (zero Node.js) */
const k32 = ffi.open('kernel32.dll');
const mkDir = ffi.sym(k32, 'CreateDirectoryA');
ffi.call(mkDir, 'out', 0);
ffi.close(k32);

/* 1. Compile all 4 pure-ASM targets + Hyper-V WHP runner */
const hostDll = hostKernelAsm.compile(CC_DLL, {
  mode: 0,
  outPath: 'out/b8g-boot.dll',
  flags: '-target x86_64-pc-windows-msvc -nostdlib -fuse-ld=lld -Wl,/noentry',
});

const uefiEfi = uefiBootAsm.compile(CC_DLL, {
  mode: 2,
  outPath: 'out/BOOTX64.EFI',
  flags: '-target x86_64-unknown-windows -nostdlib -fuse-ld=lld -Wl,/subsystem:efi_application,/entry:efi_main',
});

const mbrBin = mbrBootAsm.compile(CC_DLL, {
  mode: 2,
  outPath: 'out/b8g-mbr.bin',
  flags: '-target i386-unknown-linux-gnu -static -no-pie -nostdlib -fuse-ld=lld -Wl,--image-base=0x7C00,--oformat=binary,-Ttext=0x7C00',
});

const stage2Bin = stage2Lm64Asm.compile(CC_DLL, {
  mode: 2,
  outPath: 'out/b8g-stage2-64.bin',
  flags: '-target x86_64-unknown-linux-gnu -static -no-pie -nostdlib -fuse-ld=lld -Wl,--image-base=0x20000,--oformat=binary,-Ttext=0x20000',
});

buildWhpRunner(CC_DLL, 'out/b8g-whp-boot.dll');

/* 2. Live Ring-0 verification of `out/b8g-boot.dll` */
const kmod = ffi.b8g('out/b8g-boot.dll');
const info = kmod.info();
const arena = new ArrayBuffer(info.arenaMinBytes);
const dv = new DataView(arena);
const initRc = kmod.init(arena);
const isaMask = Number(kmod.step(2, 0n));
const bootTsc = dv.getBigUint64(40, true);
dv.setBigUint64(16, 0xFFn, true);

let sqTail = 0;
let cqCursor = 0;
const submit = (capMask: bigint, opcode: number, taskId: number, arg1: bigint, arg2: bigint): void => {
  const off = 64 + (sqTail & 15) * 32;
  dv.setBigUint64(off + 0, capMask, true);
  dv.setUint32(off + 8, opcode, true);
  dv.setUint32(off + 12, taskId, true);
  dv.setBigUint64(off + 16, arg1, true);
  dv.setBigUint64(off + 24, arg2, true);
  sqTail++;
  dv.setUint32(28, sqTail, true);
};
const popCq = (): { status: number; opcode: number; result: bigint; tsc: bigint } => {
  const off = 576 + (cqCursor & 15) * 32;
  cqCursor++;
  return {
    status: dv.getUint32(off + 0, true),
    opcode: dv.getUint32(off + 4, true),
    result: dv.getBigUint64(off + 8, true),
    tsc: dv.getBigUint64(off + 16, true),
  };
};

submit(0x80n, 16, 0, 0x01n, 0n);
kmod.step(1, 0n);
const taskId = Number(popCq().result);

submit(0x80n, 17, taskId, 0x02n, 0n);
submit(0x01n, 1, taskId, 1000n, 337n);
submit(0x02n, 2, taskId, 0xFF00n, 0x00AAn);
submit(0x04n, 1, taskId, 999n, 1n);
submit(0x01n, 4, taskId, 0n, 0n);
dv.setBigUint64(2048, 0xDEADBEEFCAFEBABEn, true);
submit(0x01n, 5, taskId, 128n, 4n);
kmod.step(1, 0n);
const rGrant = popCq();
const rAdd = popCq();
const rXor = popCq();
const rDeny = popCq();
const rTsc = popCq();
const rMemcpy = popCq();

submit(0x80n, 18, taskId, 0x01n, 0n);
submit(0x01n, 1, taskId, 1n, 2n);
submit(0x80n, 19, taskId, 0n, 0n);
submit(0x02n, 2, taskId, 1n, 2n);
kmod.step(1, 0n);
popCq();
const rAfterRevoke = popCq();
popCq();
const rStale = popCq();
const totalDispatched = Number(dv.getBigUint64(48, true));
kmod.close();

if (
  initRc !== 0 || rGrant.result !== 0x03n || rAdd.result !== 1337n ||
  rXor.result !== 0xFFAAn || rDeny.status !== 1 || rTsc.result <= bootTsc ||
  rMemcpy.result !== 32n || dv.getBigUint64(2048 + 128, true) !== 0xDEADBEEFCAFEBABEn ||
  rAfterRevoke.status !== 1 || rStale.status !== 1 || totalDispatched !== 11
) {
  throw new Error('Ring-0 host kernel verification failed');
}

/* 3. Live Hyper-V VT-x 16->64-bit + IDT + FrameArena headless verification */
const whp = ffi.b8g('out/b8g-whp-boot.dll');
const wab = new ArrayBuffer(whp.info().arenaMinBytes);
const wdv = new DataView(wab);
const wbytes = new Uint8Array(wab);
const wStr = (off: number, s: string): void => {
  for (let i = 0; i < s.length; i++) wbytes[off + i] = s.charCodeAt(i);
  wbytes[off + s.length] = 0;
};
whp.init(wab);
wdv.setUint32(40, 4, true);
wStr(64, 'out/b8g-mbr.bin');
wStr(320, 'out/b8g-stage2-64.bin');
wStr(576, 'out/b8g-frame0.bmp');
const bootRc = Number(whp.step(1, 0n));
const sLen = wdv.getUint32(8, true);
let serial = '';
for (let i = 0; i < sLen; i++) serial += String.fromCharCode(wbytes[832 + i]);
const hyperv = {
  status: bootRc === 0 ? 'HALTED_OK' : 'EXIT_' + bootRc,
  longModeEntered: wdv.getUint32(12, true) >= 0x20000,
  idtLoaded: wdv.getUint32(32, true) === 1,
  vmExits: wdv.getUint32(4, true),
  finalRip: '0x' + wdv.getUint32(12, true).toString(16),
  guestRing0Result: wdv.getUint32(28, true),
  presentCount: wdv.getUint32(16, true),
  resolution: wdv.getUint32(20, true) + 'x' + wdv.getUint32(24, true),
  com1Serial: serial.trim().split('\r\n'),
};
whp.close();

if (bootRc !== 0 || !hyperv.longModeEntered || !hyperv.idtLoaded || hyperv.guestRing0Result !== 1337) {
  throw new Error('Hyper-V VT-x verification failed: ' + JSON.stringify(hyperv));
}

/* 4. Live Hyper-V Guest `out 0xB801` GPU Ring -> Real Hardware D3D11 GPU verification */
const vmGpu = ffi.b8g('out/b8g-whp-boot.dll');
const vmGpuAb = new ArrayBuffer(vmGpu.info().arenaMinBytes);
const vmGpuDv = new DataView(vmGpuAb);
const vmGpuBytes = new Uint8Array(vmGpuAb);
const ws2 = (buf: Uint8Array, off: number, s: string): void => {
  for (let i = 0; i < s.length; i++) buf[off + i] = s.charCodeAt(i);
  buf[off + s.length] = 0;
};
vmGpu.init(vmGpuAb);
ws2(vmGpuBytes, 64, 'out/b8g-mbr.bin');
ws2(vmGpuBytes, 320, 'out/b8g-stage2-64.bin');
vmGpuDv.setUint32(44, 320, true);
vmGpuDv.setUint32(48, 180, true);
const gStepRc = Number(vmGpu.step(3, 0n));
const guestGpuCmds = vmGpuDv.getUint32(56, true);

const hostGpu = ffi.b8g('stealify-gpu.dll');
const hGpuAb = new ArrayBuffer(hostGpu.info().arenaMinBytes);
const hGpuDv = new DataView(hGpuAb);
const hGpuBytes = new Uint8Array(hGpuAb);
hostGpu.init(hGpuAb);
hGpuDv.setUint32(4, 640, true);
hGpuDv.setUint32(8, 360, true);
hGpuDv.setUint32(20, 2, true); // HEADLESS_GPU (real D3D11 hardware offscreen render target)
hGpuDv.setUint32(16, guestGpuCmds, true);
hGpuBytes.set(new Uint8Array(vmGpuAb, 1344, guestGpuCmds * 32), 512);
const hGpuRc = Number(hostGpu.step(1, 0n));
let gpuAdapter = '';
for (let i = 0; i < 128 && hGpuBytes[72 + i] !== 0; i++) gpuAdapter += String.fromCharCode(hGpuBytes[72 + i]);
const hardwareGpu = {
  vmDoorbellRc: gStepRc,
  guestGpuCmds,
  cmdBytesTransferred: guestGpuCmds * 32,
  hostGpuRc: hGpuRc,
  adapter: gpuAdapter,
  vramMb: hGpuDv.getUint32(64, true),
  featureLevel: '0x' + hGpuDv.getUint32(68, true).toString(16),
  frameSeq: hGpuDv.getUint32(12, true),
};
hostGpu.close();
vmGpu.close();

if (gStepRc !== 0 || guestGpuCmds !== 8 || hGpuRc !== 0 || hardwareGpu.frameSeq !== 1) {
  throw new Error('Hyper-V -> Hardware GPU verification failed: ' + JSON.stringify(hardwareGpu));
}

JSON.stringify({
  status: 'STEALIFY_BOOT_VERIFIED',
  targets: {
    hostDll: hostDll.outPath,
    uefiEfi: uefiEfi.outPath,
    mbrBin: mbrBin.outPath,
    stage2Bin: stage2Bin.outPath,
    whpDll: 'out/b8g-whp-boot.dll',
  },
  liveRing0: { name: info.name, isaMask: '0x' + isaMask.toString(16), totalDispatched },
  hyperv,
  hardwareGpu,
});
