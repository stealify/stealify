/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * kernel/modules/hyperv/desktop.ts — Live 800x600 Centered Hyper-V VT-x VM -> `stealify-display.dll`.
 * Run from your PowerShell terminal:
 *   cd stealify/modules/kernel && stealify modules/hyperv/desktop.ts
 */

const W = 640;
const H = 360;
const FRAME_BYTES = W * H * 4;
const DISPLAY_HDR = 320;
const VM_FRAME_OFF = 1344;

const k32 = ffi.open('kernel32.dll');
const sleepFn = ffi.sym(k32, 'Sleep');

const writeStr = (buf: Uint8Array, off: number, s: string): void => {
  for (let i = 0; i < s.length; i++) buf[off + i] = s.charCodeAt(i);
  buf[off + s.length] = 0;
};

/* 1. Open libdisplay (`stealify-display.dll`) centered 800x600 with X on top */
const disp = ffi.b8g('stealify-display.dll');
const dispAb = new ArrayBuffer(DISPLAY_HDR + FRAME_BYTES);
const dispDv = new DataView(dispAb);
const dispBytes = new Uint8Array(dispAb);
const dispPixels = new Uint8Array(dispAb, DISPLAY_HDR, FRAME_BYTES);
disp.init(dispAb);
dispDv.setUint32(4, W, true);
dispDv.setUint32(8, H, true);
dispDv.setUint32(36, 1 | 16, true); // TOPMOST | CENTERED (with titlebar + X on top)
dispDv.setUint32(48, 0, true);      // monitor_idx: 0 (primary)
dispDv.setUint32(56, 800, true);    // initial window width
dispDv.setUint32(60, 600, true);    // initial window height
writeStr(dispBytes, 64, 'AwesomeOS B8G VM via stealify-display (Hyper-V VT-x)');

/* 2. Open decoupled Hyper-V VT-x VM (`out/b8g-whp-boot.dll`) */
const vm = ffi.b8g('out/b8g-whp-boot.dll');
const vmAb = new ArrayBuffer(vm.info().arenaMinBytes);
const vmDv = new DataView(vmAb);
const vmBytes = new Uint8Array(vmAb);
const vmPixels = new Uint8Array(vmAb, VM_FRAME_OFF, FRAME_BYTES);
vm.init(vmAb);
writeStr(vmBytes, 64, 'out/b8g-mbr.bin');
writeStr(vmBytes, 320, 'out/b8g-stage2-64.bin');

/* 3. Live 60 FPS pipe: Hyper-V VM FrameArena -> stealify-display.dll */
while (true) {
  vmDv.setUint32(44, dispDv.getUint32(16, true), true);
  vmDv.setUint32(48, dispDv.getUint32(20, true), true);
  if (vm.step(2, 0n) !== 0n) break;
  dispPixels.set(vmPixels);
  if (disp.step(1, 0n) !== 0n) break;
  ffi.call(sleepFn, 16);
}

vm.close();
disp.close();
ffi.close(k32);
