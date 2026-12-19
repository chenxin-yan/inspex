/**
 * The direction of imports between the modules in src/ (see AGENTS.md): read from their import lines.
 *
 * @module-tag windows
 * @module-tag macos
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { expect, it } from 'vite-plus/test';

const root = import.meta.dirname;
const modules = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map(f => f.replaceAll('\\', '/'));

const importSpecifierPattern =
  /(?:^(?:import|export)\s[^;]*?\bfrom\s+["']([^"']+)["']|^import\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\))/gm;

function extractSpecifiers(text: string): string[] {
  const specifiers: string[] = [];
  for (const match of text.matchAll(importSpecifierPattern)) {
    const spec = match[1] ?? match[2] ?? match[3];
    if (spec !== undefined) specifiers.push(spec);
  }
  return specifiers;
}

/** Module -> relative src/ imports and bare package imports. */
const parsed = new Map(
  modules.map(module => {
    const specifiers = extractSpecifiers(readFileSync(join(root, module), 'utf8'));
    const local: string[] = [];
    const external: string[] = [];
    for (const spec of specifiers) {
      if (spec.startsWith('./') || spec.startsWith('../')) {
        local.push(relative(root, resolve(root, dirname(module), spec)).replaceAll('\\', '/'));
      } else if (!spec.startsWith('node:')) {
        external.push(spec);
      }
    }
    return [module, { local, external }];
  }),
);

const openapi = 'formats/openapi/';
/** Within the OpenAPI format: entry -> operations -> schema -> refs / type-text; analysis uses context and refs. */
const openapiAllowed: Record<string, string[]> = {
  'context.ts': [],
  'type-text.ts': ['context.ts'],
  'refs.ts': ['context.ts'],
  'analysis.ts': ['context.ts', 'refs.ts'],
  'schema.ts': ['context.ts', 'type-text.ts', 'refs.ts'],
  'operations.ts': ['context.ts', 'type-text.ts', 'refs.ts', 'schema.ts'],
  'index.ts': ['context.ts', 'type-text.ts', 'refs.ts', 'schema.ts', 'operations.ts', 'analysis.ts'],
};

function wrongDirection(from: string, to: string): boolean {
  if (from.startsWith('formats/') && (to.startsWith('mapper/') || to === 'server.ts')) return true;
  if (from.startsWith('mapper/') && to === 'server.ts') return true;
  if (from.startsWith('mapper/') && to.startsWith('formats/') && to !== 'formats/index.ts') return true;
  if ((from === 'problems.ts' || from === 'jsonc.ts') && to !== from) return true;
  if (from.startsWith(openapi) && to.startsWith(openapi)) {
    const allowed = openapiAllowed[from.slice(openapi.length)];
    return !allowed?.includes(to.slice(openapi.length));
  }
  return false;
}

it('imports only in the allowed directions, without cycles or third-party runtime dependencies', () => {
  const wrong = [...parsed].flatMap(([from, { local }]) =>
    local.filter(to => wrongDirection(from, to)).map(to => `${from} -> ${to}`),
  );
  const external = [...parsed].flatMap(([from, { external: deps }]) => deps.map(dep => `${from} -> ${dep}`));
  const cycles: string[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (module: string, path: string[]): void => {
    if (state.get(module) === 'done') return;
    if (state.get(module) === 'visiting') {
      cycles.push([...path.slice(path.indexOf(module)), module].join(' -> '));
      return;
    }
    state.set(module, 'visiting');
    for (const to of parsed.get(module)?.local ?? []) visit(to, [...path, module]);
    state.set(module, 'done');
  };
  for (const module of modules) visit(module, []);

  const openapiModules = modules
    .filter(m => m.startsWith(openapi))
    .map(m => m.slice(openapi.length))
    .toSorted();
  expect(openapiModules).toEqual(Object.keys(openapiAllowed).toSorted());
  expect(modules).toContain('formats/openapi/schema.ts');
  expect({ wrong, external, cycles }).toEqual({ wrong: [], external: [], cycles: [] });
});
