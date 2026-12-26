import { describe, expect, it } from 'bun:test';
import type { SourcePruned } from '../domain/prune-summary.ts';
import { ok } from '../domain/result.ts';
import { renderPruneOwnWords } from '../presenter/render-prune.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { showPruned } from './run-prune.ts';

const shownOf = (pruned: number, dryRun: boolean): ReadonlyArray<string> => {
  const prompt = createPromptFake([]);
  const mailbox: SourcePruned = { source: 'Mailbox', pruned, kept: 0, bytes: 10, stuck: 0, lines: [] };
  const view = { line: () => 'line', source: () => 'source', total: () => 'total', ownWords: renderPruneOwnWords };
  showPruned({ prompt, view }, ok([mailbox]), dryRun);
  return prompt.shown;
};

describe('what a prune says of the words of a person', () => {
  it('is that they go with the notes, before and after', () => {
    expect(shownOf(1, true)).toEqual(['source', 'total', 'What you wrote into these notes yourself would be deleted with them, with no copy in _archive/.']);
    expect(shownOf(1, false)).toEqual(['source', 'total', 'What you had written into these notes yourself was deleted with them, with no copy in _archive/.']);
  });

  it('is nothing when it deleted no note', () => {
    expect(shownOf(0, false)).toEqual(['source', 'total']);
  });
});
