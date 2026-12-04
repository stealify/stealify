# `stealify/src/boot` — Unified Boot === Init Modlet (Pure TypeScript + `asm`)

In Stealify, **boot is always equal to init** — there is no separate legacy kernel vs. initramfs split. One unified modlet owns hardware discovery (`BootStream`), CAS hydration (`CasStream`), freestanding x86_64 ASM Ring-0 execution (`ring0-asm.mts`), 16→64-bit MBR + UEFI boot images, and Hyper-V VT-x + native D3D11/DXGI GPU execution:

```text
src/boot/
├── stealify.ts          # Single entrypoint: builds & verifies all 5 boot targets into out/
├── boot-stream.mts      # BootStream, CasStream, BootFact, CasRef, HypervisorKind
├── asm-unit.mts         # `asm` tagged template & AsmUnit FFI compiler
├── ring0-asm.mts        # Shared x86_64 ASM Ring-0 core (CPUID+XGETBV, RDTSC, tasks, cap gate, SQ/CQ, MEMCPY)
├── mbr-16-to-64.mts     # 512 B 16-bit Real-Mode MBR -> A20 + COM1 + 4-level PAE paging + GDT -> 64-bit Long Mode
├── stage2-64.mts        # 64-bit Stage-2: 256-entry IDT + VMX/SVM + Ring-0 + FrameArena + out 0xB801 GPU ring
├── uefi-x64.mts         # PE32+ BOOTX64.EFI embedding ring0-asm.mts
├── host-dll.mts         # 4-symbol B8G_STEALIFY_ABI host native DLL
├── whp-runner.mts       # Decoupled Hyper-V WinHvPlatform.dll (VT-x) runner
├── desktop.ts           # Live 800x600 software FrameArena -> stealify-display.dll
└── gpu-desktop.ts       # Live 800x600 hardware D3D11/DXGI GPU -> stealify-gpu.dll
```

Higher-level VM orchestration (`ArenaHydrateTransform`, `VirtioTransform`, `VmRunSink`) lives in `../vm/vm.mts` and consumes `../boot/*`.

## Quick Start

```powershell
cd stealify/src/boot
stealify                 # builds & verifies all 5 boot targets + Ring-0 + Hyper-V + RTX GPU
stealify gpu-desktop.ts  # opens live 800x600 hardware D3D11/DXGI Hyper-V VM window
stealify desktop.ts      # opens live 800x600 software FrameArena Hyper-V VM window
```
