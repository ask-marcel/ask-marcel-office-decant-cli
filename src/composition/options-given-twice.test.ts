import { describe, expect, it } from 'bun:test';
import { parseOptions } from './options.ts';

const messageOf = (argv: ReadonlyArray<string>): string | undefined => {
  const parsed = parseOptions(argv);
  return parsed.ok ? undefined : parsed.error.message;
};

const forEach = (flag: string, one: string, all: string): string =>
  `${flag} takes one ${one}, and this command gives it more than once: run ask-marcel-office-sync one time for each, or give ${all} to take every one`;

describe('a flag that names one source, given twice', () => {
  for (const [flag, one, all] of [
    ['--site-id', 'site', '--sites all'],
    ['--site-url', 'site', '--sites all'],
    ['--group-id', 'group inbox', '--groups all'],
    ['--todo-list', 'To Do list', '--todo-lists all'],
    ['--team', 'team', '--teams all'],
    ['--notebook', 'notebook', '--notebooks all'],
    ['--lists', 'site', '--lists all'],
    ['--plan', 'plan', '--plans all'],
    ['--chat', 'chat', '--chats all'],
  ] as const) {
    it(`${flag} is refused, and the message says how to take two`, () => {
      expect(messageOf([flag, 'North', '--mailbox', flag, 'South'])).toBe(forEach(flag, one, all));
      expect(messageOf([flag, 'North', '--mailbox'])).toBeUndefined();
    });
  }

  it('is refused also for one site by its id and another one by its address, in each order', () => {
    const [id, url] = [
      ['--site-id', 'a'],
      ['--site-url', 'https://contoso.sharepoint.com/sites/b'],
    ];

    for (const argv of [
      [...id, ...url],
      [...url, '--mailbox', ...id],
    ])
      expect(messageOf(argv)).toBe('give --site-id or --site-url, not both: run ask-marcel-office-sync one time for each site, or give --sites all to take every one');
  });

  it('in a command that copies no source, the message does not say how to take two', () => {
    for (const command of ['get AAMkAGI2TG93AAA=', 'update', 'prune --older-than 5']) {
      expect(messageOf([...command.split(' '), '--team', 'a', '--team', 'b'])).toBe('--team takes one value, and this command gives it more than once: give it one time');
      expect(messageOf(['--site-id', 'a', '--site-url', 'https://contoso.sharepoint.com/sites/b', ...command.split(' ')])).toBe('give --site-id or --site-url, not both');
    }
  });

  it('is refused only beside another name of the same flag', () => {
    expect(messageOf(['--lists', 'all', '--lists', 'North'])).toBeUndefined();
    expect(messageOf(['--team', 'North', '--teams', 'all'])).toBeUndefined();
    expect(messageOf(['--team', 'North', '--plan', 'North', '--chat', 'North'])).toBeUndefined();
  });

  it('is not confused with a value that reads like the flag', () => {
    expect(messageOf(['--team', '--team'])).toBeUndefined();
  });
});

describe('a setting given twice', () => {
  for (const [line, flag] of [
    ['--max-size-mb 5 --max-size-mb 6', '--max-size-mb'],
    ['--concurrency 1 --concurrency 2', '--concurrency'],
    ['--convert-timeout 5 --convert-timeout 6', '--convert-timeout'],
    ['--since 2026-01-31 --since all', '--since'],
    ['--since-days 5 --since-days 6', '--since-days'],
    ['update --max-age 5 --max-age 6', '--max-age'],
    ['--keep-runs 5 --keep-runs 6', '--keep-runs'],
    ['--timezone UTC --timezone Asia/Shanghai', '--timezone'],
    ['--out a --out b', '--out'],
    ['get AAMkAGI2TG93AAA= --out a --out b', '--out'],
    ['prune --older-than 5 --older-than 6', '--older-than'],
    ['--prune-older-than 5 --prune-older-than off', '--prune-older-than'],
    ['prune --older-than 5 --prune-keep-list a --prune-keep-list b', '--prune-keep-list'],
  ] as const) {
    it(`${flag} is refused, and the last value does not win: ${line}`, () => {
      expect(messageOf(line.split(' '))).toBe(`${flag} takes one value, and this command gives it more than once: give it one time`);
    });
  }
});

describe('a flag that takes a list or says yes', () => {
  for (const line of [
    '--site-id s --drive-id a --drive-id b',
    'update --only mailbox --only chats',
    'update --skip lists --skip plan',
    '--prune-older-than 5 --prune-skip site --prune-skip plan',
    '--prune-older-than 5 --prune-keep-folder A --prune-keep-folder B',
    '--teams all --teams all',
    '--lists all --lists all',
    '--chats all --chats all',
    '--mailbox --mailbox',
  ]) {
    it(`can be there more than once: ${line}`, () => {
      expect(messageOf(line.split(' '))).toBeUndefined();
    });
  }
});
