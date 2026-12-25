import { describe, expect, it } from 'bun:test';
import { withLine } from './place-source.ts';
import type { SourceRun } from './sync-site.ts';

const LINE = 'Another source has the name Tasks.';

const RUN: SourceRun = {
  id: 'l1',
  kind: 'todo',
  source: 'Tasks',
  summary: { converted: 1, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 },
  notes: { skipped: [], failed: [], givenUp: [], archived: [] },
};

describe('a line added to what the report and the screen say of a source', () => {
  it('stands alone when nothing was said of the source before', () => {
    const run = withLine(RUN, LINE);

    expect(run.notes.putAside).toBe(LINE);
    expect(run.remark).toBe(LINE);
  });

  it('comes before what was said already, as a paragraph of its own in the report and a line of its own on the screen', () => {
    const run = withLine({ ...RUN, notes: { ...RUN.notes, putAside: 'Old notes were put aside.' }, remark: 'One list is new.' }, LINE);

    expect(run.notes.putAside).toBe(`${LINE}\n\nOld notes were put aside.`);
    expect(run.remark).toBe(`${LINE}\nOne list is new.`);
  });
});
