import { describe, expect, it } from 'bun:test';
import type { ConfigInput } from './config.ts';
import { readConfig } from './config.ts';

// A folder on disk of exactly `length` characters, whatever the knowledge base is called.
const folderOf = (length: number): string => `C:/Users/contoso-employee/${'k'.repeat(length - 'C:/Users/contoso-employee/'.length)}`;

const input = (over: Partial<ConfigInput> = {}): ConfigInput => ({ env: {}, out: 'kb', interactive: false, timezone: '', machineTimezone: 'UTC', ...over });

describe('a knowledge base folder too long for what ask-marcel-office-sync writes below it', () => {
  // The deepest path ask-marcel-office-sync makes from its own names is the note of a mail thread with its file
  // beside it: 151 characters below the folder. A longer folder sent 27 of 57 threads to ENOENT.
  it('on Windows, a folder that leaves fewer than 151 characters below it is refused, with the longest folder that fits', () => {
    const config = readConfig(input({ platform: 'win32', resolvePath: () => folderOf(109) }));

    expect(config.rootRefusal).toBe(`the folder ${folderOf(109)} has 109 characters, and ask-marcel-office-sync needs 151 below it: use a folder of at most 108 characters`);
  });

  it('on Windows a folder that leaves the room is accepted, and elsewhere, or with no way to resolve it, nothing is refused', () => {
    expect(readConfig(input({ platform: 'win32', resolvePath: () => folderOf(108) })).rootRefusal).toBeUndefined();
    expect(readConfig(input({ platform: 'linux', resolvePath: () => folderOf(200) })).rootRefusal).toBeUndefined();
    expect(readConfig(input({ platform: 'win32' })).rootRefusal).toBeUndefined();
  });

  // `ask-marcel-office-sync get` writes one note, and its write says the path and its length when Windows refuses it.
  // Refused at the start, three gets with folders of 121 to 127 characters lost a note that fitted.
  it('on Windows, a get with a folder of 109 characters is not refused, and its names are still cut to the room the folder leaves', () => {
    const config = readConfig(input({ platform: 'win32', resolvePath: () => folderOf(109), getsOne: true }));

    expect(config.rootRefusal).toBeUndefined();
    expect(config.pathBudget).toBe(259 - (109 - 'kb'.length));
  });
});
