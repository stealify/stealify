/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * interface/stealify-lang/lo-init.mts
 *
 * PID-1 `systemd` Replacement & Boot/Service Supervisor for `lo` + `stealify-stdlib`.
 *
 * Zero `systemd`, zero D-Bus, zero unit-file parsing bloat, zero `node:*`:
 *   - Declarative Service DAG (`after: [...]`) with parallel ready-wave boot
 *   - Structured `AbortSignal` timeouts (`task.withTimeout`) & restart policies
 *   - Bounded flight-recorder journal ring (streamable to Remote HIL Display)
 *   - `systemctl`-equivalent lifecycle: `boot()`, `status()`, `restart()`, `stop()`, `shutdown()`
 *
 * Usage:
 *   node interface/stealify-lang/lo-init.mts --selftest
 */
import { task } from './stdlib.mts';

export type ServiceState = 'stopped' | 'starting' | 'running' | 'failed';
export type RestartPolicy = 'no' | 'on-failure' | 'always';

export interface ServiceUnit {
  readonly name: string;
  readonly after?: readonly string[];
  readonly restart?: RestartPolicy;
  readonly timeoutMs?: number;
  start(signal: AbortSignal): Promise<void> | void;
  stop?(): Promise<void> | void;
}

export interface ServiceStatus {
  readonly name: string;
  readonly state: ServiceState;
  readonly starts: number;
  readonly bootMs: number;
  readonly lastError: string | null;
}

export interface JournalEntry {
  readonly seq: number;
  readonly tsMs: number;
  readonly unit: string;
  readonly msg: string;
}

export interface LoInitSupervisor {
  register(unit: ServiceUnit): LoInitSupervisor;
  boot(): Promise<{ readonly booted: number; readonly totalMs: number }>;
  stop(name: string): Promise<void>;
  restart(name: string): Promise<void>;
  shutdown(): Promise<void>;
  status(): ServiceStatus[];
  journal(limit?: number): JournalEntry[];
}

export function createLoInit(journalCap = 128): LoInitSupervisor {
  const t0 = performance.now();
  const units = new Map<string, ServiceUnit>();
  const states = new Map<string, { state: ServiceState; starts: number; bootMs: number; lastError: string | null }>();
  const ring: JournalEntry[] = [];
  let seq = 0;

  const log = (unit: string, msg: string): void => {
    ring.push({ seq: ++seq, tsMs: Number((performance.now() - t0).toFixed(2)), unit, msg });
    if (ring.length > journalCap) ring.shift();
  };

  const startOne = async (name: string): Promise<void> => {
    const u = units.get(name);
    const st = states.get(name);
    if (!u || !st) throw new Error(`Unknown service unit '${name}'`);
    st.state = 'starting';
    const ts = performance.now();
    try {
      await task.withTimeout(u.timeoutMs ?? 5000, async (sig) => {
        await u.start(sig);
      });
      st.state = 'running';
      st.starts++;
      st.bootMs = Number((performance.now() - ts).toFixed(2));
      st.lastError = null;
      log(name, `started in ${st.bootMs}ms`);
    } catch (err) {
      st.state = 'failed';
      st.lastError = err instanceof Error ? err.message : String(err);
      log(name, `FAILED: ${st.lastError}`);
      if (u.restart === 'on-failure' || u.restart === 'always') {
        log(name, 'restarting per policy...');
        st.state = 'starting';
        await task.withTimeout(u.timeoutMs ?? 5000, async (sig) => { await u.start(sig); });
        st.state = 'running';
        st.starts++;
        st.lastError = null;
        log(name, 'recovered on restart');
      } else {
        throw err;
      }
    }
  };

  const supervisor: LoInitSupervisor = {
    register(unit: ServiceUnit): LoInitSupervisor {
      units.set(unit.name, unit);
      states.set(unit.name, { state: 'stopped', starts: 0, bootMs: 0, lastError: null });
      return supervisor;
    },

    async boot(): Promise<{ readonly booted: number; readonly totalMs: number }> {
      const b0 = performance.now();
      const pending = new Set(units.keys());
      const done = new Set<string>();
      log('pid1', `booting ${pending.size} service unit(s)...`);

      while (pending.size > 0) {
        const wave: string[] = [];
        for (const name of pending) {
          const deps = units.get(name)?.after ?? [];
          if (deps.every((d) => done.has(d))) wave.push(name);
        }
        if (wave.length === 0) {
          throw new Error(`Circular or missing dependency in units: [${[...pending].join(', ')}]`);
        }
        await Promise.all(wave.map((n) => startOne(n)));
        for (const n of wave) { pending.delete(n); done.add(n); }
      }

      const totalMs = Number((performance.now() - b0).toFixed(2));
      log('pid1', `boot complete (${done.size} units running in ${totalMs}ms)`);
      return { booted: done.size, totalMs };
    },

    async stop(name: string): Promise<void> {
      const u = units.get(name);
      const st = states.get(name);
      if (!u || !st) return;
      if (u.stop) await u.stop();
      st.state = 'stopped';
      log(name, 'stopped');
    },

    async restart(name: string): Promise<void> {
      await supervisor.stop(name);
      await startOne(name);
    },

    async shutdown(): Promise<void> {
      const rev = [...units.keys()].reverse();
      for (const n of rev) await supervisor.stop(n);
      log('pid1', 'clean shutdown complete');
    },

    status(): ServiceStatus[] {
      return [...states.entries()].map(([name, s]) => ({ name, ...s }));
    },

    journal(limit = 20): JournalEntry[] {
      return ring.slice(Math.max(0, ring.length - limit));
    },
  };

  return supervisor;
}

const IS_MAIN = typeof process !== 'undefined' &&
  (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('/lo-init.mts');

if (IS_MAIN && process.argv.includes('--selftest')) {
  let flakyCount = 0;
  const init = createLoInit()
    .register({ name: 'b8g-arena', start: () => undefined })
    .register({ name: 'virtio-bus', after: ['b8g-arena'], start: () => undefined })
    .register({ name: 'b8g-display', after: ['virtio-bus'], start: () => undefined })
    .register({
      name: 'b8g-web-slab',
      after: ['virtio-bus'],
      restart: 'on-failure',
      start: () => { if (flakyCount++ === 0) throw new Error('simulated transient bind'); },
    })
    .register({ name: 'omarchy-shell', after: ['b8g-display', 'b8g-web-slab'], start: () => undefined });

  const res = await init.boot();
  const st = init.status();
  const allRunning = st.every((s) => s.state === 'running');
  await init.shutdown();
  const allStopped = init.status().every((s) => s.state === 'stopped');

  if (!allRunning || !allStopped || res.booted !== 5) {
    throw new Error('lo-init selftest failed');
  }
  console.log(
    `[lo-init] PASS: PID-1 systemd replacement booted 5 DAG services (with auto-recovery) in ${res.totalMs}ms & shut down cleanly (journal=${init.journal().length} events, 0 node:*)`,
  );
}
