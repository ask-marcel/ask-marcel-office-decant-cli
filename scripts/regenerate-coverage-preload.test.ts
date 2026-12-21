import { describe, expect, it } from 'bun:test';
import path from 'node:path';
import { buildContent, inSync, repoPath } from './regenerate-coverage-preload.ts';

// Windows path semantics on any machine: path.win32 answers the way node:path does on a Windows runner.
const ROOT = String.raw`C:\repo`;
const OUT = 'scripts/coverage-preload.ts';

describe('the coverage preload on a Windows checkout', () => {
  it('a file under src/infra is imported with forward slashes, as on Linux', () => {
    const file = repoPath(ROOT, String.raw`C:\repo\src\infra\graph.ts`, path.win32);

    const preload = buildContent([file], ROOT, OUT, path.win32);

    expect(file).toBe('src/infra/graph.ts');
    expect(preload).toContain("// --- src/infra/ ---\nimport '../src/infra/graph.ts';\n");
  });

  it('a preload checked out with CRLF line ends is still in sync with the one generated', () => {
    const generated = buildContent(['src/infra/graph.ts'], '/repo', OUT);

    expect(inSync(generated.replaceAll('\n', '\r\n'), generated)).toBe(true);
    expect(inSync(generated.replace('graph.ts', 'mail.ts').replaceAll('\n', '\r\n'), generated)).toBe(false);
  });
});
