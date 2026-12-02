/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * interface/stealify-lang/lo-router.mts
 *
 * Ergonomic Multi-Protocol `lo.router.*` Surface (Hono-inspired, Zero-Node).
 * One route definition serves HTTP/1.1, HTTP/2, HTTP/3, WSS, and B8G-Pipe via
 * a protocol bitmask — eliminating upgrade/downgrade route duplication.
 *
 * Usage:
 *   node interface/stealify-lang/lo-router.mts --selftest
 */

export const PROTO = {
  HTTP1: 1 << 0,
  HTTP2: 1 << 1,
  HTTP3: 1 << 2,
  WSS:   1 << 3,
  PIPE:  1 << 4,
  HTTP:  (1 << 0) | (1 << 1) | (1 << 2),
  ALL:   0x1f,
} as const;

export interface RouteMatch<H> {
  readonly handler: H;
  readonly params: Record<string, string>;
  readonly proto: number;
  readonly isStatic: boolean;
}

interface CompiledRoute<H> {
  readonly protoMask: number;
  readonly method: string;
  readonly segments: readonly string[];
  readonly handler: H;
  readonly isStatic: boolean;
}

export interface MultiProtoRouter<H = unknown> {
  on(protoMask: number, method: string, pattern: string, handler: H, isStatic?: boolean): MultiProtoRouter<H>;
  http(method: string, pattern: string, handler: H): MultiProtoRouter<H>;
  ws(pattern: string, handler: H): MultiProtoRouter<H>;
  any(pattern: string, handler: H): MultiProtoRouter<H>;
  match(proto: number, method: string, path: string): RouteMatch<H> | null;
}

export function createRouter<H = unknown>(): MultiProtoRouter<H> {
  const routes: CompiledRoute<H>[] = [];

  const router: MultiProtoRouter<H> = {
    on(protoMask: number, method: string, pattern: string, handler: H, isStatic = false) {
      routes.push({
        protoMask,
        method: method.toUpperCase(),
        segments: pattern.split('/').filter(Boolean),
        handler,
        isStatic,
      });
      return router;
    },
    http(method: string, pattern: string, handler: H) {
      return router.on(PROTO.HTTP, method, pattern, handler, false);
    },
    ws(pattern: string, handler: H) {
      return router.on(PROTO.WSS | PROTO.HTTP2 | PROTO.HTTP3, 'GET', pattern, handler, false);
    },
    any(pattern: string, handler: H) {
      return router.on(PROTO.ALL, '*', pattern, handler, false);
    },
    match(proto: number, method: string, path: string): RouteMatch<H> | null {
      const m = method.toUpperCase();
      const parts = path.split('/').filter(Boolean);
      for (const r of routes) {
        if ((r.protoMask & proto) === 0) continue;
        if (r.method !== '*' && r.method !== m) continue;
        const params: Record<string, string> = {};
        let ok = true;
        let i = 0;
        for (; i < r.segments.length; i++) {
          const seg = r.segments[i];
          if (seg === '*') {
            params['*'] = parts.slice(i).join('/');
            return { handler: r.handler, params, proto, isStatic: r.isStatic };
          }
          if (i >= parts.length) { ok = false; break; }
          if (seg.startsWith(':')) params[seg.slice(1)] = parts[i];
          else if (seg !== parts[i]) { ok = false; break; }
        }
        if (ok && i === parts.length) {
          return { handler: r.handler, params, proto, isStatic: r.isStatic };
        }
      }
      return null;
    },
  };
  return router;
}

if (typeof process !== 'undefined' && process.argv.includes('--selftest')) {
  const r = createRouter<string>()
    .on(PROTO.HTTP, 'GET', '/static/*', 'static-cas-slab', true)
    .any('/hil/:jobId/stream', 'hil-live-stream');

  const m1 = r.match(PROTO.HTTP2, 'GET', '/static/omarchy.wasm');
  const m2 = r.match(PROTO.WSS, 'GET', '/hil/job-99/stream');
  const m3 = r.match(PROTO.PIPE, 'POST', '/hil/job-99/stream');
  const m4 = r.match(PROTO.WSS, 'GET', '/static/omarchy.wasm');

  if (!m1?.isStatic || m2?.params.jobId !== 'job-99' || m3?.handler !== 'hil-live-stream' || m4 !== null) {
    throw new Error('lo-router selftest failed');
  }
  console.log('[lo-router] PASS: multi-protocol (HTTP1/2/3 + WSS + B8G-Pipe) single-route dispatch verified!');
}
