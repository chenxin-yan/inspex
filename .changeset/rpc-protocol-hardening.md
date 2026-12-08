---
"inspex": patch
---

Harden JSON-RPC 2.0 protocol handling: forward non-object `openProject.options` so `inspex9` diagnostics surface in `tsconfig.json`, handle JSON-RPC 2.0 notifications without replying, bound `Content-Length` and header buffer sizes, avoid retaining oversized buffer slabs, validate `initialize.protocolVersion`, and handle `stdout` `EPIPE`/write errors cleanly.
