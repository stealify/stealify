/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * lib/host.mts — Canonical High-Level Cross-OS Capability Object (`globalThis.host`).
 *
 * Complements low-level `b8g-stealify-abi.h` / `globalThis.lo` with one unified,
 * OCap-scoped high-level surface across Windows, Linux, macOS, and AwesomeOs PID-1:
 *   - `host.origin`   — current domain / cell / trust-boundary identity
 *   - `host.fs`       — capability-scoped VFS (`read`, `readText`, `write`, `exists`, `list`)
 *   - `host.registry` — unified cross-OS config (`winreg` / `/etc/*` / `macos-plist` / `cas-ldjson`)
 *   - `host.oci`      — first-class `v11` SHA-512 CAS & OCI artifact store (`list`, `add`, `get`, `has`, `verify`)
 *   - `host.modules`  — native `b8g-stealify-abi.h` module registry/loader
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export interface HostFsMount {
  readonly prefix: string; // virtual prefix, e.g. "/src" or "/etc"
  readonly realDir: string;
  readonly mode: 'ro' | 'rw';
}

export interface HostFs {
  read(vfsPath: string): Uint8Array;
  readText(vfsPath: string): string;
  write(vfsPath: string, data: Uint8Array | string): void;
  exists(vfsPath: string): boolean;
  list(vfsDir: string): string[];
}

export type RegistryBackendKind = 'winreg' | 'etc' | 'macos-plist' | 'cas-ldjson';

export interface HostRegistry {
  readonly backend: RegistryBackendKind;
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  list(prefix?: string): readonly { readonly key: string; readonly value: string }[];
  toLdjson(): string;
}

export interface HostOciEntry {
  readonly sha512: string;
  readonly casPath: string; // v11/files/<aa>/<sha512>
  readonly bytes: number;
  readonly tag?: string;
}

export interface HostOci {
  add(data: Uint8Array | string, tag?: string): HostOciEntry;
  get(sha512OrTag: string): Uint8Array;
  has(sha512OrTag: string): boolean;
  verify(sha512: string): boolean;
  list(): readonly HostOciEntry[];
}

export interface HostModules {
  register(name: string, loader: () => unknown): void;
  load<T = unknown>(name: string): T;
  list(): readonly string[];
}

export interface StealifyHost {
  readonly origin: string;
  readonly platform: NodeJS.Platform;
  readonly fs: HostFs;
  readonly registry: HostRegistry;
  readonly oci: HostOci;
  readonly modules: HostModules;
}

export interface CreateHostOptions {
  readonly origin?: string;
  readonly mounts?: readonly HostFsMount[];
  readonly ociDir?: string;
  readonly registryBackend?: RegistryBackendKind;
}

function sha512Hex(data: Uint8Array | string): string {
  return createHash('sha512').update(data).digest('hex');
}

function normalizeVfsPath(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/').filter(Boolean);
  const out: string[] = [];
  for (const part of parts) {
    if (part === '.') continue;
    if (part === '..') throw new Error(`host.fs path traversal rejected: ${p}`);
    out.push(part);
  }
  return '/' + out.join('/');
}

function detectRegistryBackend(platform: NodeJS.Platform): RegistryBackendKind {
  if (platform === 'win32') return 'winreg';
  if (platform === 'darwin') return 'macos-plist';
  if (platform === 'linux') return 'etc';
  return 'cas-ldjson';
}

export function createHost(opts: CreateHostOptions = {}): StealifyHost {
  const origin = opts.origin ?? 'system://local';
  const platform = process.platform;
  const mounts = (opts.mounts ?? []).map((m) => ({
    prefix: normalizeVfsPath(m.prefix),
    realDir: resolve(m.realDir),
    mode: m.mode,
  }));

  const resolveMount = (vfsPath: string, wantWrite: boolean): string => {
    const norm = normalizeVfsPath(vfsPath);
    for (const m of mounts) {
      if (norm === m.prefix || norm.startsWith(`${m.prefix}/`)) {
        if (wantWrite && m.mode !== 'rw') {
          throw new Error(`EACCES: host.fs mount ${m.prefix} is read-only`);
        }
        const rel = norm.slice(m.prefix.length).replace(/^\/+/, '');
        return rel ? join(m.realDir, rel) : m.realDir;
      }
    }
    throw new Error(`ENOENT: path not projected into host.fs: ${norm}`);
  };

  const fsCap: HostFs = {
    read(vfsPath) {
      return new Uint8Array(readFileSync(resolveMount(vfsPath, false)));
    },
    readText(vfsPath) {
      return readFileSync(resolveMount(vfsPath, false), 'utf8');
    },
    write(vfsPath, data) {
      const target = resolveMount(vfsPath, true);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, data);
    },
    exists(vfsPath) {
      try {
        return existsSync(resolveMount(vfsPath, false));
      } catch {
        return false;
      }
    },
    list(vfsDir) {
      const target = resolveMount(vfsDir, false);
      return readdirSync(target).sort();
    },
  };

  // Unified cross-OS registry (normalized namespace -> deterministic LDJSON store)
  const regMap = new Map<string, string>();
  const normKey = (k: string) => k.trim().replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  const registryCap: HostRegistry = {
    backend: opts.registryBackend ?? detectRegistryBackend(platform),
    get(key) {
      return regMap.get(normKey(key));
    },
    set(key, value) {
      regMap.set(normKey(key), value);
    },
    list(prefix = '') {
      const np = normKey(prefix);
      return [...regMap.entries()]
        .filter(([k]) => !np || k.startsWith(np))
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([key, value]) => ({ key, value }));
    },
    toLdjson() {
      return [...regMap.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([key, value]) => JSON.stringify({ key, value }))
        .join('\n') + (regMap.size ? '\n' : '');
    },
  };

  // First-class v11 SHA-512 CAS & OCI store
  const ociDir = opts.ociDir ? resolve(opts.ociDir) : null;
  const memBlobs = new Map<string, Uint8Array>();
  const tags = new Map<string, string>();

  const ociCap: HostOci = {
    add(data, tag) {
      const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : Uint8Array.from(data);
      const sha512 = sha512Hex(bytes);
      const casPath = `v11/files/${sha512.slice(0, 2)}/${sha512}`;
      if (ociDir) {
        const full = join(ociDir, casPath);
        if (!existsSync(full)) {
          mkdirSync(dirname(full), { recursive: true });
          writeFileSync(full, bytes);
        }
      } else {
        memBlobs.set(sha512, bytes);
      }
      if (tag) tags.set(tag, sha512);
      return { sha512, casPath, bytes: bytes.byteLength, ...(tag ? { tag } : {}) };
    },
    has(sha512OrTag) {
      const sha = tags.get(sha512OrTag) ?? sha512OrTag;
      if (ociDir) return existsSync(join(ociDir, `v11/files/${sha.slice(0, 2)}/${sha}`));
      return memBlobs.has(sha);
    },
    get(sha512OrTag) {
      const sha = tags.get(sha512OrTag) ?? sha512OrTag;
      const bytes = ociDir
        ? new Uint8Array(readFileSync(join(ociDir, `v11/files/${sha.slice(0, 2)}/${sha}`)))
        : memBlobs.get(sha);
      if (!bytes) throw new Error(`host.oci blob not found: ${sha512OrTag}`);
      const actual = sha512Hex(bytes);
      if (actual !== sha) throw new Error(`host.oci SHA-512 mismatch for ${sha}`);
      return bytes;
    },
    verify(sha512) {
      try {
        this.get(sha512);
        return true;
      } catch {
        return false;
      }
    },
    list() {
      const revTag = new Map<string, string>();
      for (const [t, s] of tags.entries()) revTag.set(s, t);
      if (!ociDir) {
        return [...memBlobs.entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([sha512, b]) => ({
            sha512,
            casPath: `v11/files/${sha512.slice(0, 2)}/${sha512}`,
            bytes: b.byteLength,
            ...(revTag.has(sha512) ? { tag: revTag.get(sha512) } : {}),
          }));
      }
      const filesRoot = join(ociDir, 'v11', 'files');
      if (!existsSync(filesRoot)) return [];
      const entries: HostOciEntry[] = [];
      for (const bucket of readdirSync(filesRoot).sort()) {
        const bDir = join(filesRoot, bucket);
        if (!statSync(bDir).isDirectory()) continue;
        for (const sha512 of readdirSync(bDir).sort()) {
          const full = join(bDir, sha512);
          entries.push({
            sha512,
            casPath: `v11/files/${bucket}/${sha512}`,
            bytes: statSync(full).size,
            ...(revTag.has(sha512) ? { tag: revTag.get(sha512) } : {}),
          });
        }
      }
      return entries;
    },
  };

  const modMap = new Map<string, () => unknown>();
  const modulesCap: HostModules = {
    register(name, loader) {
      modMap.set(name, loader);
    },
    load<T = unknown>(name: string): T {
      const fn = modMap.get(name);
      if (!fn) throw new Error(`host.modules: unregistered module "${name}"`);
      return fn() as T;
    },
    list() {
      return [...modMap.keys()].sort();
    },
  };

  return Object.freeze({
    origin,
    platform,
    fs: fsCap,
    registry: registryCap,
    oci: ociCap,
    modules: modulesCap,
  });
}

export function installGlobalHost(opts: CreateHostOptions = {}): StealifyHost {
  const host = createHost(opts);
  (globalThis as Record<string, unknown>).host = host;
  return host;
}
