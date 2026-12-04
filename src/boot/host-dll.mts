/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * kernel/modules/host/host-dll.mts — 4-Symbol B8G_STEALIFY_ABI Host Native Kernel DLL.
 * Wraps shared `b8gCoreAsm` for live host execution via `globalThis.ffi.b8g()`.
 */
import { asm } from './asm-unit.mts';
import { b8gCoreAsm } from './ring0-asm.mts';

export const hostKernelAsm = asm`
.intel_syntax noprefix

.section .drectve,"yn"
.ascii " -export:b8g_mod_info -export:b8g_mod_init -export:b8g_mod_step -export:b8g_mod_close "

.section .rdata,"dr"
str_name:
  .asciz "b8g-kernel-asm"
str_oci:
  .asciz "oci://stealify/modules/kernel:2.0.0"

.p2align 3
g_mod_info:
  .long 0x33564742
  .long 1
  .long 1
  .long 8192
  .quad str_name
  .quad str_oci

.section .bss,"bw"
.p2align 3
g_arena:
  .quad 0

.section .text,"xr"
${b8gCoreAsm.source}

.globl b8g_mod_info
b8g_mod_info:
  lea rax, [rip + g_mod_info]
  ret

.globl b8g_mod_init
b8g_mod_init:
  push rcx
  call b8g_arena_init
  pop rcx
  test eax, eax
  jnz 1f
  mov [rip + g_arena], rcx
1:
  ret

.globl b8g_mod_step
b8g_mod_step:
  mov r10, [rip + g_arena]
  test r10, r10
  jz .mod_fail
  cmp ecx, 2
  je .mod_isa
  cmp ecx, 1
  jne .mod_fail
  mov rcx, r10
  jmp b8g_ring_dispatch
.mod_isa:
  mov rax, [r10 + 8]
  ret
.mod_fail:
  mov rax, -1
  ret

.globl b8g_mod_close
b8g_mod_close:
  mov qword ptr [rip + g_arena], 0
  ret
`;
