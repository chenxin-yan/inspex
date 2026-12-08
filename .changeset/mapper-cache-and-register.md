---
"inspex": patch
---

Harden disk caching and module registration: refuse symlinks on cache ancestor directories (`node_modules`, `.cache`, `inspex`) before creating directories, open cache reads with `O_NOFOLLOW`, validate cached `ProblemCode` values and offsets, prune bounded cache size/count, skip caching unparseable specs, reject empty `.openapi.jsonc` spec names, refer to a registered spec's types by import type so neither `register.interface: "paths"` nor an export of the augmented module shadows them, tell files whose names differ only in case apart by the file system rather than the platform, and release registrations when a registered file fails to parse.
