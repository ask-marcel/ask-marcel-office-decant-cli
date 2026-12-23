import { describe, expect, it } from 'bun:test';
import { renderGlobalReport, withNewSources } from './global-report.ts';
import type { GlobalRun } from './global-report.ts';
import { NOTHING_SEEN } from './new-sources.ts';
import type { NewSources } from './new-sources.ts';

const RUN: GlobalRun = {
  at: '2026-12-02T08:00:00Z',
  ran: [{ source: 'Contoso', counts: '1 converted', skipped: [], failed: [], givenUp: [], archived: [] }],
  stale: [],
  stopped: undefined,
};
const STALE: GlobalRun = { ...RUN, stale: [{ name: 'Budget', lastRun: '2026-12-01' }] };
const FAIR: NewSources = {
  ...NOTHING_SEEN,
  lookedAt: 'later',
  new: [{ kind: 'site', id: 's9', name: 'Fair', siteUrl: 'https://contoso.sharepoint.com/sites/fair', firstSeen: '' }],
};
const GALA: NewSources = { ...FAIR, new: [{ kind: 'team', id: 't9', name: 'Gala', siteUrl: 'https://contoso.sharepoint.com/sites/gala', firstSeen: '' }] };

describe('the new sources in a report that is written already', () => {
  it.each([
    ['with a source that did not run', STALE],
    ['with none', RUN],
  ])('are where a report of one go has them, %s', (_, run) => {
    const whole = renderGlobalReport({ ...run, newSources: FAIR });

    expect(whole).toContain('\n- Site: Fair\n');
    expect(withNewSources(renderGlobalReport(run), FAIR)).toBe(whole);
    expect(withNewSources(renderGlobalReport({ ...run, newSources: GALA }), FAIR)).toBe(whole);
    expect(withNewSources(whole, NOTHING_SEEN)).toBe(renderGlobalReport(run));
  });
});
