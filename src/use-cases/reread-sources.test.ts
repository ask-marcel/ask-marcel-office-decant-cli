import { describe, expect, it } from 'bun:test';
import { safeSegment } from '../domain/kb-path.ts';
import { ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { withFolders } from '../test-helpers/whole-copy-world.ts';
import { createChosenStore } from './chosen-store.ts';
import { createRenewStates } from './renew-states.ts';
import type { RenewStates } from './renew-states.ts';
import { createRepairs } from './repairs.ts';
import type { Repairs } from './repairs.ts';
import { createRereadStore, withReread } from './reread-sources.ts';
import { createRunRefusals } from './run-refusals.ts';

const LIST = 'kb/.reread-sources.json';
const MAIL = 'kb/Mailbox/.sync-state.json';
const LISTS = 'kb/SharePoint lists/Papers/.sync-state.json';
const PAPERS = '{"source":{"kind":"lists","id":"s1","name":"Papers"},"lastRun":"2026-09-10"}';
// As a run that came to the end of the mailbox leaves it.
const READ = '{"source":{"kind":"mailbox","id":"me","name":"Mailbox"},"lastRun":"2026-09-11"}';
const DONE = { summary: { converted: 1, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 } };

const renewing = (files: FilesFake): RenewStates & { readonly repairs: Repairs } => {
  const repairs = createRepairs();
  const deps = {
    files,
    clock: createClockFake(),
    kbRoot: 'kb',
    chosen: createChosenStore(files, 'kb'),
    repairs,
    rereads: createRereadStore(files, 'kb'),
    refusals: createRunRefusals(),
  };
  return { ...createRenewStates(deps), repairs };
};

const listed = (files: FilesFake): unknown => JSON.parse(files.written.get(LIST) ?? '"none"');

describe('the sources that are read whole again', () => {
  it('are kept until each came to its end with nothing refused', async () => {
    const files = withFolders(createFilesFake({ texts: { [MAIL]: '', [LISTS]: PAPERS } }));
    const run = renewing(files);
    await run.renew();
    const all = [{ folder: 'Mailbox', id: 'me' }];
    expect(listed(files)).toEqual(all);

    run.ended({ id: 'lists:s1', ...DONE });
    run.ended({ id: 'me', summary: { ...DONE.summary, failed: 1 } });
    run.ended({ id: 'me', ...DONE, refusedParts: [{ id: 'd', status: undefined, message: 'busy' }] });
    await run.settle();
    expect(listed(files)).toEqual(all);

    // Damaged one more time, so that nothing says its id any more.
    files.written.set(LISTS, '');
    await run.renew();
    expect(listed(files)).toEqual([...all, { folder: 'SharePoint lists/Papers' }]);
    run.ended({ id: 'me', ...DONE });
    await run.settle();
    // Its record says nothing of a run, so another folder was read under this id.
    expect(listed(files)).toEqual([...all, { folder: 'SharePoint lists/Papers' }]);

    files.written.set(MAIL, READ);
    await run.settle();
    expect(listed(files)).toEqual([{ folder: 'SharePoint lists/Papers' }]);
  });

  it('are kept when one of two folders of a source was refused something, in whatever order they ran', async () => {
    const failed = { summary: { ...DONE.summary, failed: 1 } };
    for (const [one, other] of [
      [DONE, failed],
      [failed, DONE],
    ]) {
      const files = withFolders(createFilesFake({ texts: { [MAIL]: READ, [LIST]: '[{"folder":"Mailbox","id":"me"}]' } }));
      const run = renewing(files);
      await run.renew();
      run.ended({ id: 'me', ...(one ?? DONE) });
      run.ended({ id: 'me', ...(other ?? DONE) });
      await run.settle();
      expect(listed(files)).toEqual([{ folder: 'Mailbox', id: 'me' }]);

      await run.renew();
      run.ended({ id: 'me', ...DONE });
      await run.settle();
      expect(listed(files)).toStrictEqual([]);
    }
  });

  it('of which some libraries are still missing are kept by the folders of these, and only their notes are looked through', async () => {
    const [ROOT, STATE] = ['SharePoint sites/Papers', 'kb/SharePoint sites/Papers/.sync-state.json'];
    const site = { kind: 'site', id: 's1', name: 'Papers' };
    const owed = (entry: Readonly<Record<string, unknown>>): string => JSON.stringify({ version: 1, sources: [{ ...site, ...entry }], asked: [] });
    const files = withFolders(
      createFilesFake({ texts: { [STATE]: JSON.stringify({ source: site, lastRun: '2026-09-11' }), [LIST]: JSON.stringify([{ folder: ROOT, id: 's1' }]) } })
    );
    const settled = async (entry: Readonly<Record<string, unknown>>): Promise<unknown> => {
      files.written.set('kb/.chosen-sources.json', owed(entry));
      const run = renewing(files);
      run.ended({ id: 's1', ...DONE });
      await run.settle();
      return listed(files);
    };
    // The list of the libraries was not read, so any of them can be missing.
    expect(await settled({ wanted: ['Documents'] })).toEqual([{ folder: ROOT, id: 's1' }]);
    expect(await settled({ parts: [{ id: 'd', name: 'Specs: old' }] })).toEqual([{ folder: `${ROOT}/${safeSegment('Specs: old')}`, id: 's1' }]);
    expect(await settled({ parts: [{ id: 'd', name: 'Specs' }] })).toEqual([{ folder: `${ROOT}/Specs`, id: 's1' }]);

    const { renew, repairs } = renewing(files);
    await renew();
    const notes = [`kb/${ROOT}/Specs/_index.md`, `kb/${ROOT}/Specs/Notes/_index.md`, `kb/${ROOT}/Specs/a.md`, `kb/${ROOT}/Documents/a.md`];
    expect(notes.map((note) => repairs.isNamed(note))).toEqual([false, true, true, false]);
    expect(await settled({ parts: [] })).toStrictEqual([]);
  });

  it('are looked through in the next run too, when their state is whole by then', async () => {
    const files = withFolders(createFilesFake({ texts: { [LISTS]: PAPERS, [LIST]: '[{"folder":"SharePoint lists/Papers"}]' } }));
    const { renew, repairs } = renewing(files);
    expect(await renew()).toEqual(ok([]));
    expect(repairs.isNamed('kb/SharePoint lists/Papers/Issues.md')).toBe(true);
    // Chosen again by a person since the last run, so its id is known now.
    expect(listed(files)).toEqual([{ folder: 'SharePoint lists/Papers', id: 'lists:s1' }]);
  });

  it('are none in a copy without a damaged state, and no file says so', async () => {
    const files = withFolders(createFilesFake({ texts: { [LISTS]: PAPERS } }));
    const { renew, ended, settle, repairs } = renewing(files);
    await renew();
    ended({ id: 'lists:s1', ...DONE });
    await settle();
    expect([listed(files), files.writeLog, repairs.isNamed('kb/SharePoint lists/Papers/Issues.md')]).toEqual(['none', [], false]);
  });

  it('stop the run before anything changes when their list cannot be read or kept', async () => {
    const unread = withFolders(createFilesFake({ texts: { [MAIL]: '{' }, failReadWith: { kind: 'read-failed', path: LIST, message: 'EBUSY: locked' } }));
    expect(await renewing(unread).renew()).toMatchObject({ ok: false, error: { step: 'loadReread', cause: 'read-failed', message: expect.stringContaining('EBUSY: locked') } });
    const unkept = withFolders(createFilesFake({ texts: { [MAIL]: '{' }, failWritesMatching: LIST }));
    expect(await renewing(unkept).renew()).toMatchObject({ ok: false, error: { step: 'saveReread', cause: 'write-failed' } });
    expect([unkept.written.get(MAIL), unkept.binary.size]).toEqual(['{', 0]);
  });

  it('are one for each folder, with the last id that is known', () => {
    const [mail, papers] = [
      { folder: 'Mailbox', id: 'me' },
      { folder: 'SharePoint lists/Papers', id: 'lists:s1' },
    ];
    expect(withReread([mail, papers], { folder: papers.folder })).toEqual([mail, papers]);
    expect(withReread([mail], { ...mail, id: 'other' })).toEqual([{ ...mail, id: 'other' }]);
  });

  it('are none in a list that is damaged itself', async () => {
    for (const text of ['', '{}', '[1, null, {"folder": 2}]']) expect(await createRereadStore(createFilesFake({ texts: { [LIST]: text } }), 'kb').load()).toEqual(ok([]));
  });
});
