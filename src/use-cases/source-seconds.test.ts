import { describe, expect, it } from 'bun:test';
import { pickerView } from '../composition/picker-view.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import type { StepError } from './ports/step-error.ts';
import { createSourceSeconds } from './source-seconds.ts';
import type { SourceRun } from './sync-site.ts';

const source = (kind: SourceRun['kind'], name: string): Result<SourceRun, StepError> =>
  ok({
    id: name,
    kind,
    source: name,
    summary: { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 },
    notes: { skipped: [], failed: [], givenUp: [], archived: [] },
  });

// A clock that moves only when a source takes its time, in milliseconds.
const stopwatch = (): { readonly now: () => number; readonly pass: (ms: number) => void } => {
  let at = 1_000;
  return {
    now: () => at,
    pass: (ms) => {
      at += ms;
    },
  };
};

describe('how long each source of a run took', () => {
  it('each source is named after the run with its seconds and its kind, in the order they ran, and its own answer is handed on as it was', async () => {
    const watch = stopwatch();
    const prompt = createPromptFake();
    const seconds = createSourceSeconds({ now: watch.now, prompt, view: pickerView });
    const syncMailbox = seconds.timed('mailbox', async (input: { readonly dryRun: boolean }) => {
      watch.pass(input.dryRun ? 0 : 74_260);
      return source('mailbox', 'Mailbox');
    });
    const syncSite = seconds.timed('site', async () => {
      watch.pass(1_000);
      return source('site', 'Espace Contoso');
    });

    const mailbox = await syncMailbox({ dryRun: false });
    await syncSite({});
    expect(prompt.shown).toStrictEqual([]);
    seconds.show();

    expect(mailbox).toEqual(source('mailbox', 'Mailbox'));
    expect(prompt.shown).toEqual(['seconds: 74.3 mailbox Mailbox', 'seconds: 1.0 site Espace Contoso']);
  });

  it('a source that failed is named by its kind alone, since a failure carries no name, and it is handed on', async () => {
    const watch = stopwatch();
    const prompt = createPromptFake();
    const seconds = createSourceSeconds({ now: watch.now, prompt, view: pickerView });
    const failure = err({ step: 'chats', cause: 'transient', message: 'Graph is busy' });
    const syncChats = seconds.timed('chats', async () => {
      watch.pass(2_500);
      return failure;
    });

    expect(await syncChats({})).toEqual(failure);
    seconds.show();

    expect(prompt.shown).toEqual(['seconds: 2.5 chats']);
  });

  it('a run of no source shows nothing, and a second run does not repeat the first', async () => {
    const prompt = createPromptFake();
    const seconds = createSourceSeconds({ now: () => 0, prompt, view: pickerView });

    seconds.show();
    expect(prompt.shown).toStrictEqual([]);
    await seconds.timed('people', async () => source('people', 'People'))({});
    seconds.show();
    seconds.show();

    expect(prompt.shown).toEqual(['seconds: 0.0 people People']);
  });
});
