// Test helper: import a MUTATED copy of a source file, so a test can prove that removing one guard is caught.
//
// A mutation is [exact text to find, replacement]. The target text MUST exist exactly once, otherwise this throws: a
// mutation that silently matches nothing would "prove" nothing. Relative imports in the copy are rewritten to absolute
// file URLs, so the copy can live outside the source directory. Copies are written under node_modules/.cache (never
// committed) and deleted by cleanupMutants().
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export type Mutation = [find: string, replace: string];

// ONE DIRECTORY PER TEST FILE. Vitest runs test files in parallel workers and each file cleans up in afterAll; a shared
// directory let one file delete (or fail to rmdir, ENOTEMPTY) another file's mutants mid-run, so the suite was flaky.
// Each module instance (one per test file) gets its own unique directory and removes only that one.
const DIR = join(process.cwd(), "node_modules", ".cache", "invoice-gate-mutants",
  `${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);
let n = 0;

export function mutateSource(srcPath: string, mutations: Mutation[]): string {
  let src = readFileSync(srcPath, "utf8");
  for (const [find, replace] of mutations) {
    const count = src.split(find).length - 1;
    if (count !== 1) throw new Error(`mutation target must appear exactly once (found ${count}): ${find.slice(0, 80)}`);
    src = src.replace(find, () => replace);
  }
  return src.replace(/from\s+"(\.{1,2}\/[^"]+)"/g, (_m, p) => `from "${pathToFileURL(resolve(dirname(srcPath), p)).href}"`);
}

/** Writes the mutated copy and returns its absolute path (import it with a file URL). */
export function writeMutant(srcPath: string, mutations: Mutation[], label: string): string {
  mkdirSync(DIR, { recursive: true });
  const out = join(DIR, `${label.replace(/[^a-z0-9]+/gi, "_")}_${n++}.ts`);
  writeFileSync(out, mutateSource(srcPath, mutations));
  return out;
}

export function cleanupMutants(): void {
  rmSync(DIR, { recursive: true, force: true });
}
