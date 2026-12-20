// One shard of the daily full mutation sweep (.github/workflows/mutation.yml). A single Stryker run
// over the whole scope held some 19,900 mutants for nearly four hours and then died out of heap
// (2026-12-18), so the sweep runs in parallel shards, each a run of its own: shard <index> of
// <count> takes every <count>-th file of the scope that stryker.conf.json's `mutate` selects among
// the tracked files, and the shards together take each file once. It prints the files joined by
// commas, the one value Stryker's --mutate takes, and fails on a shard it cannot choose.
//
//   bun run scripts/mutation-shard.ts <index> <count>

export type Shard = { readonly index: number; readonly count: number };

type Parsed = { readonly ok: true; readonly value: Shard } | { readonly ok: false; readonly error: string };

const isWhole = (text: string | undefined): boolean => text !== undefined && /^\d+$/.test(text);

export const parseShard = (args: ReadonlyArray<string>): Parsed => {
  const [index, count] = args;
  if (args.length === 2 && isWhole(index) && isWhole(count) && Number(index) < Number(count)) return { ok: true, value: { index: Number(index), count: Number(count) } };
  return { ok: false, error: `usage: mutation-shard.ts <index> <count>, 0 <= index < count; got ${args.join(' ')}` };
};

// Stryker's `mutate` list: plain globs select, globs led by `!` take away.
export const scopeOf = (patterns: ReadonlyArray<string>, paths: ReadonlyArray<string>): ReadonlyArray<string> => {
  const included = patterns.filter((pattern) => !pattern.startsWith('!')).map((pattern) => new Bun.Glob(pattern));
  const excluded = patterns.filter((pattern) => pattern.startsWith('!')).map((pattern) => new Bun.Glob(pattern.slice(1)));
  return paths.filter((path) => included.some((glob) => glob.match(path)) && !excluded.some((glob) => glob.match(path))).toSorted();
};

export const shardOf = (files: ReadonlyArray<string>, shard: Shard): ReadonlyArray<string> => files.filter((_, position) => position % shard.count === shard.index);

const main = async (): Promise<number> => {
  const parsed = parseShard(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(parsed.error);
    return 1;
  }
  const config = (await Bun.file('stryker.conf.json').json()) as { readonly mutate: ReadonlyArray<string> };
  const tracked = Bun.spawnSync(['git', 'ls-files']).stdout.toString().trim().split('\n');
  const files = shardOf(scopeOf(config.mutate, tracked), parsed.value);
  if (files.length === 0) {
    console.error(`mutation-shard: shard ${parsed.value.index} of ${parsed.value.count} holds no file`);
    return 1;
  }
  console.log(files.join(','));
  return 0;
};

if (import.meta.main) process.exit(await main());
