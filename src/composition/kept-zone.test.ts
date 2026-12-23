import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { OLD_SETTINGS_FILE } from './old-names.ts';
import { keepZone, readKeptConfig } from './kept-zone.ts';

const INPUT = { env: {}, interactive: false, timezone: '', machineTimezone: 'Europe/Berlin' };

describe('the zone a knowledge base keeps', () => {
  // A run in Germany counted its days in Berlin time and one in Shanghai counts them there. Read
  // before the run is built, the kept zone makes every run count where the knowledge base does.
  it('a run counts its days in the zone its knowledge base keeps, and in its own when the knowledge base keeps none', async () => {
    const files = createFilesFake({ texts: { 'export/.sync-settings.json': '{ "since": "2026-10-12", "timezone": "Asia/Shanghai" }' } });

    expect(await readKeptConfig({ ...INPUT, out: 'export' }, files)).toMatchObject({ kbRoot: 'export', timezone: 'Asia/Shanghai' });
    expect(await readKeptConfig({ ...INPUT, out: 'export', timezone: 'Europe/Paris' }, files)).toMatchObject({ timezone: 'Europe/Paris' });
    expect(await readKeptConfig(INPUT, files)).toMatchObject({ kbRoot: 'kb', timezone: 'Europe/Berlin' });
  });

  it('a knowledge base that keeps a count of days keeps the count, not a day, when its zone changes', async () => {
    const files = createFilesFake({ texts: { 'kb/.sync-settings.json': '{ "sinceDays": 7, "timezone": "Asia/Shanghai" }' } });

    await keepZone(files, createLoggerFake(), 'kb', 'Europe/Paris');

    expect(files.written.get('kb/.sync-settings.json')).toBe('{\n  "sinceDays": 7,\n  "timezone": "Europe/Paris"\n}\n');
  });

  it('a run counts in the zone that the settings of a version under the old name keep, as a dry run finds them', async () => {
    const files = createFilesFake({ texts: { [`kb/${OLD_SETTINGS_FILE}`]: '{ "since": "2026-10-12", "timezone": "Asia/Shanghai" }' } });

    expect(await readKeptConfig(INPUT, files)).toMatchObject({ timezone: 'Asia/Shanghai' });
  });

  it('the other name of the same zone, as another system gives it, leaves the settings as they are', async () => {
    const settings = '{ "sinceDays": 7, "timezone": "Asia/Calcutta" }';
    const files = createFilesFake({ texts: { 'kb/.sync-settings.json': settings } });

    await keepZone(files, createLoggerFake(), 'kb', 'Asia/Kolkata');

    expect(await readKeptConfig(INPUT, files)).toMatchObject({ timezone: 'Asia/Calcutta' });
    expect(files.written.get('kb/.sync-settings.json')).toBe(settings);
  });
});
