import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';

// The pre-commit hook holds the staged lines to rules 26, 27, 29 and 30 before the lint, as the
// standard's hook does; CI holds the whole tree to them with --all.

const HOOK = join(import.meta.dir, '..', '.githooks', 'pre-commit');

const commands = async (): Promise<ReadonlyArray<string>> =>
  (await Bun.file(HOOK).text())
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('bash scripts/') || line.startsWith('bun run '));

describe('pre-commit hook', () => {
  it('checks the staged lines for a name and for the discipline tripwires, after the size and package gates and before the lint', async () => {
    expect(await commands()).toEqual([
      'bash scripts/check-commit-size.sh',
      'bash scripts/check-package-json.sh',
      'bash scripts/check-identity.sh',
      'bash scripts/check-disciplines.sh',
      'bun run lint:staged',
      'bun run typecheck',
    ]);
  });
});
