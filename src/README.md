# Stealify Core Language & Runtime Contract (`stealify/lib/core`)

## 1. Entrypoint Priority (Per-Folder Link Boundary)

Every independent folder encapsulates its own code up to the `b8g-abi` boundary and resolves strictly in this order:

1. **`stealify.json`** — Declarative truth (deterministic, zero dynamic bootstrap cost, CAS-addressable).
2. **`stealify.ts`** — 100% script (`runMain` as-is, like classic `server.js`). Overrides `.mts` and may bootstrap/emit `stealify.json`.
3. **`stealify.mts`** — Reusable ES module (`import`/`export`), resolved via `StealifyLoaderHooks`.

## 2. Pure Class Hierarchy (Encapsulation + Nominal Types)

- **`TreeStream<T> extends ReadableStream`** / **`AstStream extends ReadableStream<AstNode>`** / **`AstTransform extends TransformStream`**: all trees and ASTs stream flat and linear for compute.
- **`CompileUnit`** (returned by `cc\`...\``): encapsulates source, content digest, CAS path, and `.link(...units)` up to `b8g-abi`.
- **`FfiHandle extends CompileUnit`**: opens and invokes native symbols strictly through `globalThis.ffi` (`open`, `sym`, `call`, `close`).
- **`B8gModule extends FfiHandle`**: wraps the 4-symbol `b8g-stealify-abi.h` contract (`info`, `init`, `step`, `close`).

## 3. Zero Legacy Abstractions
- Zero `node:*` imports inside Stealify modules.
- Zero `b8g-cc` CLI abstractions — native compilation is expressed via `cc\`...\`` and linked strictly at folder / `b8g-abi` boundaries.
