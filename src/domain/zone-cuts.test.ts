import { describe, expect, it } from 'bun:test';
import { renderDayNote } from './chat-document.ts';
import { emptyChatsState, parseChatsState } from './chat-state.ts';
import { cutsFor, filedDay, parseCuts } from './zone-cuts.ts';

const NEW_YORK = 'America/New_York';
const SHANGHAI = 'Asia/Shanghai';

describe('the changes of the zone of notes', () => {
  it('none is made while the zone stays, also after an earlier change', () => {
    const changed = [{ zone: NEW_YORK, from: '2026-12-22' }];

    expect(cutsFor([], 'UTC', 'UTC', ['2026-12-21'])).toStrictEqual([]);
    expect(cutsFor(changed, 'UTC', NEW_YORK, ['2026-12-25'])).toBe(changed);
  });

  it('a new zone starts on the day after the last note, whatever the order of the notes, over the end of a month', () => {
    expect(cutsFor([], 'UTC', NEW_YORK, ['2026-12-31', '2026-12-20'])).toStrictEqual([{ zone: NEW_YORK, from: '2027-01-01' }]);
  });

  it('going back to the first zone is a change too', () => {
    const changed = [{ zone: NEW_YORK, from: '2026-12-22' }];

    expect(cutsFor(changed, 'UTC', 'UTC', ['2026-12-25'])).toStrictEqual([...changed, { zone: 'UTC', from: '2026-12-26' }]);
  });

  it('with no note yet, or only one of a message with no time, the new zone holds for every day', () => {
    expect(cutsFor([], 'UTC', NEW_YORK, [])).toStrictEqual([{ zone: NEW_YORK, from: '' }]);
    expect(cutsFor([], 'UTC', NEW_YORK, ['0000-00-00'])).toStrictEqual([{ zone: NEW_YORK, from: '' }]);
  });

  it('only whole changes are read back', () => {
    const cut = { zone: NEW_YORK, from: '2026-12-22' };

    expect(parseCuts([cut, { zone: NEW_YORK }, { from: '2026-12-22' }, null, 'x'])).toStrictEqual([cut]);
    expect(parseCuts({ 0: cut })).toStrictEqual([]);
  });
});

describe('the day a moment is filed under', () => {
  it('is the day of the first zone while there is no change', () => {
    expect(filedDay('2026-12-21T18:00:00Z', SHANGHAI, [])).toBe('2026-12-22');
  });

  it('stays what it was before a change, and is counted in the new zone after it', () => {
    const west = [{ zone: NEW_YORK, from: '2026-12-22' }];
    const east = [{ zone: SHANGHAI, from: '2026-12-22' }];

    expect(['2026-12-21T23:00:00Z', '2026-12-22T02:00:00Z', '2026-12-23T02:00:00Z', '2026-12-23T18:00:00Z'].map((at) => filedDay(at, 'UTC', west))).toEqual([
      '2026-12-21',
      '2026-12-22',
      '2026-12-22',
      '2026-12-23',
    ]);
    expect(['2026-12-21T23:00:00Z', '2026-12-22T02:00:00Z', '2026-12-22T18:00:00Z'].map((at) => filedDay(at, 'UTC', east))).toEqual(['2026-12-21', '2026-12-22', '2026-12-23']);
  });
});

describe('a chat after a change of the zone', () => {
  it('keeps its zone and its changes in its state', () => {
    const cuts = [{ zone: NEW_YORK, from: '2026-12-22' }];
    const chat = { name: 'Offsite', folder: 'offsite', kind: 'group', lastMessageAt: '', cuts, days: {} };
    const parsed = parseChatsState({ ...emptyChatsState(), zone: 'UTC', chats: { one: chat, two: { ...chat, cuts: [] } } });

    expect(parsed.ok && parsed.value.zone).toBe('UTC');
    expect(parsed.ok && parsed.value.chats['one']?.cuts).toEqual(cuts);
    expect(parsed.ok && Object.keys(parsed.value.chats['two'] ?? {})).not.toContain('cuts');
  });

  it('gives the day of a message that is of the day beside its note, and only its hour for each other one', () => {
    const noted = (sent: string): { readonly message: Parameters<typeof renderDayNote>[0]['messages'][number]['message']; readonly pictures: []; readonly files: [] } => ({
      message: { id: sent, author: 'Jane Doe', sent, text: 'Hello', files: [], pictures: 0, webUrl: '' },
      pictures: [],
      files: [],
    });
    const note = renderDayNote({
      chat: 'Offsite',
      kind: 'group',
      members: [],
      day: '2026-12-22',
      zone: NEW_YORK,
      messages: [noted('2026-12-22T02:00:00Z'), noted('2026-12-22T15:00:00Z')],
      syncedAt: '2026-12-23T00:00:00Z',
    });

    expect(note.split('\n').filter((line) => line.startsWith('### '))).toEqual(['### 2026-12-21 21:00 · Jane Doe', '### 10:00 · Jane Doe']);
  });
});
