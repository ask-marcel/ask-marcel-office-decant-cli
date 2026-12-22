import { afterEach, describe, expect, it } from 'bun:test';
import { createWinstonLogger } from './logger.ts';

const originalWrite = process.stderr.write.bind(process.stderr);
let written: string[] = [];

const captureStderr = (): void => {
  written = [];
  process.stderr.write = (chunk: string): boolean => {
    written.push(chunk);
    return true;
  };
};

const settle = async (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

afterEach(() => {
  process.stderr.write = originalWrite;
});

describe('logging what the sync is doing', () => {
  it('an event logged at each level reaches stderr, leaving stdout for command output', async () => {
    captureStderr();
    const logger = createWinstonLogger('info');

    logger.info('sync.started');
    logger.warn('file.skipped');
    logger.error('file.failed');
    await settle();

    expect(written.join('')).toContain('sync.started');
    expect(written.join('')).toContain('file.skipped');
    expect(written.join('')).toContain('file.failed');
  });

  it('a file name attached to an event is redacted so content never leaks into logs', async () => {
    captureStderr();
    const logger = createWinstonLogger('info');

    logger.info('file.converted', { filename: 'Contrat confidentiel.docx', itemId: '01ABC' });
    await settle();

    expect(written.join('')).not.toContain('Contrat confidentiel.docx');
    expect(written.join('')).toContain('[REDACTED]');
    expect(written.join('')).toContain('01ABC');
  });

  it('the name of a site or of a linked file, and the folder a source is kept in, are redacted: each can hold the name of a person', async () => {
    captureStderr();
    const logger = createWinstonLogger('info');

    logger.warn('linked.failed', { itemId: '01ABC', name: 'Evaluation of Jane Doe.docx', cause: 'permanent' });
    logger.warn('sync.site-name-collision', { siteId: 'contoso,1,2', name: 'Jane Doe and Li Wei' });
    logger.warn('sync-state.unreadable', { folder: 'Teams chats/Jane Doe', cause: 'invalid-json' });
    await settle();

    expect(written.join('')).not.toContain('Jane Doe');
    for (const kept of ['01ABC', 'permanent', 'contoso,1,2', 'invalid-json']) expect(written.join('')).toContain(kept);
  });

  it('each line says when it was written, in UTC, so the time between two of them can be read', async () => {
    captureStderr();
    const before = new Date().toISOString();

    createWinstonLogger('info').info('sync.started');
    await settle();

    const { timestamp } = JSON.parse(written.join('')) as { readonly timestamp: string };
    expect(new Date(timestamp).toISOString()).toBe(timestamp);
    expect(timestamp >= before).toBe(true);
  });

  it('an event below the configured level is not written at all', async () => {
    captureStderr();
    const logger = createWinstonLogger('error');

    logger.info('sync.started');
    await settle();

    expect(written.join('')).toBe('');
  });
});
