/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * kernel/modules/hyperv/gpu-desktop.ts — Hardware GPU-Accelerated Hyper-V VT-x Desktop.
 *
 * Zero pixel copy! The 64-bit ASM guest inside Hyper-V emits 8 compact 32-byte
 * GPU commands (256 bytes total) and rings `out 0xB801`; `stealify-gpu.dll`
 * executes them natively on your real Windows GPU (D3D11 + DXGI VSync swapchain)!
 *
 * Run from your PowerShell terminal:
 *   cd E:\awesome-os.worktrees\github.com\stealify\modules\kernel
 *   E:\awesome-os\bin\stealify.exe modules\hyperv\gpu-desktop.ts
 */

const W = 640;
const H = 360;
const VM_CMD_OFF = 1344;
const GPU_CMD_OFF = 512;

const writeStr = (buf: Uint8Array, off: number, s: string): void => {
  for (let i = 0; i < s.length; i++) buf[off + i] = s.charCodeAt(i);
  buf[off + s.length] = 0;
};

/* 1. Open native D3D11/DXGI Hardware GPU (`stealify-gpu.dll`) centered 800x600 with X on top */
const gpu = ffi.b8g('stealify-gpu.dll');
const gpuAb = new ArrayBuffer(gpu.info().arenaMinBytes);
const gpuDv = new DataView(gpuAb);
const gpuBytes = new Uint8Array(gpuAb);
gpu.init(gpuAb);
gpuDv.setUint32(4, W, true);
gpuDv.setUint32(8, H, true);
gpuDv.setUint32(20, 1 | 16, true); // TOPMOST | CENTERED (with titlebar + X on top)
gpuDv.setUint32(44, 0, true);      // monitor_idx: 0
gpuDv.setUint32(48, 800, true);    // window width
gpuDv.setUint32(52, 600, true);    // window height
writeStr(gpuBytes, 200, 'AwesomeOS B8G VM — Native D3D11/DXGI Hardware GPU (Hyper-V VT-x)');

/* 2. Open Hyper-V VT-x 64-bit ASM VM (`out/b8g-whp-boot.dll`) in GPU Doorbell mode (op = 3) */
const vm = ffi.b8g('out/b8g-whp-boot.dll');
const vmAb = new ArrayBuffer(vm.info().arenaMinBytes);
const vmDv = new DataView(vmAb);
const vmBytes = new Uint8Array(vmAb);
vm.init(vmAb);
writeStr(vmBytes, 64, 'out/b8g-mbr.bin');
writeStr(vmBytes, 320, 'out/b8g-stage2-64.bin');

/* 3. Live Hardware VSync Loop: Hyper-V 64-bit ASM GPU Ring (256 B) -> RTX D3D11 GPU! */
while (true) {
  vmDv.setUint32(44, gpuDv.getUint32(24, true), true); // mouse_x
  vmDv.setUint32(48, gpuDv.getUint32(28, true), true); // mouse_y
  if (vm.step(3, 0n) !== 0n) break;
  const cmdCount = vmDv.getUint32(56, true);
  gpuDv.setUint32(16, cmdCount, true);
  gpuBytes.set(new Uint8Array(vmAb, VM_CMD_OFF, cmdCount * 32), GPU_CMD_OFF);
  if (gpu.step(1, 0n) !== 0n) break; // D3D11 Present(1, 0) provides hardware VSync!
}

vm.close();
gpu.close();
