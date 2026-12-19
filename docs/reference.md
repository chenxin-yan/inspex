# inspex reference

What inspex reports, where it differs from openapi-typescript, what each keyword becomes, and what it costs. The [README](https://github.com/chenxin-yan/inspex#readme) covers installing and using it.

## Diagnostics

inspex maps types, not OpenAPI validity. [TypeScript treats mapper diagnostics as parse errors](https://www.typescriptlang.org/docs/handbook/content-mappers/implementation.html#diagnostics). If a document cannot be mapped, `tsc` reports the error at its source and skips semantic checking across the program until the error is fixed.

| code      | problem                                                                                              |
| --------- | ---------------------------------------------------------------------------------------------------- |
| `inspex1` | Invalid JSONC.                                                                                       |
| `inspex2` | Unsupported document, version or file name. Use OpenAPI 3.0 or 3.1 in a `<name>.openapi.jsonc` file. |
| `inspex8` | inspex failed while typing the spec. Please report this bug with the spec.                           |
| `inspex9` | Invalid mapper option, reported separately at its location in `tsconfig.json`.                       |

When inspex can still generate types, it does not report a parse error. For example, an unresolved schema `$ref` becomes `unknown` and an unresolved parameter is omitted. For a duplicate `operationId`, the first operation keeps the ID and later ones remain inline in `paths`. Use a separate OpenAPI validator if these problems should fail CI.

With `register`, each spec augments the target interface. TypeScript checks the merged declarations and reports `TS2717` for incompatible properties with the same name. Identical types can merge without an error.

## Cache

Generated declarations are cached in `node_modules/.cache/inspex` next to `tsconfig.json`, keyed by a SHA-256 of the file's content, format, the mapper's own code and `readWriteMarkers` (`register` is applied separately and does not invalidate the cache). Content, not size and modification time: the editor sends unsaved content, and a same-size edit within the file system's time resolution would otherwise be served stale. Unparseable files (`inspex1` / `inspex2`) are not written to the cache, and the directory is pruned by oldest modification time to stay bounded (up to 200 entries and 128 MB; a temporary file left behind by a writer that died is removed after an hour). An entry is used only if it parses, carries its own key, validates its problem codes/offsets and matches its checksum, so a stale, foreign or damaged entry is regenerated. The cache protects against stale and damaged entries, not against someone who can write to it: they can rewrite the checksum too. Symbolic links are not followed: if `node_modules`, `.cache`, the cache directory or an entry is a link (or an entry is anything but a regular file) when the cache looks, the cache is not used and the entry is left as it is, and POSIX reads open with `O_NOFOLLOW`. The look and the read or write after it are separate calls, so this covers a link left in place, not one swapped in between them. The cache can never fail or change a transform: an entry that cannot be read, checked or parsed is regenerated, and a write that fails is ignored. The directory is safe to delete; `node_modules` is usually git-ignored already.

## Where the mapper does not run

Without the mapper, the spec provides no types. The diagnostic depends on the host:

- TypeScript 7.1 without `--runExternalCode`:
  ```
  tsconfig.json(4,2): error TS18068: Content mappers require the '--runExternalCode' command line flag to be enabled.
  ```
- TypeScript 7.0 ignores `contentMappers`:
  ```
  src/app.ts(1,52): error TS2307: Cannot find module './acme.openapi.jsonc' or its corresponding type declarations.
  ```
  and refuses the flag: `error TS5023: Unknown compiler option '--runExternalCode'.`
- TypeScript's language server (`tsc --lsp --stdio`, 7.1.2) shows the spec's types on hover and reports type errors when the client passes `runExternalCode: true` in its initialization options. Without permission it reports `TS18068` in the config and `TS2306` ("is not a module") at the import. If the mapper package is outside the open workspace, it reports `TS18124` even with permission. [VS Code requires workspace trust and mapper permission](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1/#content-mappers) (not tested here).
- Other type-aware tools (type-aware linters such as oxlint's tsgolint, older TypeScript) see the import as unresolved until they run content mappers.

## Differences from openapi-typescript

The types equal openapi-typescript 7's default output, except where that output is wrong or does not compile. There inspex emits the correct type, or `unknown`. Each difference has a fixture in `tests/fixtures/openapi/differential` and is checked against openapi-typescript 7.13 in `tests/differential.test.ts`:

- `{ "type": "object" }` without properties is `Record<string, unknown>`; openapi-typescript's `Record<string, never>` makes every read `never` (it offers this as `emptyObjectsUnknown`).
- A spec without operationIds has an empty `operations` interface; openapi-typescript's `Record<string, never>` makes `operations["anything"]` compile as `never`.
- A component that is only a `$ref` to another component (`"Alias": { "$ref": "#/components/parameters/P" }`) has its target's type; openapi-typescript types the alias object itself (a parameter becomes `string`, a response loses its content).
- A `$ref` into a schema (`#/components/schemas/A/properties/nested/properties/id`) is the schema it reaches; openapi-typescript indexes along the pointer, which does not compile through an optional property or `items`.
- A schema that refers to itself through an array (a JSON value type) is a type alias named `$schema_<Name>`, which shows in hovers and errors; openapi-typescript's output is circular (`TS2502`) and silently `any` when not checked.
- A `$ref` cycle with no object or array in between is `unknown`; openapi-typescript rejects the document.
- operationIds are kept as they are; openapi-typescript replaces `#` with `/`, so `a#b` and `a/b` become one key declared twice.
- A `$ref` percent-encoded in the URI fragment (`#/components/schemas/A%7E1B` for `A/B`) is decoded before `~1` and `~0` (RFC 6901); openapi-typescript cannot resolve it.
- `required` beside an `allOf` `$ref` makes a property required only when the type emitted for the target has it; openapi-typescript also does so when that type is nullable, a union without the property or a literal, and emits `WithRequired<T, "x">` that does not compile.
- A schema with its own shape beside an `allOf` (or `anyOf`, `oneOf`) `$ref` back to itself is typed by that shape (`A = { x } & A` is `{ x }`); openapi-typescript's self-intersection does not compile.
- Schemas that include each other through `allOf`, `anyOf` or `oneOf` (`A = { x } & B`, `B = { y } & A`) are `unknown`; openapi-typescript's output for them is circular (`TS2502`).
- Names that are also `Object.prototype` members (`__proto__`, `constructor`) are ordinary names: a discriminator named `__proto__` is kept, and `required: ["constructor"]` does not invent a property.
- A schema that extends a discriminated base and declares the discriminator property itself keeps that property, required; openapi-typescript adds the inferred tag beside it, two members of one name, which does not compile.
- A discriminated base that is not the first `allOf` `$ref` still tags the schema; openapi-typescript stops at the first `$ref`, so the base's property is omitted and nothing replaces it.
- `"items": false` is `never[]`, and `items` that is a tuple constant is an array of that tuple; openapi-typescript emits `unknown[]` and the tuple itself.
- `"schema": false` on a parameter, a header or a media type is `never`; openapi-typescript reads it as no schema (`string`, `unknown`).
- Of two parameters with one name and location in one list, the last is kept; openapi-typescript emits both, two members of one name, which does not compile.
- A broken part of a spec (a `$ref` that does not resolve, a duplicate operationId) is `unknown` or left out; openapi-typescript rejects the whole document.

## What each keyword becomes

What the generator types, and how:

| keyword or case                                                                                                                 | type                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type` (also the 3.1 array form), `enum`, `const`, 3.0 `nullable`                                                               | as openapi-typescript; `{ "const": null }` is `unknown`, as openapi-typescript                                                                                          |
| boolean schemas (`true` / `false`)                                                                                              | `true` is `unknown`; `false` is `never`                                                                                                                                 |
| `properties`, `required`, `additionalProperties`, `patternProperties`, `$defs`                                                  | as openapi-typescript (named properties and no `additionalProperties`: a closed object; a schema's own `$defs` is emitted and resolvable via `$ref`)                    |
| `items`, `prefixItems` (and 3.0 array `items`)                                                                                  | arrays and tuples, as openapi-typescript but for `items: false` and a tuple constant (above)                                                                            |
| `allOf`, `oneOf`, `anyOf`, `discriminator` (with and without `mapping`)                                                         | as openapi-typescript but for the two discriminator differences above                                                                                                   |
| `not`, `if`/`then`/`else`, `dependentSchemas`, `unevaluatedProperties`, `minItems` and other constraints                        | ignored, as openapi-typescript does                                                                                                                                     |
| `format`                                                                                                                        | no effect on the type; `format: binary` is `string`, as openapi-typescript (not `Blob` or `File`)                                                                       |
| `readOnly` / `writeOnly`                                                                                                        | without `readWriteMarkers`, a required `readOnly` property is required in request bodies too                                                                            |
| `default`                                                                                                                       | makes a property required outside parameters and request bodies, as openapi-typescript (which goes by whether the schema's path contains `parameters` or `requestBody`) |
| `description`, `title`, `summary`, `deprecated`, `format`, `default`                                                            | JSDoc (examples are left out)                                                                                                                                           |
| a 3.1 `$ref` with sibling keywords (`required`, `properties`, ...)                                                              | the referenced type; the siblings are ignored, as openapi-typescript does                                                                                               |
| `$ref` to another file or URL                                                                                                   | `unknown`; a parameter is left out                                                                                                                                      |
| a recursive schema reached by a `$ref` into another schema (`#/components/schemas/A/$defs/Node`, where `Node` refers to itself) | `unknown`: inspex cannot name it; move it to `components.schemas` to give it a type                                                                                     |
| webhooks                                                                                                                        | their operations are in `operations`; `webhooks` itself is not exported                                                                                                 |
| YAML specs, OpenAPI 3.2, Swagger 2.0                                                                                            | not supported                                                                                                                                                           |

The types match openapi-typescript 7.13 (with `emptyObjectsUnknown: true`, with and without `readWriteMarkers`) on this repository's fixtures, the Stripe spec (612 operations) and the Cloudflare spec (3,778 operations), compared by the TypeScript compiler, apart from the differences above: on Stripe none applies; on Cloudflare, 4 schemas get a recursion alias and 1,410 objects without properties are `Record<string, unknown>`. inspex's declarations for all of them compile without errors.

Not tested:

- editors end to end (the language server was driven directly, with hover and diagnostics on one file; no editor was run against this package);
- platforms beyond Linux locally and GitHub's `ubuntu-latest`, `macos-latest` and `windows-latest` runners (CI runs the end-to-end tests on all three with the Node.js version pinned in `package.json#devEngines.runtime`);
- `tsc --build`, `--incremental` and `--watch`, and projects that emit declarations (an earlier spike saw `TS18125` with `declaration: true`).

## Cost

`tsc --noEmit --runExternalCode` on TypeScript 7.1.0-beta, median of 5 runs, a program that imports `paths`, `components` and `operations`; cold = cache emptied before each run. Measured on 2026-11-16 on an AMD Ryzen 7 6800H (16 threads, 27 GB, Linux 6.18, Node.js 26.13.0, load about 2). The large specs are not part of this repository.

| spec                                 | cold   | warm   | same declarations as a `.d.ts` on disk | peak memory, cold / warm (process tree) | mapper process peak | declarations |
| ------------------------------------ | ------ | ------ | -------------------------------------- | --------------------------------------- | ------------------- | ------------ |
| small (7 operations, 3 KB)           | 0.14 s | 0.14 s | 0.10 s                                 | 61 / 61 MB                              | 62 MB               | 3.5 KB       |
| Stripe (612 operations, 8.3 MB)      | 0.53 s | 0.32 s | 0.14 s                                 | 224 / 147 MB                            | 201 MB              | 3.3 MB       |
| Cloudflare (3,778 operations, 28 MB) | 1.52 s | 0.79 s | 0.32 s                                 | 509 / 351 MB                            | 448 MB              | 9.6 MB       |

The compiler sends the whole spec to the mapper on every run, so a warm run still costs more than a `.d.ts` on disk.
