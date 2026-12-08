---
"inspex": patch
---

Harden disk caching and module registration: refuse symlinks on cache ancestor directories (`node_modules`, `.cache`, `inspex`) before creating directories, open cache reads with `O_NOFOLLOW`, validate cached `ProblemCode` values and offsets, prune bounded cache size/count, skip caching unparseable specs, reject empty `.openapi.jsonc` spec names, alias `register` imports so `register.interface: "paths"` does not shadow types, and release registrations when a registered file fails to parse.
