import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { withFolders } from '../test-helpers/whole-copy-world.ts';
import type { Files, FilesError } from './ports/files.ts';
import { createChosenStore } from './chosen-store.ts';
import type { ChosenStore } from './chosen-store.ts';
import { createRenewStates, withRenewed } from './renew-states.ts';
import type { RenewStates } from './renew-states.ts';
import { createRepairs } from './repairs.ts';
import { createRereadStore } from './reread-sources.ts';
import { createRunRefusals } from './run-refusals.ts';

const TEAM = 'kb/Teams/Leads/.sync-state.json';
const CUT = '{\n  "version": 1,\n  "source": {\n    "kind": "team",\n    "id": "t",\n    "name": "Leads"\n  },\n  "lastRun": "2026-09-10T10:00:00Z",\n  "chan';

const holding = (texts: Readonly<Record<string, string>>, seed: FilesFakeSeed = {}): FilesFake => withFolders(createFilesFake({ ...seed, texts }));

const renewing = (
  files: FilesFake,
  chosen: ChosenStore = createChosenStore(files, 'kb')
): { readonly renew: RenewStates['renew']; readonly repairs: ReturnType<typeof createRepairs> } => {
  const repairs = createRepairs();
  return {
    renew: createRenewStates({
      files,
      clock: createClockFake('2026-09-11T10:00:00Z'),
      kbRoot: 'kb',
      chosen,
      repairs,
      rereads: createRereadStore(files, 'kb'),
      refusals: createRunRefusals(),
    }).renew,
    repairs,
  };
};

const copiesIn = (files: FilesFake): ReadonlyArray<string> => [...files.binary].map(([path, bytes]) => `${path}: ${new TextDecoder().decode(bytes)}`);

describe('a damaged state', () => {
  it('is copied aside, and one without a record takes its place, with the channels by their folders still to be read', async () => {
    const files = holding({ [TEAM]: CUT, 'kb/Teams/Leads/General/_index.md': '' });
    const done = await renewing(files).renew();

    expect(done).toMatchObject({ ok: true, value: [{ id: 't', source: { kind: 'team', id: 't', name: 'Leads' } }] });
    expect(done.ok && done.value[0]?.line).toBe(
      'The record of what was copied from Leads was damaged. It is kept in _archive/2026-09-11/Teams/Leads/.sync-state.json, and everything of this source is read again. ' +
        'A note that a prune deleted can come back, and a note of something deleted at the source since then stays. If a channel is missing afterwards, choose it again.'
    );
    expect(copiesIn(files)).toEqual([`kb/_archive/2026-09-11/Teams/Leads/.sync-state.json: ${CUT}`]);
    expect(JSON.parse(files.written.get(TEAM) ?? '')).toMatchObject({ source: { id: 't' }, lastRun: '', channels: {} });
    expect(JSON.parse(files.written.get('kb/.chosen-sources.json') ?? '{}').sources).toEqual([{ kind: 'team', id: 't', name: 'Leads', wanted: ['General'] }]);
  });

  it('of a team without a folder asks for all its channels', async () => {
    const files = holding({ [TEAM]: CUT });
    await renewing(files).renew();
    expect(JSON.parse(files.written.get('kb/.chosen-sources.json') ?? '{}').sources).toEqual([{ kind: 'team', id: 't', name: 'Leads' }]);
  });

  it('stays where it is, and stops the run, while no copy of it can be made', async () => {
    const files = holding({ [TEAM]: CUT }, { failByteWritesMatching: '_archive' });
    expect(await renewing(files).renew()).toMatchObject({ ok: false, error: { step: 'renewState', cause: 'write-failed' } });
    expect(files.written.get(TEAM)).toBe(CUT);
  });

  it('stays where it is while what was chosen cannot be kept', async () => {
    const files = holding({ [TEAM]: CUT });
    const refusal = err({ step: 'chosen', cause: 'read-failed', message: 'locked' });
    expect(await renewing(files, { load: async () => refusal, save: async () => ok(undefined) }).renew()).toEqual(refusal);
    expect(await renewing(files, { load: async () => ok({ sources: [], asked: [] }), save: async () => refusal }).renew()).toEqual(refusal);
    expect([files.written.get(TEAM), files.binary.size]).toEqual([CUT, 0]);
  });

  it('that does not say what it is the record of is copied aside one time, and its place stays empty', async () => {
    const files = holding({ [TEAM]: '{\n  "version": 1,\n  "sou' });
    expect(await renewing(files).renew()).toEqual(ok([]));
    expect(await renewing(files).renew()).toEqual(ok([]));
    expect([files.written.get(TEAM), copiesIn(files)]).toEqual(['', ['kb/_archive/2026-09-11/Teams/Leads/.sync-state.json: {\n  "version": 1,\n  "sou']]);
  });

  it('is not said to be renewed when the new one does not write', async () => {
    const files = holding({ 'kb/Mailbox/.sync-state.json': '{' }, { failWritesMatching: 'Mailbox/.sync-state.json' });
    expect(await renewing(files).renew()).toEqual(ok([]));
    expect(files.written.get('kb/Mailbox/.sync-state.json')).toBe('{');
  });

  it('is only one that is a state of the copy: no whole one, none in the archive, and none of a person', async () => {
    const [whole, others] = [CUT.replace('  "chan', '  "channels": {}\n}'), { 'kb/_archive/2026-09-01/Mailbox/.sync-state.json': '{', 'kb/Mine/.sync-state.json': '{' }];
    const files = holding({ [TEAM]: whole, ...others });
    expect(await renewing(files).renew()).toEqual(ok([]));
    expect([files.writeLog, files.binary.size]).toEqual([[], 0]);
  });
});

// A sync that reads such a record a moment later would start from nothing, and the damaged one has no copy yet.
describe('a record that the disk refuses while damaged ones are looked for', () => {
  const LOCKED: FilesError = { kind: 'read-failed', path: 'refused', message: 'locked' };
  const looking = (disk: FilesFake, over: Partial<Files>): { readonly renew: RenewStates['renew']; readonly files: Files } => {
    const refusals = createRunRefusals();
    const files = refusals.over({ ...disk, ...over });
    const [chosen, rereads] = [createChosenStore(files, 'kb'), createRereadStore(files, 'kb')];
    return { files, renew: createRenewStates({ files, clock: createClockFake(), kbRoot: 'kb', chosen, repairs: createRepairs(), rereads, refusals }).renew };
  };
  // The first look at this path is refused.
  const once = (asked: string): ((path: string) => boolean) => {
    let isAsked = false;
    return (path) => {
      const isRefused = path === asked && !isAsked;
      isAsked ||= isRefused;
      return isRefused;
    };
  };

  it('stays refused till the end of the run, and the next run looks at it again', async () => {
    const mailbox = 'kb/Mailbox/.sync-state.json';
    const disk = holding({ [TEAM]: CUT, [mailbox]: '{"source":{"kind":"mailbox","id":"me","name":"Mailbox"}}' });
    const isRefused = once(TEAM);
    const { renew, files } = looking(disk, { readText: async (path) => (isRefused(path) ? err(LOCKED) : disk.readText(path)) });

    expect(await renew()).toEqual(ok([]));
    expect([await files.readText(TEAM), (await files.readText(mailbox)).ok, disk.written.get(TEAM)]).toEqual([err(LOCKED), true, CUT]);
    expect(await renew()).toMatchObject({ ok: true, value: [{ id: 't' }] });
    expect((await files.readText(TEAM)).ok).toBe(true);
  });

  it('stays refused with each record of a kind whose folder is not listed', async () => {
    const disk = holding({ [TEAM]: CUT, 'kb/Teams/Leads/note.md': 'text' });
    const isRefused = once('kb/Teams');
    const { renew, files } = looking(disk, { listDirectoryNames: async (path) => (isRefused(path) ? err(LOCKED) : disk.listDirectoryNames(path)) });

    expect(await renew()).toEqual(ok([]));
    expect([await files.readText(TEAM), (await files.readText('kb/Teams/Leads/note.md')).ok]).toEqual([err(LOCKED), true]);
  });

  it('is left as it is when the file beside it is the one that is refused', async () => {
    const disk = holding({ [TEAM]: '{' });
    const isRefused = once('kb/Teams/Leads/.sync-cursor.json');
    const { renew, files } = looking(disk, { readText: async (path) => (isRefused(path) ? err(LOCKED) : disk.readText(path)) });

    expect(await renew()).toEqual(ok([]));
    expect([await files.readText(TEAM), disk.written.get(TEAM), disk.binary.size]).toEqual([err(LOCKED), '{', 0]);
  });

  it('stops the run when the list of the copy, or of the channels of a damaged team, is refused', async () => {
    for (const asked of ['kb', 'kb/Teams/Leads']) {
      const disk = holding({ [TEAM]: CUT });
      const isRefused = once(asked);
      const { renew } = looking(disk, { listDirectoryNames: async (path) => (isRefused(path) ? err(LOCKED) : disk.listDirectoryNames(path)) });

      expect(await renew()).toMatchObject({ ok: false, error: { step: 'listFolder', cause: 'read-failed' } });
      expect(disk.written.get(TEAM)).toBe(CUT);
    }
  });
});

describe('the words of a person', () => {
  const named = async (state: string): Promise<ReadonlyArray<boolean>> => {
    const { renew, repairs } = renewing(holding({ [TEAM]: state }));
    await renew();
    repairs.restart();
    return ['Leads/General/Launch.md', 'Leads/General/_index.md', 'Leads/General/Plan.pdf', 'Leads 2/General/Launch.md'].map((path) => repairs.isNamed(`kb/Teams/${path}`));
  };

  it('are looked for in each note of a source that is read whole again, and of no other', async () => {
    const whole = CUT.replace('  "chan', '  "channels": {}\n}');
    expect(await named(CUT)).toEqual([true, false, false, false]);
    expect(await named(whole)).toEqual([false, false, false, false]);
  });
});

describe('the report', () => {
  const ran = {
    id: 't',
    kind: 'team' as const,
    source: 'Leads',
    summary: { converted: 1, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 },
    notes: { skipped: [], failed: [], givenUp: [], archived: [] },
  };
  const renewed = { id: 't', source: { kind: 'team' as const, id: 't', name: 'Leads' }, line: 'It was damaged.' };

  it('names a renewed source with its run, before what else was put aside, and by itself when it did not run', () => {
    expect(withRenewed([ran], [])).toEqual([ran]);
    expect(withRenewed([ran, { ...ran, id: 'u' }], [renewed])).toEqual([
      { ...ran, notes: { ...ran.notes, putAside: 'It was damaged.' } },
      { ...ran, id: 'u' },
    ]);
    expect(withRenewed([{ ...ran, notes: { ...ran.notes, putAside: '1 note.' } }], [renewed])[0]?.notes.putAside).toBe('It was damaged.\n\n1 note.');
    expect(withRenewed([], [renewed])).toEqual([{ ...ran, summary: { ...ran.summary, converted: 0 }, notes: { ...ran.notes, putAside: 'It was damaged.' } }]);
  });
});
