import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { inScratchRepo, SCRATCH_REPO_MS, SCRIPTS } from './scratch-repo';

// Two of the discipline tripwires that check-disciplines.sh runs: rule 27 (personal data never in a
// query string or a log message) and rule 29 (a deadline on every outbound call).

const PII = join(SCRIPTS, 'check-pii-channels.sh');
const DEADLINES = join(SCRIPTS, 'check-io-deadlines.sh');

describe('personal data guard', () => {
  it(
    "a log message that carries a person's email fails",
    () => {
      inScratchRepo((repo) => {
        repo.write('src/use-cases/notify.ts', 'export const notify = (user) => logger.info(`sent to ${user.email}`);\n');
        const ran = repo.run(['bash', PII, '--all']);
        expect(ran.code).toBe(1);
        expect(ran.err).toContain('src/use-cases/notify.ts');
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'a log message that carries an opaque id passes',
    () => {
      inScratchRepo((repo) => {
        repo.write('src/use-cases/notify.ts', 'export const notify = (user) => logger.info(`sent to ${user.id}`);\n');
        expect(repo.run(['bash', PII, '--all']).code).toBe(0);
      });
    },
    SCRATCH_REPO_MS
  );
});

describe('outbound deadline guard', () => {
  it(
    'an adapter fetch with no deadline fails and names the line',
    () => {
      inScratchRepo((repo) => {
        repo.write('src/infra/feed.ts', 'export const read = (url) =>\n  fetch(url);\n');
        const ran = repo.run(['bash', DEADLINES, '--all']);
        expect(ran.code).toBe(1);
        expect(ran.err).toContain('src/infra/feed.ts:2');
      });
    },
    SCRATCH_REPO_MS
  );

  it(
    'an adapter fetch with a timeout passes',
    () => {
      inScratchRepo((repo) => {
        repo.write('src/infra/feed.ts', 'export const read = (url) =>\n  fetch(url, { signal: AbortSignal.timeout(5000) });\n');
        expect(repo.run(['bash', DEADLINES, '--all']).code).toBe(0);
      });
    },
    SCRATCH_REPO_MS
  );
});
