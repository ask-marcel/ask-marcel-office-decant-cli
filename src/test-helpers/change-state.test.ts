import { describe, expect, it } from 'bun:test';
import { withCursorFiles } from '../use-cases/cursor-files.ts';
import { changeState } from './change-state.ts';
import { createFilesFake } from './files-fake.ts';

const STATE = 'kb/Mailbox/.sync-state.json';

describe('a state that a test changes', () => {
  it('keeps the time of its last run and its cursor', async () => {
    const files = createFilesFake();
    await withCursorFiles(files).writeText(STATE, JSON.stringify({ version: 1, lastRun: '2026-12-20', deltaLink: 'next', mark: true }));
    await changeState(files, STATE, (text) => text.replace('"mark": true', '"mark": false'));

    const state = await withCursorFiles(files).readText(STATE);
    expect(state.ok && JSON.parse(state.value)).toMatchObject({ lastRun: '2026-12-20', deltaLink: 'next', mark: false });
  });
});
