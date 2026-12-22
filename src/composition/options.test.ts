import { describe, expect, it } from 'bun:test';
import { asksAPerson, parseOptions, USAGE } from './options.ts';

const parse = (line: string): ReturnType<typeof parseOptions> => parseOptions(line.length === 0 ? [] : line.split(' '));

describe('answering a request for the version', () => {
  it('asking for the version is answered rather than refused', () => {
    expect(parse('--version')).toMatchObject({ ok: true, value: { version: true } });
  });

  it('a run that asked for no version does its work', () => {
    const parsed = parse('--mailbox');

    expect(parsed.ok && parsed.value.version).toBeUndefined();
  });

  it('the usage names it', () => {
    expect(USAGE).toContain('\n  --version           print the version and do nothing else\n');
  });
});

describe('answering a request for help', () => {
  // A released CLI answers `--help`. It reached the unknown-option branch, which prints the usage
  // and exits 2, so anything checking the exit code read a working install as a failure.
  it('asking for help is answered rather than refused', () => {
    expect(parse('--help')).toMatchObject({ ok: true, value: { help: true } });
  });

  it('the short form is the same question', () => {
    expect(parse('-h')).toMatchObject({ ok: true, value: { help: true } });
  });

  // Asked beside real work, help still wins. Printing it and doing nothing is the safe reading of
  // `ask-marcel-office-sync --mailbox --help`; the alternative is a sync nobody meant to start.
  it('help asked beside other options still wins', () => {
    expect(parse('--mailbox --help')).toMatchObject({ ok: true, value: { help: true, mailbox: true } });
  });

  it('a run that asked for no help says so, since the flag decides whether anything happens', () => {
    expect(parse('--mailbox')).toMatchObject({ ok: true, value: { help: false } });
  });
});

describe('reading what the operator asked for', () => {
  it('running the command with nothing else picks a source and writes for real', () => {
    expect(parse('')).toEqual({
      ok: true,
      value: {
        command: 'sync',
        driveIds: [],
        dryRun: false,
        maxSizeMb: 50,
        concurrency: 4,
        assumeYes: false,
        mailbox: false,
        people: false,
        calendar: false,
        onedrive: false,
        chats: false,
        every: [],
        help: false,
        refresh: false,
        timezone: '',
        keepRunsDays: 7,
      },
    });
  });

  it('a refresh can be asked for, so a site added since the last run is not waited for', () => {
    expect(parse('--refresh')).toMatchObject({ value: { refresh: true } });
  });

  it('how many items convert at once can be set, and defaults to four', () => {
    expect(parse('--concurrency 8')).toMatchObject({ value: { concurrency: 8 } });
    expect(parse('').ok && parse('')).toMatchObject({ value: { concurrency: 4 } });
  });

  it('a concurrency that is not a whole number of at least one is refused', () => {
    expect(parse('--concurrency 0')).toEqual({ ok: false, error: { kind: 'bad-option', message: '--concurrency expects a whole number of at least 1, got: 0' } });
    expect(parse('--concurrency 2.5').ok).toBe(false);
    expect(parse('--concurrency lots').ok).toBe(false);
  });

  it('how long one file may take to convert can be set in seconds, and anything but a positive number is refused', () => {
    expect(parse('--convert-timeout 30')).toMatchObject({ value: { convertTimeoutSeconds: 30 } });
    expect(parse('--convert-timeout 0')).toEqual({ ok: false, error: { kind: 'bad-option', message: '--convert-timeout expects a positive number of seconds, got: 0' } });
    expect(parse('--convert-timeout abc').ok).toBe(false);
  });

  it('the mailbox can be named outright, so the picker is not shown', () => {
    expect(parse('--mailbox')).toMatchObject({ value: { mailbox: true } });
  });

  it('a mailbox run can be narrowed to conversations since a given day', () => {
    expect(parse('--mailbox --since 2026-01-31')).toMatchObject({ value: { mailbox: true, since: '2026-01-31' } });
  });

  it('a day that is not a day is refused rather than silently syncing everything', () => {
    expect(parse('--since last-week')).toEqual({ ok: false, error: { kind: 'bad-option', message: '--since expects a day like 2026-01-31, or all, got: last-week' } });
    expect(parse('--since 2026-01-31T00:00:00Z').ok).toBe(false);
  });

  it('the folder the export goes to can be named, and no name leaves it to the configuration', () => {
    expect(parse('--out export')).toMatchObject({ value: { out: 'export' } });
    expect(parse('--out /data/m365-kb')).toMatchObject({ value: { out: '/data/m365-kb' } });
    expect(parse('')).not.toHaveProperty('value.out');
  });

  // `export/` and `export` are one folder; a slash kept on the end would write `export//Mailbox`
  // and break the links that are made relative to the folder.
  it('a slash at the end of the folder is dropped', () => {
    expect(parse('--out export/')).toMatchObject({ value: { out: 'export' } });
    expect(parse('--out export//')).toMatchObject({ value: { out: 'export' } });
  });

  it('a folder with no name is refused rather than writing into the root', () => {
    expect(parseOptions(['--out', ''])).toEqual({ ok: false, error: { kind: 'bad-option', message: '--out expects a folder, got: ' } });
    expect(parse('--out /')).toEqual({ ok: false, error: { kind: 'bad-option', message: '--out expects a folder, got: /' } });
    expect(parse('--out').ok).toBe(false);
  });

  it('--since all reaches back through everything', () => {
    expect(parse('--since all')).toMatchObject({ value: { since: 'all' } });
  });

  it('--since-days takes a whole number of days from 0 to 36500', () => {
    expect(parse('--mailbox --since-days 7')).toMatchObject({ value: { mailbox: true, sinceDays: 7 } });
    expect(parse('--since-days 0')).toMatchObject({ value: { sinceDays: 0 } });
    expect(parse('--since-days 36500')).toMatchObject({ value: { sinceDays: 36500 } });
  });

  it('--since-days refuses a value that is not a whole number from 0 to 36500, and says what it expects', () => {
    for (const value of ['-1', '7.5', 'abc', '1e3', '36501']) {
      expect(parse(`--since-days ${value}`)).toEqual({
        ok: false,
        error: { kind: 'bad-option', message: `--since-days expects a whole number of days from 0 to 36500, got: ${value}` },
      });
    }
  });

  it('--since and --since-days in one run are refused, since only one reach can be kept', () => {
    expect(parse('--since 2026-01-01 --since-days 7')).toEqual({ ok: false, error: { kind: 'bad-option', message: 'give --since or --since-days, not both' } });
  });

  it('the update command asks nothing and refreshes what is already there', () => {
    expect(parse('update').ok && parse('update')).toMatchObject({ value: { command: 'update' } });
  });

  it('a site can be named outright, so the picker is not shown', () => {
    expect(parse('--site-id contoso,1,2')).toMatchObject({ value: { siteId: 'contoso,1,2' } });
  });

  it('the people directory can be asked for outright, so the picker is not shown', () => {
    expect(parse('--people')).toMatchObject({ value: { people: true } });
    expect(parse('')).toMatchObject({ value: { people: false } });
  });

  it('every Teams chat can be asked for, and one chat can be named, which takes no kind of source whole', () => {
    expect(parse('--chats all')).toMatchObject({ value: { chats: true, every: [] } });
    expect(parse('--chat Budget')).toMatchObject({ value: { chat: 'Budget', chats: false } });
    expect(parseOptions(['--chat', 'Budget review', '--mailbox'])).toMatchObject({ value: { chat: 'Budget review', mailbox: true } });
  });

  it('--chats takes all and nothing else, and --chat takes a name', () => {
    expect(parse('--chats Budget')).toEqual({ ok: false, error: { kind: 'bad-option', message: '--chats expects all, got: Budget' } });
    expect(parse('--chat')).toEqual({ ok: false, error: { kind: 'bad-option', message: '--chat expects a value' } });
    expect(parse('--chats')).toEqual({ ok: false, error: { kind: 'bad-option', message: '--chats expects a value' } });
  });

  it('the usage names the two flags for the chats', () => {
    expect(USAGE).toContain('  --chat <name>       sync one Teams chat, by its topic, by a person in it or by its id, and keep it for update\n');
    expect(USAGE).toContain('  --chats all         sync every Teams chat: one-to-one, group and meeting chats\n');
  });

  it('the calendar can be asked for outright, with a day to start from', () => {
    expect(parse('--calendar --since 2026-09-01')).toMatchObject({ value: { calendar: true, since: '2026-09-01' } });
  });

  it('a notebook can be named outright', () => {
    expect(parse('--notebook Ideas')).toMatchObject({ value: { notebookId: 'Ideas' } });
  });

  it('a site can be named for its lists outright', () => {
    expect(parse('--lists Direction')).toMatchObject({ value: { listsSite: 'Direction' } });
  });

  it('--lists all takes the lists of every site, and names no one site', () => {
    const parsed = parse('--lists all');

    expect(parsed).toMatchObject({ ok: true, value: { every: ['lists'] } });
    expect(parsed.ok && parsed.value.listsSite).toBeUndefined();
  });

  it('a plan can be named outright', () => {
    expect(parse('--plan Offsite')).toMatchObject({ value: { planId: 'Offsite' } });
  });

  it('a To Do list can be named outright, by the name a person actually has to hand', () => {
    expect(parse('--todo-list Tasks')).toMatchObject({ value: { todoListId: 'Tasks' } });
  });

  it('a team can be named outright, and a team named with no value is refused', () => {
    expect(parse('--team team-1')).toMatchObject({ value: { teamId: 'team-1' } });
    expect(parse('--team')).toEqual({ ok: false, error: { kind: 'bad-option', message: '--team expects a value' } });
  });

  it('every source of a kind can be taken whole', () => {
    expect(parse('--sites all --loop all --teams all --groups all --todo-lists all --notebooks all --plans all --onedrive')).toMatchObject({
      value: { every: ['site', 'loop', 'team', 'group', 'todo', 'notebook', 'plan'], onedrive: true },
    });
  });

  it('a group flag with anything but all is refused, naming the flag', () => {
    expect(parse('--teams Leadership')).toEqual({ ok: false, error: { kind: 'bad-option', message: '--teams expects all, got: Leadership' } });
  });

  it('a group asked for twice is taken once', () => {
    expect(parse('--teams all --sites all --teams all')).toMatchObject({ value: { every: ['team', 'site'] } });
  });

  it('a To Do list named with no value is refused rather than syncing everything', () => {
    expect(parse('--todo-list')).toEqual({ ok: false, error: { kind: 'bad-option', message: '--todo-list expects a value' } });
  });

  it('a site can be given by address, for the ones the search index does not list', () => {
    expect(parse('--site-url https://tenant.sharepoint.com/sites/X')).toMatchObject({ value: { siteUrl: 'https://tenant.sharepoint.com/sites/X' } });
  });

  it('several libraries can be named, and each one is kept', () => {
    expect(parse('--drive-id b!one --drive-id b!two')).toMatchObject({ value: { driveIds: ['b!one', 'b!two'] } });
  });

  it('a dry run, a size cap and the saved choices can be set together', () => {
    expect(parse('update --dry-run --max-size-mb 200 --yes')).toMatchObject({
      value: { command: 'update', dryRun: true, maxSizeMb: 200, assumeYes: true },
    });
  });

  it('the zone a mailbox counts its days in can be named for the run', () => {
    expect(parse('--mailbox --timezone Asia/Shanghai')).toMatchObject({ value: { timezone: 'Asia/Shanghai' } });
  });

  // The spelling a tenant reports unless it is set to IANA. Refused at the command line, because a
  // zone that names nothing would file every thread under a day counted somewhere else, in a folder
  // name that is written once and never rebuilt.
  it('the Windows spelling of a zone is refused here, rather than filing a year of threads wrongly', () => {
    const refused = parse('--timezone "China Standard Time"');

    expect(refused.ok).toBe(false);
    expect(refused.ok === false && refused.error.message).toContain('Asia/Shanghai');
  });

  // ask-marcel-office-sync reads no picture. A script that still gives one of these options is stopped, so its owner
  // sees the change.
  it('the options that read the text of pictures are unknown options now', () => {
    expect(parse('--ocr')).toEqual({ ok: false, error: { kind: 'bad-option', message: 'unknown option: --ocr' } });
    expect(parse('--no-ocr')).toEqual({ ok: false, error: { kind: 'bad-option', message: 'unknown option: --no-ocr' } });
    expect(parse('--ocr-lang latin')).toEqual({ ok: false, error: { kind: 'bad-option', message: 'unknown option: --ocr-lang' } });
  });

  it('an option nobody recognises is refused with its name', () => {
    expect(parse('--turbo')).toEqual({ ok: false, error: { kind: 'bad-option', message: 'unknown option: --turbo' } });
  });

  it('a stray word is refused rather than taken for a source', () => {
    expect(parse('everything')).toEqual({ ok: false, error: { kind: 'bad-option', message: 'unexpected argument: everything' } });
  });

  it('an option missing its value is refused rather than silently ignored', () => {
    expect(parse('--site-id')).toEqual({ ok: false, error: { kind: 'bad-option', message: '--site-id expects a value' } });
  });

  it('a size cap that is not a positive number is refused', () => {
    expect(parse('--max-size-mb zero')).toEqual({ ok: false, error: { kind: 'bad-option', message: '--max-size-mb expects a positive number, got: zero' } });
    expect(parse('--max-size-mb -5').ok).toBe(false);
  });
});

describe('skipping an update that ran a short time ago', () => {
  it('an update with a max age of 60 skips a run less than 60 minutes after the last one', () => {
    expect(parse('update --max-age 60')).toMatchObject({ ok: true, value: { command: 'update', maxAgeMinutes: 60 } });
  });

  it('a max age that is not a whole number of minutes, at least 1, is refused', () => {
    for (const value of ['0', '1.5', 'soon']) {
      expect(parse(`update --max-age ${value}`)).toEqual({
        ok: false,
        error: { kind: 'bad-option', message: `--max-age expects a whole number of minutes, at least 1, got: ${value}` },
      });
    }
  });

  // The picker asks before it syncs, so a run that skipped it would skip a question, not a sync.
  it('a max age without update is refused, since only an update can be skipped', () => {
    expect(parse('--max-age 60 --mailbox')).toEqual({ ok: false, error: { kind: 'bad-option', message: '--max-age works only with update' } });
  });
});

describe('an update of some kinds of source', () => {
  it('--only names the kinds to sync and --skip the kinds to leave out, a kind given twice counting once', () => {
    expect(parse('update --only mailbox,chats --only team,chats')).toMatchObject({ ok: true, value: { command: 'update', scope: { only: ['mailbox', 'chats', 'team'] } } });
    expect(parse('update --skip people --only site')).toMatchObject({ ok: true, value: { scope: { only: ['site'], skip: ['people'] } } });
    expect(parse('update')).toMatchObject({ ok: true, value: { command: 'update' } });
    expect(parse('update')).not.toHaveProperty('value.scope');
  });

  it('a word that is not a kind of source is refused with the kinds there are', () => {
    expect(parse('update --only mail')).toEqual({
      ok: false,
      error: {
        kind: 'bad-option',
        message: '--only expects kinds from site, mailbox, group, todo, team, people, calendar, notebook, lists, plan, chats, with commas, got: mail',
      },
    });
    expect(parse('update --skip ,')).toMatchObject({ ok: false, error: { kind: 'bad-option' } });
  });

  it('both are refused without update: a sync names its sources by their own flags', () => {
    for (const line of ['--only mailbox', '--mailbox --skip people']) {
      expect(parse(line)).toEqual({ ok: false, error: { kind: 'bad-option', message: '--only and --skip work only with update' } });
    }
  });
});

describe('asking for one thing', () => {
  it('get with the address of a file asks for that file', () => {
    expect(parse('get https://contoso.sharepoint.com/sites/Pepco/Shared%20Documents/QBR.pptx')).toMatchObject({
      ok: true,
      value: { command: 'get', target: { kind: 'file', url: 'https://contoso.sharepoint.com/sites/Pepco/Shared%20Documents/QBR.pptx' } },
    });
  });

  it('get with the id of a message, or the address of a mail, asks for its conversation', () => {
    expect(parse('get AAMkAGI2TG93AAA=')).toMatchObject({ value: { command: 'get', target: { kind: 'mail', id: 'AAMkAGI2TG93AAA=' } } });
    expect(parse('get https://outlook.office365.com/owa/?ItemID=AAMkAGI%3D')).toMatchObject({ value: { target: { kind: 'mail-link' } } });
  });

  it('get takes the folder and the size limit a sync takes', () => {
    expect(parse('get AAMkAGI= --out export --max-size-mb 5')).toMatchObject({ value: { command: 'get', out: 'export', maxSizeMb: 5 } });
  });

  it('get with nothing to get is refused, with what it takes', () => {
    expect(parse('get')).toEqual({ ok: false, error: { kind: 'bad-option', message: 'get expects the address of a file, or the id or the address of a mail' } });
  });

  // Help asked beside real work wins, also when get has no address yet: it is the usage that was asked for.
  it('get with help and no address prints the usage rather than refusing', () => {
    expect(parse('get --help')).toMatchObject({ ok: true, value: { command: 'get', help: true } });
  });

  it('get with an address that is neither a file nor a mail is refused, naming where it points', () => {
    expect(parse('get https://example.com/file.docx')).toEqual({
      ok: false,
      error: { kind: 'bad-option', message: 'get does not know the address at example.com: give an address on SharePoint or OneDrive, or of a mail in Outlook on the web' },
    });
  });

  it('get takes one thing: a second one, or a source beside it, is refused', () => {
    expect(parse('get AAMkAGI= AAMkAGJ=')).toEqual({ ok: false, error: { kind: 'bad-option', message: 'unexpected argument: AAMkAGJ=' } });
    for (const source of ['--mailbox', '--calendar', '--people', '--onedrive', '--teams all', '--site-id contoso,1,2', '--drive-id b!one']) {
      expect(parse(`get AAMkAGI= ${source}`)).toEqual({ ok: false, error: { kind: 'bad-option', message: 'get takes one address or id, and no source' } });
    }
  });

  // Before, each of these flags ran with no effect. With `--dry-run`, get wrote the file.
  it('get refuses a flag it does not use, and names the flag', () => {
    for (const [flag, name] of [
      ['--dry-run', '--dry-run'],
      ['--refresh', '--refresh'],
      ['--yes', '--yes'],
      ['-y', '-y'],
      ['--since 2026-11-01', '--since'],
      ['--since-days 7', '--since-days'],
      ['--timezone Asia/Shanghai', '--timezone'],
      ['--concurrency 2', '--concurrency'],
    ]) {
      expect(parse(`get AAMkAGI= ${flag}`)).toEqual({ ok: false, error: { kind: 'bad-option', message: `${name} does not work with get` } });
    }
    expect(parse('--dry-run get AAMkAGI=')).toEqual({ ok: false, error: { kind: 'bad-option', message: '--dry-run does not work with get' } });
  });

  it('get takes the flags of the conversion, and help', () => {
    expect(parse('get AAMkAGI= --out export --max-size-mb 5 --convert-timeout 30')).toMatchObject({
      ok: true,
      value: { command: 'get', out: 'export', maxSizeMb: 5, convertTimeoutSeconds: 30 },
    });
    expect(parse('get AAMkAGI= --help')).toMatchObject({ ok: true, value: { help: true } });
  });

  // Before, `ask-marcel-office-sync update get <address>` ran a get: the last command word replaced the first.
  it('a second command is refused rather than the last one winning', () => {
    expect(parse('update get AAMkAGI=')).toEqual({ ok: false, error: { kind: 'bad-option', message: 'give only one command, not update and get' } });
    expect(parse('get update')).toEqual({ ok: false, error: { kind: 'bad-option', message: 'give only one command, not get and update' } });
  });

  it('get with an empty value is refused with what it takes', () => {
    for (const value of ['', '  ']) {
      expect(parseOptions(['get', value])).toEqual({ ok: false, error: { kind: 'bad-option', message: 'get expects the address of a file, or the id or the address of a mail' } });
    }
  });

  it('a value with no get before it is still an argument nobody expected', () => {
    expect(parse('AAMkAGI=')).toEqual({ ok: false, error: { kind: 'bad-option', message: 'unexpected argument: AAMkAGI=' } });
  });
});

describe('keeping the change files of the last days', () => {
  it('keep-runs 30 keeps the run folders of 30 days, and without it a run keeps 7', () => {
    expect(parse('update --keep-runs 30')).toMatchObject({ ok: true, value: { keepRunsDays: 30 } });
    expect(parse('update')).toMatchObject({ ok: true, value: { keepRunsDays: 7 } });
  });

  it('a number of days that is not a whole number, at least 1, is refused', () => {
    for (const value of ['0', '2.5', 'week']) {
      expect(parse(`update --keep-runs ${value}`)).toEqual({
        ok: false,
        error: { kind: 'bad-option', message: `--keep-runs expects a whole number of days, at least 1, got: ${value}` },
      });
    }
  });
});

describe('knowing if a person is at the computer for a sign-in', () => {
  const asks = (line: string): boolean | undefined => {
    const parsed = parse(line);
    return parsed.ok ? asksAPerson(parsed.value) : undefined;
  };

  it('a sync that asks questions can open a browser to sign in, but update, get and a sync with --yes cannot', () => {
    expect(asks('')).toBe(true);
    expect(asks('--mailbox')).toBe(true);
    expect(asks('update')).toBe(false);
    expect(asks('get AAMkAGI2TG93AAA=')).toBe(false);
    expect(asks('--yes')).toBe(false);
    expect(asks('--mailbox -y')).toBe(false);
  });
});
