import { describe, expect, it } from 'bun:test';
import { ASKED_SOURCES } from '../test-helpers/ask-again-sources.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { isCategoryFolder, kindOfFolder, recordedId, restartOf, savedAt } from './source-states.ts';

const STATE = '/.sync-state.json';

// The state that a run of each kind of source left, by its folder in the copy.
const saved = async ({ run }: (typeof ASKED_SOURCES)[number]): Promise<{ readonly folder: string; readonly text: string }> => {
  const files = createFilesFake();
  await run({ files, now: '2026-09-10T06:00:00Z', refused: false, first: true });
  const [path = '', text = ''] = [...files.written].find(([one]) => one.endsWith(STATE)) ?? [];
  return { folder: path.slice('kb/'.length, -STATE.length), text };
};

// What names a source and says what is read of it.
const headOf = (text: string): Readonly<Record<string, unknown>> =>
  Object.fromEntries(Object.entries(JSON.parse(text)).filter(([key]) => ['version', 'source', 'plan', 'notebook', 'follow'].includes(key)));

describe('the state of', () => {
  for (const source of ASKED_SOURCES) {
    it(`${source.name} that was cut off still says where the source starts again, and holds no record`, async () => {
      const { folder, text } = await saved(source);
      const cut = text.slice(0, Math.floor(text.length * 0.9));
      const restart = restartOf(folder, cut);
      const state = restart?.state ?? '{}';

      expect([text, cut, state].map((one) => recordedId(one) !== undefined)).toEqual([true, false, true]);
      expect(headOf(state)).toEqual(headOf(text));
      expect(headOf(text)['source']).toEqual({ ...restart?.source });
      expect(JSON.parse(state).lastRun).toBe('');
      expect(state).not.toContain('2026-09');
    });
  }

  it('a source that stands alone is known by its folder when nothing of its state is left', () => {
    expect(['Mailbox', 'Calendar', 'People'].map((folder) => restartOf(folder, '')?.source)).toEqual([
      { kind: 'mailbox', id: 'me', name: 'Mailbox' },
      { kind: 'calendar', id: 'calendar', name: 'Calendar' },
      { kind: 'people', id: 'people', name: 'People' },
    ]);
  });

  it('the chats that does not say any more which were followed is nothing to start from', () => {
    expect(restartOf('Chats', '')).toBeUndefined();
    expect(restartOf('Chats', '{\n  "follow": [\n    "a",\n    "b')).toBeUndefined();
    expect(restartOf('Chats', '{\n  "follow": [\n    "a",\n    "b"\n  ],\n  "ch')?.state).toContain('"b"');
  });

  it('a source among others is nothing to start from without its name, its kind, or what else is needed to read it', () => {
    const head = (kind: string, more = ''): string => `{\n  "version": 1,\n  "source": {\n    "kind": "${kind}",\n    "id": "s1",\n    "name": "Leads"\n  },\n${more}  "ta`;
    expect(restartOf('Teams/Leads', head('team'))?.source).toEqual({ kind: 'team', id: 's1', name: 'Leads' });
    expect(restartOf('Teams/Leads', head('site'))).toBeUndefined();
    expect(restartOf('Teams/Leads', '{\n  "version": 1,\n  "source": {\n    "kind": "team",\n    "id": "s1"')).toBeUndefined();
    expect(restartOf('Teams/Leads', '{\n  "source": {\n    "kind": "team",\n    "id": "",\n    "name": "Leads"\n  },')).toBeUndefined();
    expect(restartOf('Planner/Leads', head('plan'))).toBeUndefined();
    expect(restartOf('Planner/Leads', head('plan', '  "plan": {\n    "id": "s1",\n    "title": "Leads"\n  },\n'))).toBeUndefined();
    expect(restartOf('OneNote/Leads', head('notebook'))).toBeUndefined();
    expect(restartOf('OneNote/Leads', head('notebook', '  "notebook": {\n    "id": "s1",\n    "name": "Leads",\n    "webUrl": "https://example.com/n"\n  },\n'))?.state).toContain(
      'example.com/n'
    );
    expect(restartOf('Elsewhere/Leads', head('team'))).toBeUndefined();
  });
});

describe('a folder of the copy', () => {
  it('says the kind of its source', () => {
    const folders = [
      'Mailbox',
      'Calendar',
      'Chats',
      'People',
      'SharePoint sites/a',
      'Loop workspaces/a',
      'OneDrive/a',
      'Group inboxes/a',
      'To Do/a',
      'Teams/a',
      'OneNote/a',
      'SharePoint lists/a',
      'Planner/a',
    ];
    expect(folders.map(kindOfFolder)).toEqual(['mailbox', 'calendar', 'chats', 'people', 'site', 'site', 'site', 'group', 'todo', 'team', 'notebook', 'lists', 'plan']);
    expect(['_archive', '_archive/2026-09-10', 'Teams', 'My own/a'].map(kindOfFolder)).toEqual([undefined, undefined, undefined, undefined]);
    expect(['Teams', 'OneDrive', 'Mailbox', '_archive'].map(isCategoryFolder)).toEqual([true, true, false, false]);
  });

  it('holds a damaged state when its text is empty or is no state, and not when it is of another version', () => {
    const team = '{"version":1,"source":{"kind":"team","id":"t","name":"Leads"},"channels":{}}';
    expect([team, team.replace('1', '9'), team.replace('team', 'lists')].map(recordedId)).toEqual(['t', 't', 'lists:t']);
    expect(['', '{}', '{"source":{"kind":"team"}}', '\u0000\u0000'].map(recordedId)).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe('a record of a source that a run has saved', () => {
  it('has the time of that run, and one that starts again or cannot be used has none', () => {
    const record = '{"version":1,"source":{"kind":"team","id":"t","name":"Leads"},"lastRun":"2026-09-10T10:00:00Z","channels":{}}';
    const without = [record.replace('2026-09-10T10:00:00Z', ''), record.replace(/"lastRun":"[^"]*",/, ''), record.slice(0, -5), ''];
    expect([record, ...without].map(savedAt)).toEqual(['2026-09-10T10:00:00Z', undefined, undefined, undefined, undefined]);
  });
});
