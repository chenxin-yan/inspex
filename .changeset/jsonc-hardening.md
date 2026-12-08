---
"inspex": patch
---

Harden JSONC parsing: reject leading/doubled commas (`{,}`, `[,]`, `[1,,]`), support arbitrary-length numeric literals, bound scanner nesting depth to avoid stack overflow, and speed up comment stripping.
