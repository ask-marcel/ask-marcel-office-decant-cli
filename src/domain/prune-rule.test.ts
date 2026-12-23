import { describe, expect, it } from 'bun:test';
import { judge, keepKey, limitDay, parseKeepList } from './prune-rule.ts';

const KEEP_NONE = new Set<string>();

describe('the day a prune counts back to', () => {
  it('is the number of days before the day of the run, the way --since-days counts', () => {
    expect(limitDay(7, '2026-12-02')).toBe('2026-11-25');
    expect(limitDay(30, '2026-03-01')).toBe('2026-01-30');
  });
});

describe('what a prune does with one unit', () => {
  const unit = { key: keepKey('mailbox', 'Mailbox', 'a3f9c1e0d2') };

  it('a unit whose age moment is before the limit day is pruned, one on the limit day or after is young', () => {
    expect(judge({ ...unit, age: '2026-11-24T23:59:59Z' }, '2026-11-25', KEEP_NONE)).toEqual({ kind: 'prune', age: '2026-11-24T23:59:59Z' });
    expect(judge({ ...unit, age: '2026-11-25T00:00:00Z' }, '2026-11-25', KEEP_NONE)).toEqual({ kind: 'young' });
  });

  it('an old unit in the keep list stays, with the reason', () => {
    expect(judge({ ...unit, age: '2026-10-01T09:00:00Z' }, '2026-11-25', new Set([unit.key]))).toEqual({ kind: 'keep', reason: 'in the keep list' });
  });

  it('a live unit stays with its reason when its last activity is old, and is young when it is recent', () => {
    expect(judge({ ...unit, live: 'open follow-up flag', activity: '2026-10-01T09:00:00Z' }, '2026-11-25', KEEP_NONE)).toEqual({ kind: 'keep', reason: 'open follow-up flag' });
    expect(judge({ ...unit, live: 'not completed', activity: '2026-12-01T09:00:00Z' }, '2026-11-25', KEEP_NONE)).toEqual({ kind: 'young' });
  });

  it('a unit whose age ask-marcel-office-sync cannot tell stays, with the reason, whatever its last activity', () => {
    expect(judge({ ...unit, unknown: 'state not known' }, '2026-11-25', KEEP_NONE)).toEqual({ kind: 'keep', reason: 'state not known' });
    expect(judge({ ...unit, activity: '2026-12-01T09:00:00Z' }, '2026-11-25', KEEP_NONE)).toEqual({ kind: 'keep', reason: 'date not known' });
  });
});

describe('reading a keep list', () => {
  it('a line split at tabs keeps a source and a key that have spaces', () => {
    const list = parseKeepList('todo\tMy Tasks\tAAMkADg=\npicked\tPicked\tFiles/Espace Contoso/Documents/Plan 2027.docx.md\n');

    expect(list).toEqual({ ok: true, value: new Set([keepKey('todo', 'My Tasks', 'AAMkADg='), keepKey('picked', 'Picked', 'Files/Espace Contoso/Documents/Plan 2027.docx.md')]) });
  });

  it('a line with spaces has the kind first, the key last, and the source between, spaces and all', () => {
    expect(parseKeepList('todo My Tasks AAMkADg=\r\nmailbox Mailbox a3f9c1e0d2')).toEqual({
      ok: true,
      value: new Set([keepKey('todo', 'My Tasks', 'AAMkADg='), keepKey('mailbox', 'Mailbox', 'a3f9c1e0d2')]),
    });
  });

  it('an empty line and a line that starts with # are skipped', () => {
    expect(parseKeepList('# the open follow-ups\n\n   \nmailbox Mailbox a3f9c1e0d2\n')).toEqual({ ok: true, value: new Set([keepKey('mailbox', 'Mailbox', 'a3f9c1e0d2')]) });
  });

  it('a line with fewer than three fields is refused with its number', () => {
    expect(parseKeepList('mailbox Mailbox a3f9c1e0d2\n\nmailbox a3f9c1e0d2\n')).toEqual({ ok: false, error: { kind: 'bad-line', line: 3 } });
    expect(parseKeepList('todo\tMy Tasks\n')).toEqual({ ok: false, error: { kind: 'bad-line', line: 1 } });
  });
});

describe('the cases a keep list and a live unit can also be', () => {
  it('a live unit with no last activity is young', () => {
    expect(judge({ key: 'k', live: 'not completed' }, '2026-11-25', new Set())).toEqual({ kind: 'young' });
  });

  it('a line with more spaces between its words still names its three fields, and a line with spaces after it too', () => {
    expect(parseKeepList('todo   My  Tasks   AAMkADg=   \n')).toEqual({ ok: true, value: new Set(['todo\tMy Tasks\tAAMkADg=']) });
  });

  it('a line with one or two words, or a tab line with an empty field, is refused', () => {
    expect(parseKeepList('mailbox\n')).toEqual({ ok: false, error: { kind: 'bad-line', line: 1 } });
    expect(parseKeepList('todo\t\tAAMkADg=\n')).toEqual({ ok: false, error: { kind: 'bad-line', line: 1 } });
    expect(parseKeepList('todo\tTasks\t\n')).toEqual({ ok: false, error: { kind: 'bad-line', line: 1 } });
  });
});
