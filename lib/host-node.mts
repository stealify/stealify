/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * interface/stealify-lang/host-node.mts
 *
 * Single centralized Node.js host adapter for `interface/stealify-lang/`.
 *
 * ALL `node:*` built-in imports inside `interface/stealify-lang/` live exclusively
 * here so swapping the underlying host runtime (Node.js fork, `b8g-boot`, WASI,
 * or browser shim) requires editing only this single module.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { constants as zlibConstants, createZstdDecompress, gunzipSync, gzipSync } from 'node:zlib';

export {
  assert,
  createHash,
  createReadStream,
  createRequire,
  createWriteStream,
  createZstdDecompress,
  dirname,
  execFileSync,
  existsSync,
  fileURLToPath,
  gunzipSync,
  gzipSync,
  join,
  mkdirSync,
  pipeline,
  Readable,
  readdirSync,
  readFileSync,
  registerHooks,
  renameSync,
  resolve,
  spawn,
  statSync,
  writeFileSync,
  zlibConstants,
};

export function dirOf(importMetaUrl: string): string {
  return dirname(fileURLToPath(importMetaUrl));
}

export function sha512Hex(data: string | Uint8Array): string {
  return createHash('sha512').update(data).digest('hex');
}

/**
 * Resolve canonical OCI CAS root:
 *   1. $AWESOME_OS_OCI env override
 *   2. Shared machine-wide `E:\awesome-os.oci` (mirrors awesome-os/awesome-oci 1:1 across all worktrees)
 *   3. Repo-local `<repoRoot>/.awesome-oci` fallback (CI / fresh clones)
 */
export function resolveOciRoot(repoRoot: string): string {
  const envRoot = typeof process !== 'undefined' ? process.env.AWESOME_OS_OCI : '';
  if (envRoot && envRoot.trim().length > 0) return resolve(envRoot.trim());
  if (process.platform === 'win32' && existsSync('E:\\awesome-os.oci')) return 'E:\\awesome-os.oci';
  return join(repoRoot, '.awesome-oci');
}
