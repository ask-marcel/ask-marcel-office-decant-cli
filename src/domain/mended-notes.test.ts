import { describe, expect, it } from 'bun:test';
import { parseChatsState, serializeChatsState, emptyChatsState } from './chat-state.ts';
import { emptyGroupState, parseGroupState, serializeGroupState } from './group-state.ts';
import { emptyMailboxState, parseMailboxState, serializeMailboxState } from './mail-state.ts';
import { CARRIED_MENDED, carriedMarkOf, mendedRemark } from './mended-notes.ts';
import { emptySiteState, forgetItem, parseSiteState, recordItem, serializeSiteState } from './site-state.ts';
import type { DriveState } from './site-state.ts';

describe('the line about older files that have their whole text now', () => {
  it('gives the number and the source, and nothing when there was none', () => {
    expect(mendedRemark(0, 'Leads')).toBeUndefined();
    expect(mendedRemark(1, 'Leads')).toBe('1 file of Leads, copied before, lacked a part of its text or could not be read well. It was read again.');
    expect(mendedRemark(12, 'Leads')).toBe('12 files of Leads, copied before, lacked a part of their text or could not be read well. They were read again.');
  });
});

describe('the mark that the carried mails of a source were looked through', () => {
  it('is only true, and comes back from the state of each source', () => {
    expect([true, false, 'true', undefined].map((cutAsked) => carriedMarkOf({ cutAsked }))).toStrictEqual([{ cutAsked: true }, {}, {}, {}]);
    expect([true, false, 'true', undefined].map((carriedMended) => carriedMarkOf({ carriedMended }))).toStrictEqual([{ carriedMended: true }, {}, {}, {}]);
    const states = [
      parseMailboxState(JSON.parse(serializeMailboxState({ ...emptyMailboxState(), ...CARRIED_MENDED }))),
      parseGroupState(JSON.parse(serializeGroupState({ ...emptyGroupState('g1', 'Leads'), ...CARRIED_MENDED }))),
      parseChatsState(JSON.parse(serializeChatsState({ ...emptyChatsState(), ...CARRIED_MENDED }))),
    ];
    expect(states).toMatchObject([{ value: CARRIED_MENDED }, { value: CARRIED_MENDED }, { value: CARRIED_MENDED }]);
  });

  it('comes back for a library, with the documents that lack a part', () => {
    const site = { id: 's1', name: 'Leads', webUrl: 'https://example.com/s' };
    const drive = { name: 'Documents', pending: [], items: {}, retry: {}, lacking: ['i1'], ...CARRIED_MENDED };
    const state = parseSiteState(JSON.parse(serializeSiteState({ ...emptySiteState(site), drives: { d1: drive } })));
    const odd = parseSiteState({ source: site, drives: { d1: { lacking: ['i1', 7, null] }, d2: { lacking: 'i1' } } });

    expect(state).toMatchObject({ value: { drives: { d1: { lacking: ['i1'], carriedMended: true } } } });
    expect(odd.ok ? [odd.value.drives['d1']?.lacking, odd.value.drives['d2']?.lacking] : []).toEqual([['i1'], undefined]);
  });
});

describe('a document of a library that lacks a part', () => {
  it('is taken off the list when it is recorded with a new note, and when it is gone', () => {
    const drive: DriveState = { name: 'Documents', pending: [], items: { i2: { path: 'b.csv', cTag: 'c1', outputs: ['b.csv.md'] } }, retry: {}, lacking: ['i1', 'i2'] };

    expect(recordItem(drive, 'i1', { path: 'a.csv', cTag: 'c1', outputs: ['a.csv.md'] }).lacking).toEqual(['i2']);
    expect(forgetItem(drive, 'i2').lacking).toEqual(['i1']);
  });
});
