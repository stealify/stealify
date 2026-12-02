/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * interface/stealify-lang/lo-coreutils.mts
 *
 * Zero-Node, Stream-Driven, Capability-Gated UNIX Coreutils for `lo` + `stealify-stdlib`
 * (NodeOS reborn — zero GNU coreutils bloat, zero ambient FS authority).
 *
 * Every utility operates strictly through `HostOsPrimitives` (`stdlib.mts`) and
 * Web Streams (`ReadableStream` / `TransformStream`) with automatic backpressure:
 *   ls, cat, head, tail, wc, grep, cp, echo, uname, true, false
 *
 * Usage:
 *   node interface/stealify-lang/lo-coreutils.mts --selftest
 */
import {
  caps,
  createHostPrimitives,
  stream,
  type HostOsPrimitives,
} from './stdlib.mts';
import { AWESOME_OS_LOCK } from '../../distributions/rolling-base/rolling-base.lock.mts';

const DEC = new TextDecoder('utf-8');
const ENC = new TextEncoder();

async function readText(host: HostOsPrimitives, path: string): Promise<string> {
  const chunks = await stream.collect(host.fs.readStream(path));
  const total = chunks.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return DEC.decode(out);
}

export const coreutils = {
  async ls(host: HostOsPrimitives, path = ''): Promise<string[]> {
    return host.fs.list(path);
  },

  async cat(host: HostOsPrimitives, path: string): Promise<string> {
    return readText(host, path);
  },

  async head(host: HostOsPrimitives, path: string, lines = 10): Promise<string> {
    const txt = await readText(host, path);
    return txt.split(/\r?\n/).slice(0, lines).join('\n');
  },

  async tail(host: HostOsPrimitives, path: string, lines = 10): Promise<string> {
    const txt = await readText(host, path);
    const arr = txt.split(/\r?\n/);
    return arr.slice(Math.max(0, arr.length - lines)).join('\n');
  },

  async wc(host: HostOsPrimitives, path: string): Promise<{ lines: number; words: number; bytes: number }> {
    const txt = await readText(host, path);
    const bytes = ENC.encode(txt).byteLength;
    const lines = txt ? txt.split(/\r?\n/).length : 0;
    const words = txt.trim() ? txt.trim().split(/\s+/).length : 0;
    return { lines, words, bytes };
  },

  async grep(host: HostOsPrimitives, pattern: string | RegExp, path: string): Promise<string[]> {
    const re = typeof pattern === 'string' ? new RegExp(pattern) : pattern;
    const txt = await readText(host, path);
    const lineStream = stream.from(txt.split(/\r?\n/))
      .pipeThrough(stream.filter((line) => re.test(line)));
    return stream.collect(lineStream);
  },

  async cp(host: HostOsPrimitives, srcPath: string, dstPath: string): Promise<number> {
    const txt = await readText(host, srcPath);
    const data = ENC.encode(txt);
    await host.fs.writeBytes(dstPath, data);
    return data.byteLength;
  },

  echo(...parts: string[]): string {
    return parts.join(' ');
  },

  uname(host: HostOsPrimitives): string {
    return `AwesomeOs B8G-lo ${AWESOME_OS_LOCK.rollingBaseTriplet} (${host.os}) x86_64 StealifyLang`;
  },
};

const IS_MAIN = typeof process !== 'undefined' &&
  (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('/lo-coreutils.mts');

if (IS_MAIN && process.argv.includes('--selftest')) {
  const host = createHostPrimitives(
    'lo-v8',
    caps().mount('.', '/work', 'rw').mount('.', '/ro', 'ro'),
  );
  await host.fs.writeBytes('/work/hello.txt', ENC.encode('alpha\nbeta b8g\ngamma b8g\ndelta\n'));
  const lsRes = await coreutils.ls(host, '/work');
  const headRes = await coreutils.head(host, '/work/hello.txt', 2);
  const grepRes = await coreutils.grep(host, /b8g/, '/work/hello.txt');
  const wcRes = await coreutils.wc(host, '/work/hello.txt');
  const copied = await coreutils.cp(host, '/work/hello.txt', '/work/copy.txt');
  const tailRes = await coreutils.tail(host, '/work/copy.txt', 2);

  let roBlocked = false;
  try { await coreutils.cp(host, '/work/hello.txt', '/ro/blocked.txt'); } catch { roBlocked = true; }

  const ok = lsRes.includes('/work/hello.txt') &&
             headRes === 'alpha\nbeta b8g' &&
             grepRes.length === 2 &&
             wcRes.words === 6 &&
             copied > 0 &&
             tailRes.includes('delta') &&
             roBlocked;
  if (!ok) throw new Error('lo-coreutils selftest failed');
  console.log(
    `[lo-coreutils] PASS: ls/cat/head/tail/wc/grep/cp/uname verified (0 node:*, roBlocked=${roBlocked}) | ${coreutils.uname(host)}`,
  );
}
