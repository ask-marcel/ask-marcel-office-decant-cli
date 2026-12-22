import { describe, expect, it } from 'bun:test';
import { parseKeptPrune, windowRefusal, withKeptPrune, withPruneKeysOf } from './prune-settings.ts';

const FILE = 'kb/.sync-settings.json';
const BASE = { settingsFile: FILE, today: '2026-12-02' };

describe('the prune number kept in the settings file', () => {
  it('is kept beside the reach and the zone, with the kinds left out and the keep folders, and read back', () => {
    const text = withKeptPrune('{\n  "sinceDays": 7,\n  "timezone": "Europe/Paris"\n}\n', { days: 30, skip: ['site', 'notebook'], keepFolders: ['Projects'] });

    expect(JSON.parse(text)).toEqual({ sinceDays: 7, timezone: 'Europe/Paris', pruneDays: 30, pruneSkip: ['site', 'notebook'], pruneKeepFolders: ['Projects'] });
    expect(parseKeptPrune(text)).toEqual({ days: 30, skip: ['site', 'notebook'], keepFolders: ['Projects'] });
  });

  it('off removes the number, the kinds and the keep folders, and leaves the other keys', () => {
    const kept = withKeptPrune('{"since": "2026-01-31"}', { days: 30, skip: ['site'], keepFolders: ['Projects'] });

    expect(JSON.parse(withKeptPrune(kept, 'off'))).toEqual({ since: '2026-01-31' });
  });

  it('a file with no number, a number that is not a count of days, or no file keeps no prune', () => {
    expect(parseKeptPrune('{"since": "2026-01-31"}')).toBeUndefined();
    expect(parseKeptPrune('{"pruneDays": 0}')).toBeUndefined();
    expect(parseKeptPrune('{"pruneDays": "30"}')).toBeUndefined();
    expect(parseKeptPrune('not json')).toBeUndefined();
    expect(parseKeptPrune(undefined)).toBeUndefined();
  });

  it('a kind that prune does not know is not read back, and the lists are empty when the file has none', () => {
    expect(parseKeptPrune('{"pruneDays": 30, "pruneSkip": ["site", "people", 3], "pruneKeepFolders": "Projects"}')).toEqual({ days: 30, skip: ['site'], keepFolders: [] });
  });

  it('a settings file written again for its reach or its zone keeps the prune keys of the file before it', () => {
    const before = '{"sinceDays": 7, "pruneDays": 30, "pruneSkip": ["site"]}';

    expect(JSON.parse(withPruneKeysOf(before, '{\n  "sinceDays": 5,\n  "timezone": "UTC"\n}\n'))).toEqual({ sinceDays: 5, timezone: 'UTC', pruneDays: 30, pruneSkip: ['site'] });
    expect(withPruneKeysOf('{"sinceDays": 7}', '{"sinceDays": 5}')).toBe('{"sinceDays": 5}');
    expect(withPruneKeysOf(undefined, '{"sinceDays": 5}')).toBe('{"sinceDays": 5}');
  });
});

describe('a window that a prune number refuses', () => {
  it('a window of 14 days with a prune number of 7 is refused, named or kept, and 7 with 7 is not', () => {
    expect(windowRefusal({ ...BASE, namedSinceDays: 14, namedPrune: { days: 7, option: '--prune-older-than' } })).toBe(
      '--since-days 14 reaches further back than --prune-older-than 7: each sync gets back what prune deletes. Give --since-days 7 or less.'
    );
    expect(windowRefusal({ ...BASE, keptSinceDays: 14, namedPrune: { days: 7, option: '--older-than' } })).toBe(
      'sinceDays 14 in kb/.sync-settings.json reaches further back than --older-than 7: each sync gets back what prune deletes. Give --since-days 7 or less.'
    );
    expect(windowRefusal({ ...BASE, namedSinceDays: 14, keptPrune: 7 })).toBe(
      '--since-days 14 reaches further back than pruneDays 7 in kb/.sync-settings.json: each sync gets back what prune deletes. Give --since-days 7 or less.'
    );
    expect(windowRefusal({ ...BASE, namedSinceDays: 7, keptPrune: 7 })).toBeUndefined();
  });

  it('with off, or with no number at all, nothing is refused', () => {
    expect(windowRefusal({ ...BASE, namedSinceDays: 14, keptPrune: 7, namedPrune: { days: 'off', option: '--prune-older-than' } })).toBeUndefined();
    expect(windowRefusal({ ...BASE, namedSinceDays: 14 })).toBeUndefined();
  });

  it('a day given by hand before the prune limit is refused, a later day is not, and a kept first day is not', () => {
    expect(windowRefusal({ ...BASE, namedSince: '2026-01-01', keptPrune: 7 })).toBe(
      '--since 2026-01-01 reaches before the prune limit 2026-11-25 (pruneDays 7 in kb/.sync-settings.json): the next prune deletes what this run gets. Give a later day, or remove the number with --prune-older-than off.'
    );
    expect(windowRefusal({ ...BASE, namedSince: 'all', keptPrune: 7 })).toContain('--since all reaches before the prune limit 2026-11-25');
    expect(windowRefusal({ ...BASE, namedSince: '2026-11-25', keptPrune: 7 })).toBeUndefined();
    expect(windowRefusal({ ...BASE, keptSinceDays: 14, namedSince: '2026-11-28', keptPrune: 7 })).toBeUndefined();
  });
});
