import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { SOURCES } from '../test-helpers/thread-sources.ts';

const PLAN = { id: 'a2', name: 'Plan.docx', contentType: '', size: 10, isInline: false };
const NOTES = { id: 'a1', name: 'Notes.txt', contentType: '', size: 10, isInline: false };
const attachments = { m1: [PLAN, NOTES] };

// The Word files that an old copy holds without the file itself stay so, also when the look at what version
// 0.3.0 lost has their thread written again: nobody asked for all of them.
describe('a Word file whose note alone is in an old copy', () => {
  it.each(SOURCES.map((source) => [source.name, source] as const))('of %s stays so when its thread is written again for another file', async (_, source) => {
    const files = createFilesFake();
    await source.run(files, { now: '2026-09-10T10:00:00Z', first: true, busyFor: ['a1'], refused: { attachments } });
    const original = [...files.binary.keys()].find((path) => path.endsWith('/Plan.docx')) ?? '';
    files.binary.delete(original);
    const left = JSON.parse(files.written.get(source.state) ?? '', (_, value: unknown) => (Array.isArray(value) ? value.filter((path) => path !== original) : value));
    files.written.set(source.state, JSON.stringify({ ...left, retry: {}, picturesBrought: undefined }));
    await source.bring(files);

    const ran = await source.run(files, { now: '2026-09-11T10:00:00Z', refused: { attachments } });

    expect(original).toContain('/_attachments/Plan.docx');
    expect([...files.written].find(([path]) => path.endsWith('/Notes.txt.md'))?.[1]).toContain('converted a1');
    expect([ran.calls.includes('attachmentMarkdown:a2'), files.binary.has(original)]).toEqual([false, false]);
  });
});
