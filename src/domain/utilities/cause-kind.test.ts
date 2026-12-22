import { describe, expect, it } from 'bun:test';
import { causeKind } from './cause-kind.ts';

describe('what a log line says of a failure', () => {
  it('the kind of a failure is kept and its message, which can hold a path, is not', () => {
    expect(causeKind('write-failed: cannot write kb/Mailbox/Jane Doe.md:\ndisk full')).toBe('write-failed');
  });

  it('a reason that is a kind already is kept as it is', () => {
    expect(causeKind('unsupported-type')).toBe('unsupported-type');
  });
});
