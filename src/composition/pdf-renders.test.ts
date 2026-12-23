import { describe, expect, it } from 'bun:test';
import { ok } from '../domain/result.ts';
import type { MarcelCommand } from '../infra/drive-reader-marcel.ts';
import { withPdfRenders } from './pdf-renders.ts';

const recording = (seen: unknown[]): MarcelCommand => ({
  execute: async (graph) => {
    seen.push(graph);
    return ok({ base64: 'JVBERi0=' });
  },
});

describe('the PDF renders that version 3.0 moved to the write package', () => {
  it('a deck attached to a mail or a group post is rendered on the write graph, whatever graph the reader passes', async () => {
    const seen: unknown[] = [];
    const registry = withPdfRenders({}, { 'convert-mail-attachment-to-pdf': recording(seen), 'convert-group-post-attachment-to-pdf': recording(seen) }, 'write graph');

    await registry['convert-mail-attachment-to-pdf']?.execute('read graph', { messageId: 'AAMk-1', attachmentId: 'AAMk-1-a' });
    await registry['convert-group-post-attachment-to-pdf']?.execute('read graph', { groupId: 'g-1', threadId: 't-1', postId: 'p-1', attachmentId: 'a-1' });

    expect(seen).toEqual(['write graph', 'write graph']);
  });

  it('no other write command reaches ask-marcel-office-sync, and a render the write package lacks stays unknown', () => {
    const read = { 'list-drives': recording([]) };

    const registry = withPdfRenders(read, { 'convert-mail-attachment-to-pdf': recording([]), 'create-mail-draft': recording([]) }, 'write graph');

    expect(Object.keys(registry).sort((a, b) => a.localeCompare(b))).toEqual(['convert-mail-attachment-to-pdf', 'list-drives']);
  });
});
