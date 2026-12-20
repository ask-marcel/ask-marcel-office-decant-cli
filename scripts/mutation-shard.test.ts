import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { parseShard, scopeOf, shardOf } from './mutation-shard.ts';

const ROOT = join(import.meta.dir, '..');

const CONFIG_SCOPE = ['src/domain/**/*.ts', 'src/use-cases/**/*.ts', '!**/*.test.ts', '!**/ports/**'];

const trackedFiles = (): ReadonlyArray<string> => Bun.spawnSync(['git', 'ls-files'], { cwd: ROOT }).stdout.toString().trim().split('\n');

const strykerScope = async (): Promise<ReadonlyArray<string>> => {
  const config = (await Bun.file(join(ROOT, 'stryker.conf.json')).json()) as { readonly mutate: ReadonlyArray<string> };
  return config.mutate;
};

describe('choosing the files one shard of the daily mutation sweep mutates', () => {
  it('the scope holds the domain and use-case sources, and leaves out tests, ports and every other folder', () => {
    const paths = [
      'src/domain/mail.ts',
      'src/domain/mail.test.ts',
      'src/use-cases/sync.ts',
      'src/use-cases/ports/reader.ts',
      'src/infra/graph.ts',
      'scripts/check.ts',
      'src/domain/notes.md',
    ];

    expect(scopeOf(CONFIG_SCOPE, paths)).toStrictEqual(['src/domain/mail.ts', 'src/use-cases/sync.ts']);
  });

  it('three shards of seven files take every third file each, and together each file exactly once', () => {
    const files = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];

    expect([0, 1, 2].map((index) => shardOf(files, { index, count: 3 }))).toStrictEqual([
      ['a', 'd', 'g'],
      ['b', 'e'],
      ['c', 'f'],
    ]);
  });

  it('the eight shards of this repository cover the scope of stryker.conf.json once, with no shard left empty', async () => {
    const scope = scopeOf(await strykerScope(), trackedFiles());
    const shards = Array.from({ length: 8 }, (_, index) => shardOf(scope, { index, count: 8 }));

    expect(scope.length).toBeGreaterThan(8);
    expect(shards.every((shard) => shard.length > 0)).toBe(true);
    expect(shards.flat().toSorted()).toStrictEqual([...scope]);
  });

  it('a shard index and count are read from the command line, and one outside the count is refused', () => {
    expect(parseShard(['2', '8'])).toStrictEqual({ ok: true, value: { index: 2, count: 8 } });
    expect(parseShard(['8', '8'])).toStrictEqual({ ok: false, error: 'usage: mutation-shard.ts <index> <count>, 0 <= index < count; got 8 8' });
    expect(parseShard(['-1', '8'])).toStrictEqual({ ok: false, error: 'usage: mutation-shard.ts <index> <count>, 0 <= index < count; got -1 8' });
    expect(parseShard(['1.5', '8'])).toStrictEqual({ ok: false, error: 'usage: mutation-shard.ts <index> <count>, 0 <= index < count; got 1.5 8' });
    expect(parseShard(['1'])).toStrictEqual({ ok: false, error: 'usage: mutation-shard.ts <index> <count>, 0 <= index < count; got 1' });
  });

  it('the command prints the files of its shard joined by commas, the one value Stryker --mutate takes', async () => {
    const scope = scopeOf(await strykerScope(), trackedFiles());
    const ran = Bun.spawnSync(['bun', 'run', 'scripts/mutation-shard.ts', '1', '8'], { cwd: ROOT });

    expect(ran.exitCode).toBe(0);
    expect(ran.stdout.toString().trim()).toBe(shardOf(scope, { index: 1, count: 8 }).join(','));
  });

  it('the command fails on a shard it cannot choose, so a sweep never runs Stryker over nothing', () => {
    const ran = Bun.spawnSync(['bun', 'run', 'scripts/mutation-shard.ts', '8', '8'], { cwd: ROOT });

    expect(ran.exitCode).toBe(1);
    expect(ran.stdout.toString()).toBe('');
  });
});
