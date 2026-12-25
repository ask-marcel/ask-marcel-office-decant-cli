import { describe, expect, it } from 'bun:test';
import { problemLines } from './problem-row.ts';
import { readableReason, renderReportRun } from './report.ts';

const HELD = 'its earlier version would not move to _archive/: write-failed: ';
const OPEN = 'The file is probably open in another program: close it, and a later run brings the new version';
const OPEN_OR_NO_RIGHT = 'The file is open in another program, or you have no right to write there: close it or get the right, and a later run brings the new version';

describe('the reason of a file that the disk holds', () => {
  it.each([
    ['EBUSY', OPEN],
    ['EPERM', OPEN_OR_NO_RIGHT],
    ['EACCES', OPEN_OR_NO_RIGHT],
  ])('says what to do after the words for the maintainer, for %s', (code, advice) => {
    expect(readableReason(`${HELD}${code}`)).toBe(`${HELD}${code}. ${advice}`);
  });

  it('says it for the file of a meeting, whose reason has the whole message of the disk', () => {
    const reason = "the file could not be kept: EBUSY: resource busy or locked, rename 'a' -> 'b'";

    expect(readableReason(reason)).toBe(`${reason}. ${OPEN}`);
  });

  it.each(['', 'the pictures could not be saved: '])('says it for a write that no move came before: "%s"', (before) => {
    const reason = `${before}write-failed: EBUSY: resource busy or locked, rename 'a' -> 'b'`;

    expect(readableReason(reason)).toBe(`${reason}. ${OPEN}`);
  });

  it.each([
    'write-failed: EBUSY (since 2026-10-14)',
    `${HELD}ENOSPC`,
    'its earlier version would not move to _archive/: write-failed',
    `${HELD}EPERM (the path has 270 characters, and Windows accepts at most 259)`,
    'the file could not be kept: transient: EBUSY',
    'the text could not be read: EBUSY: resource busy or locked',
  ])('stays as it is for another cause: %s', (reason) => {
    expect(readableReason(reason)).toBe(reason);
  });

  it('has the same words in the report and in the problem file', () => {
    const run = { source: 'Contoso', at: '2026-07-20T09:00:00Z', counts: '', skipped: [], failed: [{ path: 'Plan.docx', reason: `${HELD}EBUSY` }], givenUp: [], archived: [] };
    const [line] = problemLines(run.at, [{ kind: 'site', source: 'Contoso', notes: run }]);

    expect(renderReportRun(run)).toContain(`- Plan.docx: ${HELD}EBUSY. ${OPEN}`);
    expect(JSON.parse(line ?? '{}').message).toBe(`${HELD}EBUSY. ${OPEN}`);
  });
});
