# inspex

## 0.2.0

### Minor Changes

- [#14](https://github.com/chenxin-yan/inspex/pull/14) [`f8c8a1f`](https://github.com/chenxin-yan/inspex/commit/f8c8a1f07c4fc54c77d5c2c0523930e34f28e18b) Thanks [@chenxin-yan](https://github.com/chenxin-yan)! - Use stable TypeScript 7.1 or later. The mapper now registers `.openapi.jsonc` by default, so `"contentMappers": [{ "package": "inspex" }]` is enough. Existing explicit extension lists still work.
  
  **Breaking:** inspex now uses TypeScript's native parse diagnostics for unreadable documents. Fix those errors before `tsc` reports type errors. Recoverable problems such as unresolved references and duplicate operation IDs no longer fail `tsc` by themselves. Run an OpenAPI validator separately if CI depends on those checks. TypeScript now checks conflicting `register` declarations instead of inspex rejecting every duplicate name. Editors show the conflicting name at the start of the spec.

## 0.1.1

### Patch Changes

- [#4](https://github.com/chenxin-yan/inspex/pull/4) [`c3f5a81`](https://github.com/chenxin-yan/inspex/commit/c3f5a81b9974ed96a9a5643b1fef882245a0dc47) Thanks [@chenxin-yan](https://github.com/chenxin-yan)! - Harden JSONC parsing: reject leading/doubled commas (`{,}`, `[,]`, `[1,,]`), support arbitrary-length numeric literals, bound scanner nesting depth to avoid stack overflow, and speed up comment stripping.

- [#7](https://github.com/chenxin-yan/inspex/pull/7) [`4469d0d`](https://github.com/chenxin-yan/inspex/commit/4469d0d2afa98d8d63cc8b3b373cab4f7c4c48e7) Thanks [@chenxin-yan](https://github.com/chenxin-yan)! - Harden disk caching and module registration: refuse symlinks on cache ancestor directories (`node_modules`, `.cache`, `inspex`) before creating directories, open cache reads with `O_NOFOLLOW`, validate cached `ProblemCode` values and offsets, prune bounded cache size/count, skip caching unparseable specs, reject empty `.openapi.jsonc` spec names, refer to a registered spec's types by import type so neither `register.interface: "paths"` nor an export of the augmented module shadows them, tell files whose names differ only in case apart by the file system rather than the platform, and release registrations when a registered file fails to parse.

- [#6](https://github.com/chenxin-yan/inspex/pull/6) [`7f5112a`](https://github.com/chenxin-yan/inspex/commit/7f5112a03854fef67cee66fe6ad3636378855407) Thanks [@chenxin-yan](https://github.com/chenxin-yan)! - Fix OpenAPI schema and operation typing edge cases: guard non-finite numbers (`Infinity`/`NaN`), preserve outer array brackets for inlined array `$ref`s and tuple `const`s, handle boolean `false` schemas (`never`), avoid double-applying `allOf`/`anyOf` on 3.1 type arrays, continue `allOf` discriminator scanning after non-discriminated `$ref`s, deduplicate path-item parameters, omit dead `$schema_*` aliases for broken reference cycles, bound exponential sub-schema `$ref` inlining, and sharpen diagnostic pointers and wording. A schema that extends a discriminated base and declares the discriminator property itself keeps that one property instead of getting a second, conflicting one.

- [#5](https://github.com/chenxin-yan/inspex/pull/5) [`bacd41c`](https://github.com/chenxin-yan/inspex/commit/bacd41c2a9ca7c8d2b64f7e938d36453dbd15904) Thanks [@chenxin-yan](https://github.com/chenxin-yan)! - Fix OpenAPI `$ref` pointer resolution for RFC 6901 array indices (no longer resolving array properties like `"length"`), empty pointer segments (`""`), and schema names containing `%` in discriminator analysis.

- [#8](https://github.com/chenxin-yan/inspex/pull/8) [`0cf0b84`](https://github.com/chenxin-yan/inspex/commit/0cf0b843df9645a6afe1b54f3b462218c8f3faa8) Thanks [@chenxin-yan](https://github.com/chenxin-yan)! - Harden JSON-RPC 2.0 protocol handling: forward non-object `openProject.options` so `inspex9` diagnostics surface in `tsconfig.json`, handle JSON-RPC 2.0 notifications without replying, bound `Content-Length` and header buffer sizes, avoid retaining oversized buffer slabs, validate `initialize.protocolVersion`, and handle `stdout` `EPIPE`/write errors cleanly.

## 0.1.0

### Minor Changes

- [#2](https://github.com/chenxin-yan/inspex/pull/2) [`c6eddcc`](https://github.com/chenxin-yan/inspex/commit/c6eddccaa5de0952f09a1cfee8d8b3b27bfdfd8c) Thanks [@chenxin-yan](https://github.com/chenxin-yan)! - First usable version: a TypeScript 7.1 content mapper for OpenAPI 3.0 and 3.1. Import `paths`, `components` and `operations` from a `<name>.openapi.jsonc` file, in the shapes openapi-typescript emits, with no generation step. Options: `register` (add each spec to another package's interface) and `readWriteMarkers`. Requires Node.js 26 or later and TypeScript 7.1.
