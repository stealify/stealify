/* SPDX-License-Identifier: BSD-3-Clause */
/**
 * stealify.mts — Live StealifyLang CLI Entrypoint (Zero C++ Rebuilds!).
 *
 * Dispatched automatically by the build-once `stealify.exe` (`lib/cli/cli.cc`):
 *   1. `./stealify.mts` in CWD (if present)
 *   2. `<exeDir>/stealify.mts` next to `stealify.exe` (default global CLI)
 *
 * Edit this file directly to add/evolve commands — `stealify.exe` never needs rebuilding.
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const cmd = args[0] ?? '--help';

function printHelp(): void {
  console.log(`stealify 2.0.0 (live stealify.mts · zero-rebuild CLI)
Entrypoint: ${process.env.STEALIFY_ENTRYPOINT ?? import.meta.url}

Usage:
  stealify                              Run ./stealify.mts in CWD, else <exeDir>/stealify.mts, else REPL
  stealify --version                    Show native cli.cc binary version
  stealify eval "<js>"                  Evaluate JS natively via b8g-v8.dll / b8g-es.dll (zero node)
  stealify load <module.dll|.so>        Natively load & inspect 4-symbol b8g-stealify-abi.h module
  stealify repl                         Launch native interactive REPL
  stealify cas [dir] [--all]            Smart CAS discovery (skips empty dirs) + bucket/triplet breakdown
  stealify cas view [dir] [--out f]     Generate unified <b8g-cas-viewer> HTML5 dashboard (zero HTTP server)
  stealify triplets [dir]               List all registered Blast Triplets in index/triplet-index.json
  stealify <script.js|mts> [args...]    Execute an explicit script file`);
}

function dirHasAnyFile(dir: string, depth = 0): boolean {
  if (depth > 4 || !existsSync(dir)) return false;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (dirHasAnyFile(join(dir, e.name), depth + 1)) return true;
    } else if (e.isFile()) {
      return true;
    }
  }
  return false;
}

function discoverCasCandidates(): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (p: string | undefined) => {
    if (!p || !existsSync(p)) return;
    const abs = resolve(p);
    const key = abs.toLowerCase();
    if (seen.has(key)) return;
    try {
      if (!statSync(abs).isDirectory()) return;
    } catch {
      return;
    }
    seen.add(key);
    out.push(abs);
  };
  add(process.env.AWESOME_OS_CAS);
  for (const rel of [
    '.awesome-oci', 'awesome-os.oci', 'v11',
    '../.awesome-oci', '../awesome-os.oci',
    '../../.awesome-oci', '../../awesome-os.oci',
    '../../../.awesome-oci', '../../../awesome-os.oci',
  ]) {
    add(rel);
  }
  return out;
}

interface BucketStat { name: string; files: number; bytes: number; megabytes: number; }
interface FileStat { path: string; bytes: number; megabytes: number; }

function scanDir(root: string, relPrefix: string, top: FileStat[], depth: number): { files: number; bytes: number } {
  if (depth > 6) return { files: 0, bytes: 0 };
  let files = 0;
  let bytes = 0;
  const dir = relPrefix ? join(root, relPrefix) : root;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return { files: 0, bytes: 0 };
  }
  for (const e of entries) {
    const rel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
    if (e.isDirectory()) {
      const sub = scanDir(root, rel, top, depth + 1);
      files += sub.files;
      bytes += sub.bytes;
    } else if (e.isFile()) {
      let sz = 0;
      try { sz = statSync(join(root, rel)).size; } catch {}
      files++;
      bytes += sz;
      if (top.length < 20) {
        top.push({ path: rel, bytes: sz, megabytes: Number((sz / 1048576).toFixed(2)) });
      } else {
        let minIdx = 0;
        for (let i = 1; i < top.length; i++) if (top[i].bytes < top[minIdx].bytes) minIdx = i;
        if (sz > top[minIdx].bytes) {
          top[minIdx] = { path: rel, bytes: sz, megabytes: Number((sz / 1048576).toFixed(2)) };
        }
      }
    }
  }
  return { files, bytes };
}

function scanCasRoot(absRoot: string, skippedEmpty: string[]) {
  const hasOciLayout = existsSync(join(absRoot, 'oci-layout'));
  const hasIndexJson = existsSync(join(absRoot, 'index.json'));
  const hasTripletIndex = existsSync(join(absRoot, 'index', 'triplet-index.json'));
  const hasV11 = existsSync(join(absRoot, 'v11')) || existsSync(join(absRoot, 'files'));
  const hasBlobs = existsSync(join(absRoot, 'blobs')) || existsSync(join(absRoot, 'images'));
  const casDetected = hasOciLayout || hasIndexJson || hasTripletIndex || hasV11 || hasBlobs;

  const buckets: BucketStat[] = [];
  const topFiles: FileStat[] = [];
  let totalFiles = 0;
  let totalBytes = 0;

  for (const e of readdirSync(absRoot, { withFileTypes: true })) {
    if (e.isDirectory()) {
      const st = scanDir(absRoot, e.name, topFiles, 1);
      totalFiles += st.files;
      totalBytes += st.bytes;
      buckets.push({ name: e.name, files: st.files, bytes: st.bytes, megabytes: Number((st.bytes / 1048576).toFixed(2)) });
    } else if (e.isFile()) {
      const sz = statSync(join(absRoot, e.name)).size;
      totalFiles++;
      totalBytes += sz;
      topFiles.push({ path: e.name, bytes: sz, megabytes: Number((sz / 1048576).toFixed(2)) });
    }
  }
  buckets.sort((a, b) => b.bytes - a.bytes);
  topFiles.sort((a, b) => b.bytes - a.bytes);
  topFiles.splice(20);

  const blobSubdirs: BucketStat[] = [];
  const blobsDir = join(absRoot, 'blobs');
  if (existsSync(blobsDir)) {
    for (const e of readdirSync(blobsDir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        const st = scanDir(absRoot, `blobs/${e.name}`, [], 2);
        blobSubdirs.push({ name: e.name, files: st.files, bytes: st.bytes, megabytes: Number((st.bytes / 1048576).toFixed(2)) });
      }
    }
    blobSubdirs.sort((a, b) => b.bytes - a.bytes);
  }

  return {
    absRoot,
    origin: pathToFileURL(absRoot).href,
    casDetected,
    hasOciLayout,
    hasIndexJson,
    hasTripletIndex,
    hasV11,
    files: totalFiles,
    bytes: totalBytes,
    megabytes: Number((totalBytes / 1048576).toFixed(2)),
    buckets,
    blobSubdirs,
    topFiles,
    skippedEmpty,
  };
}

function resolveCas(dirArg?: string): { root: string; skipped: string[] } {
  if (dirArg) return { root: resolve(dirArg), skipped: [] };
  const skipped: string[] = [];
  for (const c of discoverCasCandidates()) {
    if (dirHasAnyFile(c)) return { root: c, skipped };
    skipped.push(pathToFileURL(c).href);
  }
  return { root: resolve('.'), skipped };
}

function readJsonOrNull(p: string): string {
  if (!existsSync(p)) return 'null';
  try {
    const raw = readFileSync(p, 'utf8').trim();
    return raw || 'null';
  } catch {
    return 'null';
  }
}

function writeUnifiedCasViewer(scan: ReturnType<typeof scanCasRoot>, outHtml: string): void {
  const indexJson = readJsonOrNull(join(scan.absRoot, 'index.json'));
  const tripletJson = readJsonOrNull(join(scan.absRoot, 'index', 'triplet-index.json'));
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Stealify Unified CAS &amp; Triplet Viewer</title>
<style>
  :root{--bg:#0b0f17;--card:#121926;--border:#243147;--fg:#e6edf7;--muted:#8fa3bf;--accent:#58a6ff;--ok:#3fb950;--warn:#d29922;--bad:#f85149;}
  *{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:24px}
  h1,h2{margin:0 0 12px} h1{font-size:20px;display:flex;align-items:center;flex-wrap:wrap;gap:8px} h2{font-size:15px}
  .pill{font-size:12px;padding:2px 8px;border-radius:999px;border:1px solid var(--border);color:var(--muted)}
  .pill.ok{border-color:var(--ok);color:var(--ok)} .pill.warn{border-color:var(--warn);color:var(--warn)} .pill.bad{border-color:var(--bad);color:var(--bad)}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(185px,1fr));gap:12px;margin:16px 0}
  .card{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:16px;margin-bottom:16px}
  .kpi{font-size:24px;font-weight:700;color:var(--accent)} .lbl{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.04em}
  .bar-row{display:grid;grid-template-columns:140px 1fr 150px;gap:10px;align-items:center;margin:7px 0}
  .bar-track{height:12px;background:#1b2538;border-radius:6px;overflow:hidden}
  .bar-fill{height:100%;background:linear-gradient(90deg,#388bfd,#58a6ff)}
  .bar-fill.ok{background:linear-gradient(90deg,#238636,#3fb950)} .bar-fill.warn{background:linear-gradient(90deg,#9e6a03,#d29922)}
  .tabs{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}
  .tab{background:#0d1420;color:var(--muted);border:1px solid var(--border);border-radius:8px;padding:6px 12px;cursor:pointer;font-size:13px}
  .tab.active{background:#1b2b44;color:var(--fg);border-color:var(--accent)}
  input[type=search]{width:100%;padding:9px 12px;border-radius:8px;border:1px solid var(--border);background:#0d1420;color:var(--fg);margin-bottom:12px}
  table{width:100%;border-collapse:collapse;font-size:13px} th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--border);vertical-align:top}
  th{color:var(--muted);font-weight:600} code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;color:#a5d6ff;word-break:break-all}
  .two{display:grid;grid-template-columns:1fr 1fr;gap:16px} @media(max-width:960px){.two{grid-template-columns:1fr}}
</style>
</head>
<body>
<b8g-cas-viewer></b8g-cas-viewer>
<script id="b8g-cas-data" type="application/json">${JSON.stringify(scan)}</script>
<script id="b8g-cas-index" type="application/json">${indexJson}</script>
<script id="b8g-cas-triplets" type="application/json">${tripletJson}</script>
<script type="module">
class B8gCasViewer extends HTMLElement {
  connectedCallback() {
    const d = JSON.parse(document.getElementById('b8g-cas-data').textContent);
    const idx = JSON.parse(document.getElementById('b8g-cas-index').textContent);
    const tripObj = JSON.parse(document.getElementById('b8g-cas-triplets').textContent) || {};
    const manifests = idx?.manifests ?? [];
    const triplets = Object.entries(tripObj).map(([key, v]) => ({ key, ...v }));
    const targets = ['win64', 'linux-x64', 'linux-arm64', 'macos-arm64', 'wasm32'];
    const targetCounts = Object.fromEntries(targets.map(t => [t, 0]));
    for (const t of triplets) targetCounts[t.target || 'win64'] = (targetCounts[t.target || 'win64'] || 0) + 1;

    const unified = [];
    for (const t of triplets) {
      unified.push({ kind: 'triplet', name: t.label || t.file || t.key, target: t.target || 'win64', triplet: t.triplet || '', digest: t.sha512 ? 'sha512:' + t.sha512.slice(0, 16) : (t.sha256 ? 'sha256:' + t.sha256.slice(0, 16) : ''), source: t.source || t.casPath || '', bytes: Number(t.bytes || 0) });
    }
    for (const m of manifests) {
      const ref = m.annotations?.['org.opencontainers.image.ref.name'] || m.digest?.slice(0, 24) || 'manifest';
      const volBytes = Number(m.annotations?.['app.b8g.total.bytes'] || 0);
      unified.push({ kind: 'manifest', name: ref, target: m.annotations?.['app.b8g.artifactType']?.replace('application/vnd.', '') || 'oci', triplet: '', digest: (m.digest || '').slice(0, 23), source: m.annotations?.['app.b8g.source.path'] || '', bytes: volBytes || Number(m.size || 0) });
    }
    for (const f of d.topFiles) {
      const isTrip = f.path.startsWith('blobs/triplet/');
      unified.push({ kind: isTrip ? 'triplet' : 'unindexed', name: f.path, target: f.path.split('/')[0] || 'raw', triplet: isTrip ? f.path.split('/').pop() : '', digest: f.path.startsWith('blobs/sha256/') ? 'sha256:' + f.path.split('/').pop().slice(0, 16) : (f.path.startsWith('blobs/sha512/') ? 'sha512:' + f.path.split('/').pop().slice(0, 16) : 'raw-file'), source: f.path, bytes: Number(f.bytes || 0) });
    }

    const gb = (d.megabytes / 1024).toFixed(2);
    const maxBucket = Math.max(1, ...d.buckets.map(b => b.bytes));
    const maxBlobSub = Math.max(1, ...(d.blobSubdirs || []).map(b => b.bytes));
    const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const fmtSize = b => b >= 1048576 ? (b / 1048576).toFixed(2) + ' MB' : (b / 1024).toFixed(1) + ' KB';

    const bucketHtml = d.buckets.map(b => '<div class="bar-row"><code>' + esc(b.name) + '/</code><div class="bar-track"><div class="bar-fill" style="width:' + Math.max(1, Math.round((b.bytes / maxBucket) * 100)) + '%"></div></div><div style="text-align:right">' + b.megabytes.toFixed(2) + ' MB (' + b.files + ')</div></div>').join('');
    const blobSubHtml = (d.blobSubdirs || []).map(b => '<div class="bar-row"><code>blobs/' + esc(b.name) + '/</code><div class="bar-track"><div class="bar-fill ' + (b.name === 'triplet' ? 'ok' : (b.name === 'sha256' ? 'warn' : '')) + '" style="width:' + Math.max(1, Math.round((b.bytes / maxBlobSub) * 100)) + '%"></div></div><div style="text-align:right">' + b.megabytes.toFixed(2) + ' MB (' + b.files + ')</div></div>').join('');
    const targetPills = targets.map(t => '<span class="pill ' + ((targetCounts[t] || 0) > 0 ? 'ok' : 'bad') + '">' + t + ': ' + (targetCounts[t] || 0) + '</span>').join(' ');

    this.innerHTML =
      '<h1>Stealify Unified CAS &amp; Triplet Viewer <span class="pill ' + (d.casDetected ? 'ok' : 'warn') + '">' + (d.casDetected ? 'CAS DETECTED' : 'NO CAS MARKERS') + '</span> ' +
      (d.hasOciLayout ? '<span class="pill ok">oci-layout</span> ' : '') +
      (d.hasIndexJson ? '<span class="pill ok">index.json (' + manifests.length + ')</span> ' : '') +
      (d.hasTripletIndex ? '<span class="pill ok">triplet-index (' + triplets.length + ')</span>' : '<span class="pill bad">no triplet-index</span>') + '</h1>' +
      '<div>Origin: <code>' + esc(d.origin) + '</code></div>' +
      '<div style="margin-top:8px">Target Triplet Matrix: ' + targetPills + '</div>' +
      (d.skippedEmpty.length ? '<div style="margin-top:6px;color:var(--warn)">Skipped empty CAS dirs: ' + d.skippedEmpty.map(u => '<code>' + esc(u) + '</code>').join(', ') + '</div>' : '') +
      '<div class="grid">' +
        '<div class="card"><div class="lbl">Total CAS Size</div><div class="kpi">' + gb + ' GB</div><div class="lbl">' + d.megabytes.toFixed(2) + ' MB · ' + d.files + ' files</div></div>' +
        '<div class="card"><div class="lbl">Blast Triplets</div><div class="kpi">' + triplets.length + '</div><div class="lbl">' + Object.values(targetCounts).filter(c => c > 0).length + '/' + targets.length + ' OS targets covered</div></div>' +
        '<div class="card"><div class="lbl">OCI Manifests</div><div class="kpi">' + manifests.length + '</div><div class="lbl">' + (d.hasIndexJson ? 'index.json live' : 'no index.json') + '</div></div>' +
        '<div class="card"><div class="lbl">Untripletted Top Blobs</div><div class="kpi">' + unified.filter(u => u.kind === 'unindexed').length + '</div><div class="lbl">Largest: ' + esc(d.topFiles[0]?.path ?? 'n/a') + '</div></div>' +
      '</div>' +
      '<div class="two"><div class="card"><h2>Top-Level Buckets</h2>' + bucketHtml + '</div><div class="card"><h2>Blob Addressing (Triplet vs SHA-512 vs Legacy SHA-256)</h2>' + (blobSubHtml || '<div class="lbl">No blobs/</div>') + '</div></div>' +
      '<div class="card"><h2>Unified Artifact Explorer (' + unified.length + ' items)</h2>' +
        '<div class="tabs"><button class="tab active" data-k="all">All (' + unified.length + ')</button><button class="tab" data-k="triplet">Triplets (' + unified.filter(u => u.kind === 'triplet').length + ')</button><button class="tab" data-k="manifest">OCI Manifests (' + unified.filter(u => u.kind === 'manifest').length + ')</button><button class="tab" data-k="unindexed">Missing Triplet / Raw (' + unified.filter(u => u.kind === 'unindexed').length + ')</button></div>' +
        '<input id="f-uni" type="search" placeholder="Search name, target, triplet hash, digest, or source..."/>' +
        '<table><thead><tr><th>Kind</th><th>Artifact / Source</th><th>Target</th><th>Blast Triplet</th><th>Digest</th><th style="text-align:right">Size</th></tr></thead><tbody id="tb-uni"></tbody></table></div>';

    let activeKind = 'all';
    const render = () => {
      const lq = (this.querySelector('#f-uni').value || '').toLowerCase();
      this.querySelector('#tb-uni').innerHTML = unified
        .filter(u => (activeKind === 'all' || u.kind === activeKind) && (!lq || (u.name + ' ' + u.target + ' ' + u.triplet + ' ' + u.digest + ' ' + u.source).toLowerCase().includes(lq)))
        .map(u => '<tr><td>' + (u.kind === 'triplet' ? '<span class="pill ok">triplet</span>' : (u.kind === 'manifest' ? '<span class="pill">oci</span>' : '<span class="pill bad">missing-triplet</span>')) + '</td><td><code>' + esc(u.name) + '</code>' + (u.source && u.source !== u.name ? '<div style="color:var(--muted);font-size:11px">' + esc(u.source) + '</div>' : '') + '</td><td><code>' + esc(u.target) + '</code></td><td>' + (u.triplet ? '<code>' + esc(u.triplet) + '</code>' : '<span class="pill warn">NONE</span>') + '</td><td><code>' + esc(u.digest) + '</code></td><td style="text-align:right">' + fmtSize(u.bytes) + '</td></tr>').join('');
    };
    render();
    this.querySelector('#f-uni').addEventListener('input', render);
    this.querySelectorAll('.tab').forEach(btn => btn.addEventListener('click', () => {
      this.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      activeKind = btn.dataset.k;
      render();
    }));
  }
}
customElements.define('b8g-cas-viewer', B8gCasViewer);
</script>
</body>
</html>`;
  const absOut = resolve(outHtml);
  writeFileSync(absOut, html, 'utf8');
  console.log(JSON.stringify({ viewer: pathToFileURL(absOut).href, origin: scan.origin, files: scan.files, megabytes: scan.megabytes, hasTripletIndex: scan.hasTripletIndex }));
}

if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
  printHelp();
} else if (cmd === 'cas') {
  let flagAll = false;
  let flagView = false;
  let outHtml = 'cas-viewer.html';
  let dirArg: string | undefined;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === '--all') flagAll = true;
    else if (a === 'view' || a === '--view') flagView = true;
    else if (a === '--out' && args[i + 1]) outHtml = args[++i];
    else if (a.startsWith('--out=')) outHtml = a.slice(6);
    else if (!dirArg && !a.startsWith('-')) dirArg = a;
  }
  if (flagAll) {
    console.log(JSON.stringify(discoverCasCandidates().map(c => scanCasRoot(c, []))));
  } else {
    const { root, skipped } = resolveCas(dirArg);
    const scan = scanCasRoot(root, skipped);
    if (flagView) writeUnifiedCasViewer(scan, outHtml);
    else console.log(JSON.stringify(scan));
  }
} else if (cmd === 'triplets') {
  const { root } = resolveCas(args[1]);
  const p = join(root, 'index', 'triplet-index.json');
  if (!existsSync(p)) {
    console.log(JSON.stringify({ origin: pathToFileURL(root).href, triplets: [] }));
  } else {
    console.log(readFileSync(p, 'utf8'));
  }
} else {
  printHelp();
}
