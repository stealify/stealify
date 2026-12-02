/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * interface/stealify-lang/host-runtime.mts
 *
 * Unified V8 / `lo` Runtime Selector for AwesomeOs:
 *   - Inside `lo` / `sectium-es`: routes directly through `host-lo.mts`
 *     (`0` Node.js, `0` `child_process`, in-RAM `b8g-lo-abi.h` modules).
 *   - During Node.js bootstrap: falls back transparently to `host-node.mts`.
 */
export * as loHost from './host-lo.mts';
export { isLoRuntime, loadB8gLoModule } from './host-lo.mts';

export function activeRuntimeKind(): 'lo-v8' | 'node-bootstrap' {
  const g = globalThis as unknown as { lo?: { core?: unknown } };
  return g.lo && g.lo.core ? 'lo-v8' : 'node-bootstrap';
}
