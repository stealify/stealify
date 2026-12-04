/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * kernel/modules/boot/uefi-x64.mts — PE32+ UEFI x86_64 Boot Image (`BOOTX64.EFI`).
 * Embeds shared `b8gCoreAsm`, initializes 8192 B B8G_ARENA_V1 in .bss,
 * dispatches OP_ADD64(1000, 337) on bare metal, prints pass/fail via EFI ConOut.
 */
import { asm } from './asm-unit.mts';
import { b8gCoreAsm } from './ring0-asm.mts';

export const uefiBootAsm = asm`
.intel_syntax noprefix

.section .rdata,"dr"
.p2align 1
efi_banner:
  .short 'B','8','G','-','K','E','R','N','E','L',' '
  .short 'U','E','F','I',' ','x','8','6','_','6','4',' '
  .short 'B','O','O','T',13,10,0
efi_pass:
  .short 'B','8','G','-','K','E','R','N','E','L',' '
  .short 'R','I','N','G','0',' ','P','A','S','S',13,10,0
efi_fail:
  .short 'B','8','G','-','K','E','R','N','E','L',' '
  .short 'R','I','N','G','0',' ','F','A','I','L',13,10,0

.section .bss,"bw"
.p2align 6
b8g_efi_arena:
  .space 8192

.section .text,"xr"
${b8gCoreAsm.source}

.globl efi_main
efi_main:
  push rbx
  sub rsp, 48
  mov rbx, rdx

  mov rcx, [rbx + 64]
  lea rdx, [rip + efi_banner]
  mov rax, [rcx + 8]
  call rax

  lea rcx, [rip + b8g_efi_arena]
  mov edx, 8192
  call b8g_arena_init
  test eax, eax
  jnz .efi_boot_fail

  lea r10, [rip + b8g_efi_arena]
  mov qword ptr [r10 + 16], 0xFF
  mov qword ptr [r10 + 64 + 0], 1
  mov dword ptr [r10 + 64 + 8], 1
  mov dword ptr [r10 + 64 + 12], 0
  mov qword ptr [r10 + 64 + 16], 1000
  mov qword ptr [r10 + 64 + 24], 337
  mov dword ptr [r10 + 28], 1

  mov rcx, r10
  call b8g_ring_dispatch
  cmp rax, 1
  jne .efi_boot_fail
  lea r10, [rip + b8g_efi_arena]
  cmp qword ptr [r10 + 576 + 8], 1337
  jne .efi_boot_fail

  lea rdx, [rip + efi_pass]
  jmp .efi_print_exit

.efi_boot_fail:
  lea rdx, [rip + efi_fail]

.efi_print_exit:
  mov rcx, [rbx + 64]
  mov rax, [rcx + 8]
  call rax
  xor eax, eax
  add rsp, 48
  pop rbx
  ret
`;
