import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import type { SourceRun } from '../use-cases/sync-site.ts';
import { exitCodeOf, exitCodeOfGet } from './exit-code.ts';

const source = (failed: number): SourceRun => ({
  id: 'site!contoso',
  kind: 'site',
  source: 'Espace Contoso',
  summary: { converted: 4, moved: 0, archived: 0, skipped: 0, failed, queued: 0 },
  notes: { skipped: [], failed: [], givenUp: [], archived: [] },
});

// A script that runs ask-marcel-office-sync (a backup, a commit of the knowledge base) goes on after a run that
// finished, with or without failed items, and stops after one that did not finish.
describe('telling a script how the run ended', () => {
  it('a run that finished exits 0, one that finished with failed items exits 3, and one that stopped exits 1', () => {
    expect(exitCodeOf(ok([source(0), source(0)]))).toBe(0);
    expect(exitCodeOf(ok([]))).toBe(0);
    expect(exitCodeOf(ok([source(0), source(2)]))).toBe(3);
    expect(exitCodeOf(err({ step: 'readSince', cause: 'bad-since', message: 'mistyped' }))).toBe(1);
  });

  // ask-marcel-office-sync knows that such a path is wrong before it does any work, as for a mistyped option.
  it('a get of a path inside the export folder, or of a folder, exits 2, and each other failed get exits 1', () => {
    expect(exitCodeOfGet(ok({ path: 'kb/Picked/Local/Plan-1a2b3c4d5e.docx.md' }))).toBe(0);
    expect(exitCodeOfGet(err({ step: 'readFile', cause: 'inside-export-folder', message: 'inside' }))).toBe(2);
    expect(exitCodeOfGet(err({ step: 'readFile', cause: 'folder', message: 'a folder' }))).toBe(2);
    expect(exitCodeOfGet(err({ step: 'readFile', cause: 'not-found', message: 'no file' }))).toBe(1);
  });
});
