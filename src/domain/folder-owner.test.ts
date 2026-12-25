import { describe, expect, it } from 'bun:test';
import { isNoteOf, namedIn, foldersOf } from './folder-owner.ts';

const note = (...lines: ReadonlyArray<string>): string => ['---', ...lines, '---', '', '# Title', 'plan_id: body'].join('\n');

// The ids of a site, a web and a library, in the order of bytes in which a library id has them.
const LIBRARY = `b!${Buffer.from('78563412bc9af0de0123456789abcdef21436587a9cbed0ffedcba98765432100000', 'hex').toString('base64url')}`;
const SITE = 'contoso.sharepoint.com,12345678-9ABC-DEF0-0123-456789abcdef,87654321-cba9-0fed-fedc-ba9876543210';

describe('the source that a note is of', () => {
  it('is told by an id of its kind in the head of the note', () => {
    expect(isNoteOf({ kind: 'team', id: 't' }, note('team_id: t'))).toBe(true);
    expect(isNoteOf({ kind: 'team', id: 't' }, note('team_id: other'))).toBe(false);
    expect(isNoteOf({ kind: 'todo', id: 'a=b' }, note('list_id: "a=b"'))).toBe(true);
    expect(isNoteOf({ kind: 'notebook', id: 'n' }, note('title: x', 'notebook_id: n').replaceAll('\n', '\r\n'))).toBe(true);
    expect(isNoteOf({ kind: 'lists', id: 's' }, note('site_id: s'))).toBe(true);
    expect(isNoteOf({ kind: 'plan', id: 'p' }, note('plan_id: p'))).toBe(true);
    expect(isNoteOf({ kind: 'group', id: 'g' }, note('source: conversation g|c'))).toBe(true);
    expect(isNoteOf({ kind: 'group', id: 'g' }, note('source: conversation h|c'))).toBe(false);
  });

  it('of a library is told by the site that the id of the library holds', () => {
    expect(isNoteOf({ kind: 'site', id: SITE }, note(`drive_id: ${LIBRARY}`))).toBe(true);
    expect(isNoteOf({ kind: 'site', id: SITE.replace('fedc', 'fedd') }, note(`drive_id: ${LIBRARY}`))).toBe(false);
  });

  it('of a library is unknown when the id of the site has another form', () => {
    const [host, web, page] = SITE.split(',');
    for (const id of ['root', host ?? '', `${host}:/sites/papers`, `${host},${web}`, `${host},${page}`])
      expect(isNoteOf({ kind: 'site', id }, note(`drive_id: ${LIBRARY}`))).toBeUndefined();
  });

  it('is unknown when the note does not say it', () => {
    for (const text of ['', 'plan_id: p', note('plan: Move'), '---\nplan_id: p', note('plan_id: "p')]) expect(isNoteOf({ kind: 'plan', id: 'p' }, text)).toBeUndefined();
    for (const drive of ['b!c2hvcnQ', LIBRARY.slice(2)]) expect(isNoteOf({ kind: 'site', id: SITE }, note(`drive_id: ${drive}`))).toBeUndefined();
    expect(isNoteOf({ kind: 'site', id: SITE }, note('site: Papers'))).toBeUndefined();
    expect(isNoteOf({ kind: 'mailbox', id: 'me' }, note('source: conversation me|c'))).toBeUndefined();
  });
});

describe('the folder of a source', () => {
  it('is in the one of its kind, by its name', () => {
    expect(foldersOf({ kind: 'team', id: 't', name: 'Leads' })).toEqual({ plain: 'Teams/Leads', suffixed: 'Teams/Leads-e3b98a4d' });
    expect(foldersOf({ kind: 'plan', id: 'p', name: 'Q1: move' }).plain).toStartWith('Planner/Q1');
  });

  it('names the source by its record, whole or cut', () => {
    const state = JSON.stringify({ version: 1, source: { kind: 'team', id: 't', name: 'Leads' }, channels: {} }, undefined, 2);
    expect([state, state.slice(0, -4)].map((text) => namedIn('Teams/Leads', text))).toEqual(['t', 't']);
    // Written in one line by another program.
    expect(namedIn('Teams/Leads', JSON.stringify(JSON.parse(state)))).toBe('t');
    expect(namedIn('Teams/Leads', '')).toBeUndefined();
  });
});
