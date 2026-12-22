import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import type { Files } from '../use-cases/ports/files.ts';
import { parseOptions } from './options.ts';
import type { Options } from './options.ts';
import { preparePrune, prunePlanOf } from './prune-plan.ts';

const FILE = 'kb/.sync-settings.json';

const options = (line: string): Options => {
  const parsed = parseOptions(line.split(' '));
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.value;
};

const plan = (line: string, text?: string): ReturnType<typeof prunePlanOf> => prunePlanOf(options(line), text, '2026-12-02', FILE);

describe('what a run does about prune', () => {
  it('a window of 14 days with a prune number of 7 is refused before anything runs', () => {
    expect(plan('update --since-days 14 --prune-older-than 7')).toEqual(
      err('--since-days 14 reaches further back than --prune-older-than 7: each sync gets back what prune deletes. Give --since-days 7 or less.')
    );
    expect(plan('prune --older-than 7', '{"sinceDays": 14}')).toEqual(
      err('sinceDays 14 in kb/.sync-settings.json reaches further back than --older-than 7: each sync gets back what prune deletes. Give --since-days 7 or less.')
    );
  });

  it('a prune with no number given uses the kept one with what it leaves out and keeps, and with none at all it is refused', () => {
    expect(plan('prune', '{"pruneDays": 30, "pruneSkip": ["site"], "pruneKeepFolders": ["Projects"]}')).toEqual(
      ok({ prune: { days: 30, skip: ['site'], keepFolders: ['Projects'] } })
    );
    expect(plan('prune --older-than 7 --prune-skip calendar', '{"pruneDays": 30, "pruneSkip": ["site"]}')).toEqual(ok({ prune: { days: 7, skip: ['calendar'], keepFolders: [] } }));
    expect(plan('prune', '{"sinceDays": 7}')).toEqual(err('prune needs --older-than <days>, or a number that update --prune-older-than kept'));
  });

  it('a sync that gives a number prunes with it after its run and keeps it, and a dry run keeps nothing', () => {
    const kept = plan('update --prune-older-than 30 --prune-skip site', '{"sinceDays": 7}');

    expect(kept.ok && kept.value.prune).toEqual({ days: 30, skip: ['site'], keepFolders: [] });
    expect(kept.ok && JSON.parse(kept.value.settings ?? '{}')).toEqual({ sinceDays: 7, pruneDays: 30, pruneSkip: ['site'] });
    expect(plan('update --prune-older-than 30 --dry-run')).toEqual(ok({ prune: { days: 30, skip: [], keepFolders: [] } }));
  });

  it('a sync with no number uses the kept one, off removes it, and with none kept a sync prunes nothing', () => {
    expect(plan('update', '{"pruneDays": 30}')).toEqual(ok({ prune: { days: 30, skip: [], keepFolders: [] } }));
    expect(plan('--mailbox --prune-older-than off', '{"sinceDays": 7, "pruneDays": 30}')).toEqual(ok({ settings: '{\n  "sinceDays": 7\n}\n' }));
    expect(plan('update --prune-older-than off --dry-run', '{"pruneDays": 30}')).toEqual(ok({}));
    expect(plan('update', '{"sinceDays": 7}')).toEqual(ok({}));
  });

  it('get prunes nothing and is never refused for its window', () => {
    expect(plan('get AAMkAGI=', '{"sinceDays": 14, "pruneDays": 7}')).toEqual(ok({}));
  });
});

describe('the prune a run gets ready before its lock', () => {
  const read = (texts: Readonly<Record<string, string>>): Pick<Files, 'readText'> => ({
    readText: async (path: string) => (texts[path] === undefined ? err({ kind: 'not-found' as const, path, message: `no such file: ${path}` }) : ok(texts[path] ?? '')),
  });

  it('reads the kept number and the keep list, and says where the settings go when the run keeps a number', async () => {
    const prepared = await preparePrune(
      options('update --prune-older-than 30 --prune-keep-list keep.txt'),
      'kb',
      read({ 'keep.txt': 'mailbox Mailbox a3f9c1e0d2\n' }),
      '2026-12-02'
    );

    expect(prepared.ok && prepared.value.request).toEqual({ days: 30, skip: [], keepFolders: [], dryRun: false, keepList: new Set(['mailbox\tMailbox\ta3f9c1e0d2']) });
    expect(prepared.ok && prepared.value.settings?.path).toBe('kb/.sync-settings.json');
  });

  it('a keep list that does not read, or a line of it with too few fields, refuses the run', async () => {
    expect(await preparePrune(options('prune --older-than 7 --prune-keep-list keep.txt'), 'kb', read({}), '2026-12-02')).toEqual(
      err('--prune-keep-list: ask-marcel-office-sync cannot read keep.txt: no such file: keep.txt')
    );
    expect(await preparePrune(options('prune --older-than 7 --prune-keep-list keep.txt'), 'kb', read({ 'keep.txt': '\nmailbox a3f9c1e0d2\n' }), '2026-12-02')).toEqual(
      err('--prune-keep-list: line 2 of keep.txt is not "<source_kind> <source> <key>"')
    );
  });

  it('a run with no prune gets none, and a refusal comes before the keep list is read', async () => {
    expect(await preparePrune(options('--mailbox'), 'kb', read({}), '2026-12-02')).toEqual(ok({}));
    expect(await preparePrune(options('update --since-days 14 --prune-older-than 7 --prune-keep-list absent.txt'), 'kb', read({}), '2026-12-02')).toEqual(
      err('--since-days 14 reaches further back than --prune-older-than 7: each sync gets back what prune deletes. Give --since-days 7 or less.')
    );
  });
});
