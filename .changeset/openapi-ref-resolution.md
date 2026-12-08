---
"inspex": patch
---

Fix OpenAPI `$ref` pointer resolution for RFC 6901 array indices (no longer resolving array properties like `"length"`), empty pointer segments (`""`), and schema names containing `%` in discriminator analysis.
