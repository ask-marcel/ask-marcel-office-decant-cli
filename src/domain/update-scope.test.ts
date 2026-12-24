import { describe, expect, it } from 'bun:test';
import { inScope, isPartial, isTakenByUpdate, parseSourceKinds } from './update-scope.ts';

describe('the kinds of source an update takes', () => {
  it('kinds are read with commas between them, in their order, and one that is not a kind refuses the whole value', () => {
    expect(parseSourceKinds('mailbox')).toEqual({ ok: true, value: ['mailbox'] });
    expect(parseSourceKinds('chats,team')).toEqual({ ok: true, value: ['chats', 'team'] });
    for (const wrong of ['', 'mail', 'mailbox,', 'mailbox, team', 'mailbox,loop']) {
      expect(parseSourceKinds(wrong)).toEqual({ ok: false, error: { kind: 'bad-kinds' } });
    }
  });

  it('with nothing named, an update takes every kind and is a whole one', () => {
    expect(inScope({}, 'people')).toBe(true);
    expect(isPartial({})).toBe(false);
  });

  it('kinds to take leave out the rest, kinds to skip leave out themselves, and a kind named both ways is left out', () => {
    expect(['mailbox', 'team', 'people'].map((kind) => inScope({ only: ['mailbox', 'team'] }, kind as 'mailbox'))).toEqual([true, true, false]);
    expect(['mailbox', 'people'].map((kind) => inScope({ skip: ['people'] }, kind as 'mailbox'))).toEqual([true, false]);
    expect(['mailbox', 'team'].map((kind) => inScope({ only: ['mailbox', 'team'], skip: ['team'] }, kind as 'mailbox'))).toEqual([true, false]);
    expect(isPartial({ only: ['mailbox'] })).toBe(true);
    expect(isPartial({ skip: ['people'] })).toBe(true);
  });

  it('the people directory is taken only when it is named, as a kind to take or beside the scope, and never when it is skipped', () => {
    expect([isTakenByUpdate({}, 'people'), isTakenByUpdate({ skip: ['chats'] }, 'people'), isTakenByUpdate({}, 'mailbox')]).toEqual([false, false, true]);
    expect([isTakenByUpdate({ only: ['mailbox', 'people'] }, 'people'), isTakenByUpdate({}, 'people', ['people'])]).toEqual([true, true]);
    expect([isTakenByUpdate({ skip: ['people'] }, 'people', ['people']), isTakenByUpdate({ only: ['mailbox'] }, 'people', ['people'])]).toEqual([false, false]);
  });
});
