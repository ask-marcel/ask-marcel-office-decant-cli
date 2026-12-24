import { describe, expect, it } from 'bun:test';
import { renderChannelPicker, renderLibraryPicker, renderProblemFile, renderSitePicker, renderSourceAlive, renderSourceFailed, renderSummary } from './render-picker.ts';

const rows = [
  { id: 'a', name: 'Espace Contoso', webUrl: 'https://x', synced: { lastRun: '2026-07-22T09:00:00Z', fileCount: 143 } },
  { id: 'b', name: 'Direction', webUrl: 'https://y' },
];

const mailbox = { id: 'me', name: 'Mailbox', webUrl: '' };

const people = { id: 'people', name: 'People', webUrl: '', synced: { lastRun: '2026-09-11T09:00:00Z', fileCount: 97 } };

const calendar = { id: 'calendar', name: 'Calendar', webUrl: '' };

const chats = { id: 'chats', name: 'Chats', webUrl: '' };

const standing = { mailbox, people, calendar, chats };

describe('showing the operator what there is to sync', () => {
  it('each site is numbered, and the ones already synced say when and how much', () => {
    const rendered = renderSitePicker(rows, standing);

    expect(rendered).toContain('  1) Espace Contoso  (synced 2026-07-22, 143 files)');
    expect(renderSitePicker([{ id: 'c', name: 'Solo', webUrl: '', synced: { lastRun: '2026-07-22T09:00:00Z', fileCount: 1 } }], standing)).toContain('1 file)');
    expect(rendered).toContain('  2) Direction  (new)');
  });

  it('each kind of source is headed, and the numbers run straight through them', () => {
    const mixed = [
      { id: 'a', name: 'Direction', webUrl: 'https://tenant.sharepoint.com/sites/Direction' },
      { id: 'b', name: 'Loop - Direction', webUrl: 'https://tenant.sharepoint.com/contentstorage/CSP_one' },
      { id: 'c', name: 'jane.doe@example.com', webUrl: 'https://tenant-my.sharepoint.com/personal/jane' },
    ];

    const rendered = renderSitePicker(mixed, standing);

    expect(rendered).toContain('SharePoint sites:\n  1) Direction  (new)');
    expect(rendered).toContain('Loop workspaces:\n  2) Loop - Direction  (new)');
    expect(rendered).toContain('OneDrive:\n  3) jane.doe@example.com  (new)');
  });

  it('a kind nobody has gets no heading of its own', () => {
    const rendered = renderSitePicker([{ id: 'a', name: 'Direction', webUrl: 'https://tenant.sharepoint.com/sites/Direction' }], standing);

    expect(rendered).not.toContain('Loop workspaces');
    expect(rendered).not.toContain('OneDrive');
  });

  it('the site picker says that every site can be taken at once', () => {
    expect(renderSitePicker(rows, standing)).toContain('all');
  });

  it('the site picker says that all takes the mailbox, the calendar and the chats too, and not the people', () => {
    expect(renderSitePicker(rows, standing)).toContain('all for every source above, m, c and h included but not p');
  });

  it('the ways out of the picker are spelled out', () => {
    expect(renderSitePicker(rows, standing)).toContain('u = refresh everything already synced, q = quit.');
  });

  it('the Teams chats are offered beside the people, marked the same way, and the letter that takes them is spelled out', () => {
    expect(renderSitePicker(rows, standing)).toContain('  p) People, everyone in your Teams  (synced 2026-09-11, 97 files)\n  h) Teams chats  (new)\n');
    expect(renderSitePicker(rows, { ...standing, chats: { ...chats, synced: { lastRun: '2026-11-14T01:00:00Z', fileCount: 40 } } })).toContain(
      '  h) Teams chats  (synced 2026-11-14, 40 files)'
    );
    expect(renderSitePicker(rows, standing)).toContain('p for the people, h for your Teams chats,\nall for every source above');
  });

  it('the mailbox is offered beside the sites, marked the same way', () => {
    expect(renderSitePicker(rows, standing)).toContain('  m) My mailbox  (new)');
    expect(renderSitePicker(rows, standing)).toContain('  c) My calendar  (new)');
    expect(renderSitePicker(rows, { ...standing, calendar: { ...calendar, synced: { lastRun: '2026-09-12T09:00:00Z', fileCount: 300 } } })).toContain(
      '  c) My calendar  (synced 2026-09-12, 300 files)'
    );
    expect(renderSitePicker(rows, standing)).toContain('  p) People, everyone in your Teams  (synced 2026-09-11, 97 files)');
    expect(renderSitePicker(rows, { ...standing, people: { ...people, synced: undefined } })).toContain('  p) People, everyone in your Teams  (new)');
    expect(renderSitePicker(rows, { ...standing, mailbox: { ...mailbox, synced: { lastRun: '2026-07-22T09:00:00Z', fileCount: 42 } } })).toContain(
      'm) My mailbox  (synced 2026-07-22, 42 files)'
    );
  });

  it('libraries are offered the same way, several at a time', () => {
    expect(renderLibraryPicker([{ id: 'b!one', name: 'Documents', webUrl: '' }])).toContain('Choose one or more numbers (1,3), or all.');
  });

  it('the channels of a team are offered the way the libraries of a site are, numbered and marked', () => {
    const shown = renderChannelPicker([{ id: 'ch-general', name: 'General', webUrl: '', synced: { lastRun: '2026-09-10T09:00:00Z', fileCount: 40 } }]);

    expect(shown).toContain('Channels in this team:');
    expect(shown).toContain('  1) General  (synced 2026-09-10, 40 files)');
    expect(shown).toContain('Choose one or more numbers (1,3), or all.');
  });

  it('a row hinted because its name collides with another shows its address, so the two can be told apart', () => {
    const hinted = [{ id: 'a', name: 'Team Site', webUrl: 'https://tenant.sharepoint.com', hint: 'https://tenant.sharepoint.com' }];

    expect(renderSitePicker(hinted, standing)).toContain('  1) Team Site  [https://tenant.sharepoint.com]  (new)');
  });

  it('a row with no colliding name shows no address, same as today', () => {
    expect(renderSitePicker(rows, standing)).toContain('  2) Direction  (new)');
  });
});

describe('telling the operator what happened', () => {
  it('a finished run counts what it did', () => {
    const summary = { converted: 12, moved: 1, archived: 2, skipped: 3, failed: 0, queued: 0 };

    expect(renderSummary('Espace Contoso', summary, false)).toBe('Espace Contoso: 12 converted, 1 moved, 2 archived, 3 skipped, 0 failed.');
  });

  it('a source that failed is named with the step it failed at and why, in place of its counts', () => {
    expect(renderSourceFailed('Loop - Offsite', 'sync', 'no library chosen')).toBe('Loop - Offsite: failed at sync: no library chosen');
  });

  it('a dry run says what it would have done and that it wrote nothing', () => {
    const summary = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 47 };

    expect(renderSummary('Espace Contoso', summary, true)).toBe('Espace Contoso: 47 to do (nothing written, this was a dry run).');
  });

  it('a dry run over a library holding nothing still says it wrote nothing', () => {
    const summary = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };

    expect(renderSummary('Espace Contoso', summary, true)).toBe('Espace Contoso: 0 to do (nothing written, this was a dry run).');
  });
});

describe('pointing a program at the problem file of a run', () => {
  it('the problem file line starts with problems: and gives the path', () => {
    expect(renderProblemFile('/data/kb/_runs/2026-11-17T09-00-02.123Z/problems.jsonl')).toBe('problems: /data/kb/_runs/2026-11-17T09-00-02.123Z/problems.jsonl');
  });
});

describe('a source that works for long', () => {
  it('says how much is done, when it counts something', () => {
    expect(renderSourceAlive('2026-09-09T08:05:00Z', 'chats', 214, 6900)).toBe('still: 2026-09-09T08:05:00Z chats 214/6900');
    expect(renderSourceAlive('2026-09-09T08:05:00Z', 'calendar', 0, 0)).toBe('still: 2026-09-09T08:05:00Z calendar');
  });
});
