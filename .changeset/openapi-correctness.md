---
"inspex": patch
---

Fix OpenAPI schema and operation typing edge cases: guard non-finite numbers (`Infinity`/`NaN`), preserve outer array brackets for inlined array `$ref`s and tuple `const`s, handle boolean `false` schemas (`never`), avoid double-applying `allOf`/`anyOf` on 3.1 type arrays, continue `allOf` discriminator scanning after non-discriminated `$ref`s, deduplicate path-item parameters, omit dead `$schema_*` aliases for broken reference cycles, bound exponential sub-schema `$ref` inlining, and sharpen diagnostic pointers and wording. A schema that extends a discriminated base and declares the discriminator property itself keeps that one property instead of getting a second, conflicting one.
