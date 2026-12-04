/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * kernel/modules/core/ring0-asm.mts — Shared Freestanding x86_64 Ring-0 Microkernel Core.
 *
 * Embedded verbatim into Host DLL, UEFI BOOTX64.EFI, and 64-bit Long-Mode Stage-2.
 * Arena (`B8G_ARENA_V1`, 8192 B):
 *   [0..63]      Header (magic, abi_ver, isa_mask, allowed_mask, sq_head, sq_tail, cq_tail, task_count, boot_tsc, total_dispatched)
 *   [64..575]    SQ Ring (16 x 32 B)
 *   [576..1087]  CQ Ring (16 x 32 B)
 *   [1088..1343] Task Table (8 x 32 B, generation-bumped IDs)
 *   [2048..8191] Zero-Copy Payload Arena (6144 B, 8B-aligned rep movsq)
 */
import { asm } from './asm-unit.mts';

export const b8gCoreAsm = asm`
/* uint64_t b8g_probe_isa_mask(void) — live CPUID (leaf 1 & 7) + XGETBV(0) */
b8g_probe_isa_mask:
  push rbx
  xor r8, r8
  mov eax, 1
  xor ecx, ecx
  cpuid
  test ecx, (1 << 20)
  jz 1f
  or r8, 0x01
1:
  test ecx, (1 << 28)
  jz 2f
  or r8, 0x02
2:
  test ecx, (1 << 12)
  jz 3f
  or r8, 0x04
3:
  test ecx, (1 << 27)
  jz 6f
  or r8, 0x08
  xor ecx, ecx
  xgetbv
  mov r9d, eax
  and eax, 0x06
  cmp eax, 0x06
  jne 4f
  or r8, 0x40
4:
  and r9d, 0xE6
  cmp r9d, 0xE6
  jne 5f
  or r8, 0x80
5:
  mov eax, 7
  xor ecx, ecx
  cpuid
  test ebx, (1 << 5)
  jz 51f
  or r8, 0x10
51:
  test ebx, (1 << 16)
  jz 6f
  or r8, 0x20
6:
  mov rax, r8
  pop rbx
  ret

/* int32_t b8g_arena_init(void *rcx=arena, uint64_t rdx=bytes) */
b8g_arena_init:
  test rcx, rcx
  jz .b8g_init_fail
  cmp rdx, 8192
  jb .b8g_init_fail
  mov dword ptr [rcx + 0], 0x33564742
  mov dword ptr [rcx + 4], 1
  mov dword ptr [rcx + 24], 0
  mov dword ptr [rcx + 28], 0
  mov dword ptr [rcx + 32], 0
  mov dword ptr [rcx + 36], 0
  mov qword ptr [rcx + 48], 0
  lea r8, [rcx + 1088]
  mov r9d, 8
.init_tasks:
  mov dword ptr [r8 + 0], 0
  mov dword ptr [r8 + 4], 1
  mov qword ptr [r8 + 8], 0
  mov qword ptr [r8 + 16], 0
  add r8, 32
  dec r9d
  jnz .init_tasks
  rdtsc
  shl rdx, 32
  or rax, rdx
  mov [rcx + 40], rax
  push rcx
  call b8g_probe_isa_mask
  pop rcx
  mov [rcx + 8], rax
  xor eax, eax
  ret
.b8g_init_fail:
  mov eax, -1
  ret

/* Helper: resolve task slot from task_id in eax, arena in r10 -> slot ptr in r14 or 0 */
b8g_lookup_task:
  mov ecx, eax
  and ecx, 0xFFFF
  cmp ecx, 8
  jae .task_not_found
  shr eax, 16
  shl ecx, 5
  lea r14, [r10 + rcx + 1088]
  cmp dword ptr [r14 + 0], 1
  jne .task_not_found
  cmp dword ptr [r14 + 4], eax
  jne .task_not_found
  ret
.task_not_found:
  xor r14, r14
  ret

/* int64_t b8g_ring_dispatch(void *rcx=arena) -> dispatched count in rax */
b8g_ring_dispatch:
  push rbx
  push rsi
  push rdi
  push r12
  push r13
  push r14
  push r15
  mov r10, rcx
  xor r15, r15
  mov r8d, [r10 + 24]
  mov r9d, [r10 + 28]
  mov r11d, [r10 + 32]
  mov r12, [r10 + 16]

.disp_loop:
  cmp r8d, r9d
  je .disp_done
  mov edx, r8d
  and edx, 15
  shl edx, 5
  lea rbx, [r10 + rdx + 64]
  mov edx, r11d
  and edx, 15
  shl edx, 5
  lea r13, [r10 + rdx + 576]

  mov eax, [rbx + 8]
  mov [r13 + 4], eax
  mov edx, [rbx + 12]
  mov [r13 + 24], edx
  mov dword ptr [r13 + 28], 0

  mov rcx, [rbx + 0]
  test rcx, rcx
  jz .disp_deny
  mov rdx, r12
  and rdx, rcx
  cmp rdx, rcx
  jne .disp_deny

  mov eax, [rbx + 8]
  cmp eax, 16
  je .do_spawn
  cmp eax, 17
  je .do_grant
  cmp eax, 18
  je .do_revoke
  cmp eax, 19
  je .do_unload

  mov eax, [rbx + 12]
  test eax, eax
  jz .exec_op
  call b8g_lookup_task
  test r14, r14
  jz .disp_deny
  mov rcx, [rbx + 0]
  mov rdx, [r14 + 8]
  and rdx, rcx
  cmp rdx, rcx
  jne .disp_deny
  inc qword ptr [r14 + 16]

.exec_op:
  mov dword ptr [r13 + 0], 0
  mov eax, [rbx + 8]
  cmp eax, 1
  je .do_add64
  cmp eax, 2
  je .do_xor64
  cmp eax, 3
  je .do_isa
  cmp eax, 4
  je .do_rdtsc
  cmp eax, 5
  je .do_memcpy
  xor rax, rax
  jmp .disp_store

.do_add64:
  mov rax, [rbx + 16]
  add rax, [rbx + 24]
  jmp .disp_store

.do_xor64:
  mov rax, [rbx + 16]
  xor rax, [rbx + 24]
  jmp .disp_store

.do_isa:
  mov rax, [r10 + 8]
  jmp .disp_store

.do_rdtsc:
  rdtsc
  shl rdx, 32
  or rax, rdx
  jmp .disp_store

.do_memcpy:
  mov rax, [rbx + 16]
  mov rdi, rax
  and rdi, 0xFFF
  lea rdi, [r10 + rdi + 2048]
  mov rsi, rax
  shr rsi, 16
  and rsi, 0xFFF
  lea rsi, [r10 + rsi + 2048]
  mov rcx, [rbx + 24]
  and rcx, 0xFF
  mov rax, rcx
  shl rax, 3
  cld
  rep movsq
  jmp .disp_store

.do_spawn:
  xor ecx, ecx
.spawn_scan:
  cmp ecx, 8
  je .spawn_full
  mov edx, ecx
  shl edx, 5
  lea r14, [r10 + rdx + 1088]
  cmp dword ptr [r14 + 0], 0
  je .spawn_take
  inc ecx
  jmp .spawn_scan
.spawn_take:
  mov dword ptr [r14 + 0], 1
  mov rax, [rbx + 16]
  mov [r14 + 8], rax
  mov qword ptr [r14 + 16], 0
  inc dword ptr [r10 + 36]
  mov eax, [r14 + 4]
  shl eax, 16
  or eax, ecx
  mov dword ptr [r13 + 0], 0
  jmp .disp_store
.spawn_full:
  mov dword ptr [r13 + 0], 6
  xor rax, rax
  jmp .disp_store

.do_grant:
  mov eax, [rbx + 12]
  call b8g_lookup_task
  test r14, r14
  jz .no_such_task
  mov rax, [rbx + 16]
  or [r14 + 8], rax
  mov rax, [r14 + 8]
  mov dword ptr [r13 + 0], 0
  jmp .disp_store

.do_revoke:
  mov eax, [rbx + 12]
  call b8g_lookup_task
  test r14, r14
  jz .no_such_task
  mov rax, [rbx + 16]
  not rax
  and [r14 + 8], rax
  mov rax, [r14 + 8]
  mov dword ptr [r13 + 0], 0
  jmp .disp_store

.do_unload:
  mov eax, [rbx + 12]
  call b8g_lookup_task
  test r14, r14
  jz .no_such_task
  mov eax, [r14 + 4]
  mov dword ptr [r14 + 0], 0
  mov qword ptr [r14 + 8], 0
  inc dword ptr [r14 + 4]
  and dword ptr [r14 + 4], 0xFFFF
  jnz 1f
  mov dword ptr [r14 + 4], 1
1:
  dec dword ptr [r10 + 36]
  mov dword ptr [r13 + 0], 0
  jmp .disp_store

.no_such_task:
  mov dword ptr [r13 + 0], 8
  xor rax, rax
  jmp .disp_store

.disp_deny:
  mov dword ptr [r13 + 0], 1
  xor rax, rax

.disp_store:
  mov [r13 + 8], rax
  rdtsc
  shl rdx, 32
  or rax, rdx
  mov [r13 + 16], rax
  inc r8d
  inc r11d
  inc r15
  jmp .disp_loop

.disp_done:
  mov [r10 + 24], r8d
  mov [r10 + 32], r11d
  add [r10 + 48], r15
  mov rax, r15
  pop r15
  pop r14
  pop r13
  pop r12
  pop rdi
  pop rsi
  pop rbx
  ret
`;
