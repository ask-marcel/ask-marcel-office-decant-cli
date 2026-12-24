import { describe, expect, it } from 'bun:test';
import { NOTHING_SEEN } from '../domain/new-sources.ts';
import type { NewSources } from '../domain/new-sources.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createReportNew } from './write-global-report.ts';

const REPORT = 'kb/_sync-report.md';
const FAIR: NewSources = { ...NOTHING_SEEN, lookedAt: 'later', new: [{ kind: 'library', id: 'd9', name: 'Fair', firstSeen: '' }] };

const reported = async (seed: FilesFakeSeed, sources = FAIR): Promise<{ readonly text: string | undefined; readonly writes: number; readonly logged: unknown }> => {
  const [files, logger] = [createFilesFake(seed), createLoggerFake()];
  await createReportNew({ files, logger, kbRoot: 'kb' })(sources);
  return { text: files.written.get(REPORT), writes: files.writeLog.length, logged: logger.calls };
};

describe('what a look found, in the report of the run before it', () => {
  it('is put in, and a report that says it already is not written again', async () => {
    const { text = '' } = await reported({ texts: { [REPORT]: '# The report\n' } });

    expect(text).toEndWith('\n- Library: Fair\n');
    expect(await reported({ texts: { [REPORT]: text } })).toEqual({ text, writes: 0, logged: [] });
  });

  it('makes no report when there is none', async () => {
    expect(await reported({})).toEqual({ text: undefined, writes: 0, logged: [] });
  });

  it('is only logged when the report cannot be written', async () => {
    expect(await reported({ texts: { [REPORT]: '# The report\n' }, failWritesMatching: REPORT })).toEqual({
      text: '# The report\n',
      writes: 0,
      logged: [{ level: 'warn', event: 'global-report.failed', meta: { cause: 'write-failed' } }],
    });
  });
});
