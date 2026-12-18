---
"inspex": minor
---

Use stable TypeScript 7.1 or later. The mapper now registers `.openapi.jsonc` by default, so `"contentMappers": [{ "package": "inspex" }]` is enough. Existing explicit extension lists still work.

**Breaking:** inspex now uses TypeScript's native parse diagnostics for unreadable documents. Fix those errors before `tsc` reports type errors. Recoverable problems such as unresolved references and duplicate operation IDs no longer fail `tsc` by themselves. Run an OpenAPI validator separately if CI depends on those checks. TypeScript now checks conflicting `register` declarations instead of inspex rejecting every duplicate name. Editors show the conflicting name at the start of the spec.
