/* SPDX-License-Identifier: BSD-3-Clause */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { installGlobalHost } from './host.mts';

describe('stealify/stealify — globalThis.host (origin, fs, registry, oci, modules)', () => {
  it('exposes OCap host.fs, cross-OS host.registry, v11 SHA-512 host.oci, and host.modules on globalThis.host', () => {
    const root = mkdtempSync(join(tmpdir(), 'stealify-host-'));
    try {
      const srcDir = join(root, 'src');
      const etcDir = join(root, 'etc');
      const ociDir = join(root, 'oci');
      mkdirSync(srcDir, { recursive: true });
      mkdirSync(etcDir, { recursive: true });
      writeFileSync(join(etcDir, 'domain.ldjson'), '{"kind":"dns"}\n', 'utf8');

      const host = installGlobalHost({
        origin: 'https://awesome-os.test',
        mounts: [
          { prefix: '/src', realDir: srcDir, mode: 'rw' },
          { prefix: '/etc', realDir: etcDir, mode: 'ro' },
        ],
        ociDir,
      });

      assert.equal((globalThis as Record<string, unknown>).host, host);
      assert.equal(host.origin, 'https://awesome-os.test');

      // 1. OCap host.fs
      host.fs.write('/src/hello.cpp', 'int main() { return 0; }');
      assert.equal(host.fs.readText('/src/hello.cpp'), 'int main() { return 0; }');
      assert.equal(host.fs.exists('/etc/domain.ldjson'), true);
      assert.throws(() => host.fs.write('/etc/domain.ldjson', 'nope'), /EACCES/);
      assert.throws(() => host.fs.read('/secret/key'), /ENOENT/);
      assert.throws(() => host.fs.read('/src/../etc/domain.ldjson'), /traversal/);

      // 2. Unified cross-OS host.registry
      host.registry.set('HKCU\\Software\\AwesomeOs\\Theme', 'lumi-dark');
      host.registry.set('/etc/awesome-os/channel', 'rolling');
      assert.equal(host.registry.get('hkcu/software/awesomeos/theme'), 'lumi-dark');
      assert.equal(host.registry.list('etc/awesome-os').length, 1);

      // 3. First-class v11 SHA-512 host.oci
      const added = host.oci.add('hello-cas-blob', 'b8g:demo');
      assert.equal(host.oci.has('b8g:demo'), true);
      assert.equal(host.oci.verify(added.sha512), true);
      assert.equal(new TextDecoder().decode(host.oci.get('b8g:demo')), 'hello-cas-blob');
      assert.equal(host.oci.list().length, 1);

      // 4. host.modules
      host.modules.register('b8g:domain-stack', () => ({ ready: true }));
      assert.deepEqual(host.modules.load('b8g:domain-stack'), { ready: true });
      assert.deepEqual(host.modules.list(), ['b8g:domain-stack']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
