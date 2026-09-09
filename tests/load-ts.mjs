import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export function loadTs(filename, stubs = {}) {
  const output = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} };
  const resolveImport = (specifier) => {
    if (Object.hasOwn(stubs, specifier)) return stubs[specifier];
    if (specifier.startsWith('.')) return loadTs(path.resolve(path.dirname(filename), `${specifier}.ts`), stubs);
    if (specifier.startsWith('@/')) return loadTs(path.join(root, `${specifier.slice(2)}.ts`), stubs);
    return require(specifier);
  };
  compileFunction(output, ['require', 'module', 'exports'])(resolveImport, loadedModule, loadedModule.exports);
  return loadedModule.exports;
}
