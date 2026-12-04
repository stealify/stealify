/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * kernel/modules/boot/mbr-16-to-64.mts — 512 B 16-bit Real-Mode MBR -> 64-bit Long Mode.
 * Origin 0x7C00: Fast A20 + COM1 -> 4-level PAE identity page tables (0..4MB) ->
 * 64-bit GDT + IA32_EFER.LME + CR0.PG|PE -> far jump to Stage-2 @ 0x00020000.
 */
import { asm } from './asm-unit.mts';

export const mbrBootAsm = asm`
.intel_syntax noprefix
.code16
.section .text,"ax"
.globl _start
_start:
  cli
  xor ax, ax
  mov ds, ax
  mov es, ax
  mov ss, ax
  mov sp, 0x7C00

  /* Fast A20 Gate (port 0x92) */
  in al, 0x92
  or al, 2
  out 0x92, al

  /* COM1 (0x3F8) 115200 8N1 */
  mov dx, 0x3F9
  xor al, al
  out dx, al
  mov dx, 0x3FB
  mov al, 0x80
  out dx, al
  mov dx, 0x3F8
  mov al, 0x01
  out dx, al
  mov dx, 0x3F9
  xor al, al
  out dx, al
  mov dx, 0x3FB
  mov al, 0x03
  out dx, al

  lea si, [mbr_msg]
.print_loop:
  lodsb
  test al, al
  jz .enter_lm64
  cmp dword ptr [0x40], 0
  je .serial_only
  mov ah, 0x0E
  xor bx, bx
  int 0x10
.serial_only:
  mov dx, 0x3F8
  out dx, al
  jmp .print_loop

.enter_lm64:
  mov ax, 0x1000
  mov es, ax
  xor di, di
  xor ax, ax
  mov cx, 0x1800
  cld
  rep stosw

  mov dword ptr es:[0x0000], 0x00011003
  mov dword ptr es:[0x1000], 0x00012003
  mov dword ptr es:[0x2000], 0x00000083
  mov dword ptr es:[0x2008], 0x00200083

  lgdt [gdt_desc]

  mov eax, cr4
  or eax, 0x20
  mov cr4, eax

  mov eax, 0x10000
  mov cr3, eax

  mov ecx, 0xC0000080
  rdmsr
  or eax, 0x100
  wrmsr

  mov eax, cr0
  or eax, 0x80000001
  mov cr0, eax

  .byte 0x66, 0xEA
  .long 0x00020000
  .word 0x0008

.p2align 3
gdt_start:
  .quad 0x0000000000000000
  .quad 0x00AF9A000000FFFF
  .quad 0x00CF92000000FFFF
gdt_end:

gdt_desc:
  .word gdt_end - gdt_start - 1
  .long gdt_start

mbr_msg:
  .asciz "B8G-MBR->LM64\r\n"

.org 510
.word 0xAA55
`;
