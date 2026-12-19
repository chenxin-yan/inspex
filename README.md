# inspex

`inspex` is a [TypeScript 7.1 content mapper](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1/#content-mappers) for specifications and structured documents. Import the types they describe directly into TypeScript, with no separate code generation step.

Today, inspex supports only **OpenAPI 3.0 and 3.1 in JSONC**. From `acme.openapi.jsonc`, you get types for the API's endpoints, requests and responses, not the shape of the JSON document itself.

The module exports `paths`, `components` and `operations` in the shapes [openapi-typescript](https://openapi-ts.dev) emits. Use them directly or with any tool that accepts openapi-typescript's `paths`. No runtime code is added to your application.

## Requirements

- TypeScript 7.1 or later, run with `--runExternalCode`.
- Node.js 26 or later on `PATH`: the compiler starts the mapper with `node`.

`inspex` has no dependencies; TypeScript is its only peer dependency.

## Install

```sh
npm install --save-dev inspex typescript@7
```

Register the mapper in `tsconfig.json` (at the top level, not in `compilerOptions`). It handles `.openapi.jsonc` by default:

```jsonc
{
  "compilerOptions": {
    // ...
  },
  "contentMappers": [{ "package": "inspex" }],
}
```

Pass `--runExternalCode` to every `tsc` call; the flag cannot be set in `tsconfig.json`:

```json
{ "scripts": { "check:types": "tsc --noEmit --runExternalCode" } }
```

### Editors

A content mapper is a program the compiler runs, so the opt-in never comes from `tsconfig.json`. An editor gives it in its own way:

- VS Code: trust the workspace and grant the content mapper permission when asked.
- Editors that start TypeScript's language server themselves (`tsc --lsp --stdio`): pass `runExternalCode: true` in the server's initialization options (Neovim: `init_options = { runExternalCode = true }` in that server's configuration).

Open the workspace that contains the installed `inspex` package. The language server will not load a mapper from outside the workspace.

### Options

`options` in the `contentMappers` entry:

| name               | type                                        | default | meaning                                                                                                                                               |
| ------------------ | ------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `register`         | `{ "module": string, "interface": string }` | none    | Also adds every spec to an interface of another module, under the spec's name ([register](#register)).                                                |
| `readWriteMarkers` | `boolean`                                   | `false` | Marks `readOnly` and `writeOnly` properties as openapi-typescript's option of the same name does ([readOnly and writeOnly](#readonly-and-writeonly)). |

Anything else in `options`, or a value of the wrong type, is an error at its place in `tsconfig.json`.

## What you can import

Save the spec as `<name>.openapi.jsonc` and import its types. With plain `fetch`:

```ts
import type { components, paths } from './acme.openapi.jsonc';

type User = components['schemas']['User'];
type GetUserResponse = paths['/users/{id}']['get']['responses'][200]['content']['application/json'];

const res = await fetch('https://api.acme.test/users/42');
const user: User = await res.json();
user.nmae;
//   ~~~~ Property 'nmae' does not exist on type '{ id: string; name: string; }'.
```

`operations` holds the same types by operationId: `operations["getUser"]["responses"][200]`.

The types work with anything that accepts openapi-typescript's `paths`; for example [openapi-fetch](https://openapi-ts.dev/openapi-fetch/), which inspex does not require:

```ts
import createClient from 'openapi-fetch';

import type { paths } from './acme.openapi.jsonc';

const client = createClient<paths>({ baseUrl: 'https://api.acme.test' });
const { data } = await client.GET('/users/{id}', { params: { path: { id: '42' } } });
//      ^? { id: string; name: string } | undefined
await client.GET('/userz/{id}');
//               ~~~~~~~~~~~~~ not assignable to '"/users/{id}"'
```

Only types exist: import with `import type`. A value import compiles but fails at run time, because the module has no JavaScript.

Change the spec and every file that no longer matches it fails the type check.

### readOnly and writeOnly

By default inspex emits what openapi-typescript emits by default: a `readOnly` property is a `readonly` property that request bodies still have, and a `writeOnly` property is still present in responses.

With `"readWriteMarkers": true`, `readOnly` properties are typed `$Read<T>` and `writeOnly` properties `$Write<T>`, exactly as openapi-typescript's `readWriteMarkers` option does, and the module also exports `$Read`, `$Write`, `Readable` and `Writable`. openapi-fetch 0.17 and later understand the markers: request bodies leave `readOnly` properties out, responses leave `writeOnly` properties out. If you use the types directly, unwrap them:

```ts
import type { components, Readable, Writable } from './acme.openapi.jsonc';

type User = Readable<components['schemas']['User']>; // as received
type NewUser = Writable<components['schemas']['User']>; // as sent
```

## register

`register` lets a package receive the types without knowing inspex. With

```jsonc
"options": { "register": { "module": "@acme/client", "interface": "Specs" } }
```

each spec's module also augments `interface Specs` of `@acme/client` with one property, named after the spec, whose value is `{ paths: paths; components: components; operations: operations }`. A spec under `include` is in the program even if nothing imports it, so the consumer's code needs no import:

```ts
// @acme/client
export interface Specs {}
type Operations<Name extends keyof Specs> = Specs[Name] extends { operations: infer O } ? O : never;
export declare function call<Name extends keyof Specs>(spec: Name, id: keyof Operations<Name>): void;
```

```ts
// your code, with billing.openapi.jsonc under include
call('billing', 'getInvoice');
call('billing', 'getInvoce'); // error: not an operationId of billing.openapi.jsonc
```

Use unique spec names across folders. TypeScript merges registrations under the same name and reports `TS2717` if their types conflict. Without `register`, nothing is augmented.

## File names and formats

The file name picks the format, and the name before the format's suffix is the spec's name:

| file name            | format                    | spec name |
| -------------------- | ------------------------- | --------- |
| `acme.openapi.jsonc` | OpenAPI 3.0 or 3.1, JSONC | `acme`    |

JSONC is JSON with comments and trailing commas. TypeScript refuses to hand extensions ending in `.json` to a mapper (`.openapi.json` included), hence `.jsonc`; editors highlight it as JSON with comments. YAML is not supported yet, and any other extension registered for inspex is reported as an error.

## Cache

Generated declarations are cached in `node_modules/.cache/inspex` next to `tsconfig.json`, keyed by the spec's content, format, inspex's own code and `readWriteMarkers` (`register` does not affect the cached declarations). Delete the directory to clear it; the cache can never fail or change a transform ([how](https://github.com/chenxin-yan/inspex/blob/main/docs/reference.md#cache)).

## Limits

- There is no fallback. Without `--runExternalCode`, `tsc` reports `TS18068`. Editors need permission too ([Editors](#editors)). TypeScript 7.0 and earlier cannot resolve the import, nor can tools that don't run mappers, such as oxlint's tsgolint.
- inspex generates types, not a validation report. Broken references and duplicate operation IDs no longer fail `tsc` on their own. Run a separate OpenAPI validator in CI if you need that check. Invalid JSONC and unsupported documents are parse errors: fix them before `tsc` will report type errors.
- One file per spec: a `$ref` to another file or a URL becomes `unknown` or is omitted. YAML, OpenAPI 3.2 and Swagger 2.0 are not supported.
- The types equal openapi-typescript's, except where its output is wrong or does not compile; there inspex emits the correct type, or `unknown`. A few constructs, such as a 3.1 `$ref` with sibling keywords, are ignored as openapi-typescript does.
- `tsc --build`, `--watch` and declaration emit are not tested yet, and no editor was run end to end (only TypeScript's language server).

The diagnostics, every difference from openapi-typescript, what each keyword becomes, and the measured cost are in the [reference](https://github.com/chenxin-yan/inspex/blob/main/docs/reference.md).

## Related

- [openapi-typescript](https://openapi-ts.dev): types in these shapes from a generation step; inspex's output is compared with it.
- [Kubb's `openapi-import`](https://github.com/kubb-labs/openapi-import) is also a content mapper for OpenAPI. It exports named types per operation and schema, and its output can come from Kubb plugins, where inspex exports openapi-typescript's `paths`, `components` and `operations` and caches across runs. An earlier spike measured version 0.0.12 without a cross-run cache: 6.2 s per run on the Stripe spec and 24.7 s on Cloudflare's.

## Development

Install [mise](https://mise.jdx.dev/getting-started.html) and review `mise.toml` and `package.json` in the repository root. Then use mise to install both tools from `package.json`: Node.js from `devEngines.runtime` and pnpm from `packageManager`.

```sh
mise trust
mise install
```

Activate mise in your shell or prefix each command with `mise exec --` (for example, `mise exec -- pnpm check`).

```sh
pnpm install --frozen-lockfile
pnpm check   # format, lint, types, peers and unused dependencies
pnpm test    # build and check the package, then run the tests once
```

If dependencies change after switching branches, rerun `pnpm install --frozen-lockfile`. Checks stop on a stale install rather than updating it.

Use `pnpm format`, `pnpm lint`, `pnpm check:types` or `pnpm check:deps` (peer dependencies and Knip) for a focused check. Only the `:fix` variants of `format`, `lint` and `check` rewrite source files. `pnpm check:fix` applies format and lint fixes, then checks types and dependencies.

`pnpm build` bundles the mapper and runs publint. `pnpm dev` rebuilds on changes. To run one test file, use `pnpm test tests/mapper.test.ts`.

The end-to-end tests run the compiler on the projects in `tests/fixtures/openapi`, with `dist/server.js` as their mapper; `pnpm exec vp test run <file>` needs a build first. `openapi-typescript` is a development dependency only, the oracle of `tests/differential.test.ts`; set `INSPEX_DIFFERENTIAL_SPECS` to compare more specs.

Record user-visible changes with `pnpm run changeset`. Merging to `main` opens a release pull request; merging that publishes to npm.

## License

MIT
