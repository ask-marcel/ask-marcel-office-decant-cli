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

  it('a prune leaves out and keeps what the settings say, also when they keep no number any more', () => {
    const rules = '{"pruneSkip": ["mailbox"], "pruneKeepFolders": ["Projects"]}';

    expect(plan('prune --older-than 2', rules)).toEqual(ok({ prune: { days: 2, skip: ['mailbox'], keepFolders: ['Projects'] } }));
    expect(plan('prune --older-than 2 --prune-skip site', rules)).toEqual(ok({ prune: { days: 2, skip: ['site'], keepFolders: ['Projects'] } }));
    expect(plan('prune', rules)).toEqual(err('prune needs --older-than <days>, or a number that update --prune-older-than kept'));
    expect(plan('update', rules)).toEqual(ok({}));
  });

  it('a sync that gives a number prunes with it after its run and keeps it, and a dry run keeps nothing', () => {
    const kept = plan('update --prune-older-than 30 --prune-skip site', '{"sinceDays": 7}');

    expect(kept.ok && kept.value.prune).toEqual({ days: 30, skip: ['site'], keepFolders: [] });
    expect(kept.ok && JSON.parse(kept.value.settings ?? '{}')).toEqual({ sinceDays: 7, pruneDays: 30, pruneSkip: ['site'] });
    expect(plan('update --prune-older-than 30 --dry-run')).toEqual(ok({ prune: { days: 30, skip: [], keepFolders: [] } }));
  });

  it('a sync that gives a new number keeps what the settings leave out and keep, and changes only what it names', () => {
    const kept = '{"sinceDays": 7, "pruneDays": 90, "pruneSkip": ["mailbox"], "pruneKeepFolders": ["Projects"]}';
    const settingsOf = (line: string, text: string): unknown => {
      const planned = plan(line, text);
      return planned.ok ? [planned.value.prune, JSON.parse(planned.value.settings ?? '{}')] : planned.error;
    };
    const both = (days: number, skip: ReadonlyArray<string>, keepFolders: ReadonlyArray<string>): unknown => [
      { days, skip, keepFolders },
      { sinceDays: 7, pruneDays: days, pruneSkip: skip, pruneKeepFolders: keepFolders },
    ];

    expect(settingsOf('update --prune-older-than 30', kept)).toEqual(both(30, ['mailbox'], ['Projects']));
    expect(settingsOf('update --prune-older-than 30 --prune-skip site', kept)).toEqual(both(30, ['site'], ['Projects']));
    expect(settingsOf('--mailbox --prune-older-than 30 --prune-keep-folder Legal', kept)).toEqual(both(30, ['mailbox'], ['Legal']));
    expect(settingsOf('update --prune-older-than 30', '{"sinceDays": 7, "pruneSkip": ["mailbox"], "pruneKeepFolders": ["Projects"]}')).toEqual(both(30, ['mailbox'], ['Projects']));
    expect(plan('update --prune-older-than 30 --dry-run', kept)).toEqual(ok({ prune: { days: 30, skip: ['mailbox'], keepFolders: ['Projects'] } }));
    expect(settingsOf('update --prune-older-than off', kept)).toEqual([undefined, { sinceDays: 7 }]);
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

  it('refuses each command when the settings are damaged, and says what to do', async () => {
    for (const name of ['kb/.sync-settings.json', 'kb/.decant.json']) {
      for (const text of ['', '{"sinceDays": 7, "pruneDa', '[]', 'null', '7']) {
        for (const line of [
          'prune --older-than 2',
          'prune --older-than 2 --dry-run',
          'update',
          'update --since 2026-11-01 --prune-older-than 90',
          '--mailbox --since 2026-11-01',
          'get AAMkAGI=',
        ]) {
          const refused = await preparePrune(options(line), 'kb', read({ [name]: text }), '2026-12-02');
          expect(refused.ok ? 'goes on' : refused.error).toStartWith(`${name} is damaged, so ask-marcel-office-sync does not know any more`);
          expect(refused.ok ? '' : refused.error).toMatch(
            /No note was .*the next run must be "ask-marcel-office-sync update --since <day>".*Delete this file, then run that\. Prune only after it/
          );
        }
      }
    }
    expect((await preparePrune(options('prune --older-than 2'), 'kb', read({ 'kb/.sync-settings.json': '{}' }), '2026-12-02')).ok).toBe(true);
  });

  it('refuses a kept prune value that it does not know, and names it with the known ones', async () => {
    const KEPT = 'kb/.sync-settings.json';
    const refusalOf = async (line: string, settings: Readonly<Record<string, unknown>>): Promise<string> => {
      const prepared = await preparePrune(options(line), 'kb', read({ [KEPT]: JSON.stringify(settings) }), '2026-12-02');
      return prepared.ok ? 'goes on' : prepared.error;
    };
    const kinds = 'mailbox, calendar, todo, plan, site, loop, notebook, team, group, chats, archive, picked';
    const unknown: ReadonlyArray<readonly [Readonly<Record<string, unknown>>, string]> = [
      [{ pruneDays: 90, pruneSkip: ['mailbx'] }, `"pruneSkip" in ${KEPT} is ["mailbx"], and ask-marcel-office-sync knows only a list of kinds from ${kinds}.`],
      [{ pruneDays: 90, pruneSkip: 'mailbox' }, `"pruneSkip" in ${KEPT} is "mailbox", and`],
      [{ pruneDays: '90', pruneSkip: ['mailbox'] }, `"pruneDays" in ${KEPT} is "90", and ask-marcel-office-sync knows only a whole number of days from 1 to 36500.`],
      [{ pruneDays: 90, pruneKeepFolders: 'Projects' }, `"pruneKeepFolders" in ${KEPT} is "Projects", and ask-marcel-office-sync knows only a list of folder names.`],
      [{ pruneDays: 90, pruneKeepFolders: [3] }, `"pruneKeepFolders" in ${KEPT} is [3], and`],
    ];
    for (const [settings, start] of unknown) {
      for (const line of ['prune --older-than 2', 'prune --older-than 2 --dry-run', 'update', '--mailbox']) expect(await refusalOf(line, settings)).toStartWith(start);
      expect(await refusalOf('update --prune-older-than off', settings)).toBe('goes on');
      expect(await refusalOf('get AAMkAGI=', settings)).toBe('goes on');
    }
  });

  it('goes on with each kept value that it knows, and with a key that it does not know', async () => {
    const kept = { pruneDays: 90, pruneSkip: ['mailbox', 'archive'], pruneKeepFolders: ['Projects'], pruneOnlyOn: 'Sunday' };
    const settings = [kept, { pruneDays: 1, pruneSkip: [], pruneKeepFolders: [] }, { pruneOnlyOn: 'Sunday' }];
    for (const one of settings)
      expect((await preparePrune(options('prune --older-than 2'), 'kb', read({ 'kb/.sync-settings.json': JSON.stringify(one) }), '2026-12-02')).ok).toBe(true);
  });

  it('a run with no prune gets none, and a refusal comes before the keep list is read', async () => {
    expect(await preparePrune(options('--mailbox'), 'kb', read({}), '2026-12-02')).toEqual(ok({}));
    expect(await preparePrune(options('update --since-days 14 --prune-older-than 7 --prune-keep-list absent.txt'), 'kb', read({}), '2026-12-02')).toEqual(
      err('--since-days 14 reaches further back than --prune-older-than 7: each sync gets back what prune deletes. Give --since-days 7 or less.')
    );
  });
});
