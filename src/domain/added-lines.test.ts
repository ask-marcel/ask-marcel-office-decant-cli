import { describe, expect, it } from 'bun:test';
import { isCardOver, rewritten } from './added-lines.ts';
import { renderLinkCard } from './link-card.ts';
import { renderThreadCard } from './thread-card.ts';

const SAME = 'last_modified: "2026-05-12"';
const noteOf = (body: string, stamp = SAME): string => `---\nlibrary: Docs\npath: a\n${stamp}\nsynced_at: ${body.length}\n---\n\n${body}\n`;

const TEXT = '# Plan\n\nWe start on Monday.\n\nAna';
const WRONG = '| Caf\uFFFD noir | 5 \uFFFD |';
const RIGHT = '| Café noir | 5 € |';

describe('a note that a repair writes again', () => {
  it('has the lines that somebody wrote below its text at its end, as they were, and leaves a copy', () => {
    const own = 'Ask Ben\n\n\n| a | b |\n| - | - |\n| see [x](x.md)  | é |';

    const more = noteOf(`${TEXT}\n\nMore.`);

    expect(rewritten(noteOf(`${TEXT}\n\n${own}`), more)).toEqual({ text: `${more}\n${own}\n`, keepsOld: true });
  });

  it('is written over when the old one has nothing of a person, also when it gets a property', () => {
    for (const next of [noteOf(`${TEXT}\n\nMore.`), noteOf(TEXT, `${SAME}\noriginal: ./a`)]) expect(rewritten(noteOf(TEXT), next)).toEqual({ text: next, keepsOld: false });
    expect(rewritten(TEXT, TEXT)).toEqual({ text: TEXT, keepsOld: false });
    expect(rewritten(`---\nmine: a\n${TEXT}`, `---\n${TEXT}`).keepsOld).toBe(true);
  });

  it('leaves a copy, and takes nothing over, when a line in the text is added or changed', () => {
    for (const held of [TEXT.replace('start', 'start, says Ben,'), TEXT.replace('\n\nAna', '\n\nAsk Ben\n\nAna'), `Ask Ben\n\n${TEXT}`])
      expect(rewritten(noteOf(held), noteOf(TEXT))).toEqual({ text: noteOf(TEXT), keepsOld: true });
  });

  it('leaves a copy, and takes nothing over, when its stamp has a line that the tool does not write there now', () => {
    for (const own of [`${SAME}\nsize: 5`, `${SAME}\ntags: [ana]`, `${SAME}\ncatégorie: mine`, `# mine\n${SAME}`, `${SAME}\n  mine`, 'last_modified: "2026-05-11"'])
      expect(rewritten(noteOf(`${TEXT}\n\nAsk Ben`, own), noteOf(TEXT))).toEqual({ text: noteOf(TEXT), keepsOld: true });
  });
});

describe('the note of a mail or of a day of a chat, to which more messages came', () => {
  const mail = (count: number, last: string, own = ''): string => `---\nthread_id: t\nlast_message: "${last}"\nmessage_count: ${count}\n---\n\n${TEXT}${own}\n`;

  it('has nothing of a person in the old number and the old last day', () => {
    const next = mail(10, '2026-05-13', '\n\nMore.');
    expect(rewritten(mail(9, '2026-05-12'), next)).toEqual({ text: next, keepsOld: false });
    expect(rewritten(mail(9, '2026-05-12', '\n\nAsk Ben'), next)).toEqual({ text: `${next}\nAsk Ben\n`, keepsOld: true });
    const day = (count: number): string => `---\nsource: Teams chat\nmessages: ${count}\n---\n\n${TEXT}\n`;
    expect(rewritten(day(1), day(2)).keepsOld).toBe(false);
  });

  it('leaves a copy when the number did not grow, or when another line changed too', () => {
    for (const [held, next] of [
      [mail(3, '2026-05-12'), mail(3, '2026-05-13')],
      [mail(4, '2026-05-12'), mail(3, '2026-05-12')],
      [mail(3, '2026-05-12').replace('thread_id: t', 'thread_id: mine'), mail(4, '2026-05-13')],
      [mail(3, '2026-05-12').replace('message_count: 3', 'message_count: 3 of Ben'), mail(4, '2026-05-12').replace('message_count: 4', 'message_count: many')],
    ] as const)
      expect(rewritten(held, next).keepsOld).toBe(true);
  });
});

describe('a card', () => {
  const card = { threadId: 't', messageId: 'm', filename: 'Prices  "A" 1.csv', sender: 'Ana  "B" ', received: '2026-05-12T09:31:00Z', zone: 'UTC', bytes: 5, original: 'a.csv' };
  const link = {
    threadId: 'the title: a',
    title: ' Prices.csv ',
    url: 'https://contoso.sharepoint.com/a',
    inMessage: '2026-05-12T09:31:00Z',
    zone: 'UTC',
    lastModified: '2026-05-12',
    modifiedBy: 'Ana',
    original: 'a',
  };
  const carried = (body?: string): string => renderThreadCard({ ...card, body });
  const linked = (body?: string): string => renderLinkCard({ ...link, body });
  const converted = noteOf(RIGHT);

  it('leaves no copy when nobody wrote into it, neither under the note of the converter nor under the new card', () => {
    for (const [held, next] of [
      [carried(WRONG), converted],
      [linked(WRONG), converted],
      [carried(WRONG), carried(RIGHT)],
      [linked(WRONG), linked(RIGHT)],
      [renderThreadCard({ ...card, sender: undefined, body: WRONG }), converted],
    ] as const)
      expect(rewritten(held, next)).toEqual({ text: next, keepsOld: false });
  });

  it('gives its lines to the new text, with none of its own head', () => {
    for (const next of [carried(RIGHT), converted]) expect(rewritten(carried(`${WRONG}\n\nAsk Ana`), next)).toEqual({ text: `${next}\nAsk Ana\n`, keepsOld: true });
    expect(rewritten(linked(`${WRONG}\n\nAsk Ana`), linked(RIGHT))).toEqual({ text: `${linked(RIGHT)}\nAsk Ana\n`, keepsOld: true });
  });

  it('leaves a copy when somebody wrote into its head, also at the end of the line that says where the file came from', () => {
    const head = 'Carried by Ana  "B"  on 2026-05-12. The file is [Prices  "A" 1.csv](a.csv).';
    expect(carried(WRONG)).toContain(`\n${head}\n`);
    for (const [one, other] of [
      ['# Prices', '# My Prices'],
      [head, `${head} Ask Ben.`],
      [head, head.replace(' on ', ', says Ben, on ')],
      [head, head.replace('2026-05-12.', '2026-05-12, a Tuesday.')],
      [head, head.replace('(a.csv)', '(b.csv)')],
      [head, head.replace('on 2026', 'on Friday 2026')],
      [head, 'Ask Ben.'],
      [head, head.replace('on 2026-05-12.', 'on or about 2026-05-12.')],
    ] as const)
      for (const next of [converted, carried(RIGHT)]) expect(rewritten(carried(WRONG).replace(one, other), next)).toEqual({ text: next, keepsOld: true });
    expect(rewritten(linked(WRONG).replace('2026-05-12.', '2026-05-12. Ask Ben.'), linked(RIGHT)).keepsOld).toBe(true);
  });

  it('leaves a copy when somebody gave it a property', () => {
    for (const held of [carried(WRONG), linked(WRONG)]) {
      const own = held.replace('\n---\n', '\ncatégorie: mine\n---\n');
      for (const next of [converted, held.replace(WRONG, RIGHT)]) expect(rewritten(own, next)).toEqual({ text: next, keepsOld: true });
    }
  });

  it('with a changed value is told when the new card comes over it, not under the note of the converter', () => {
    const changed = linked(WRONG).replace('modified_by: Ana', 'modified_by: Ana, mine');

    expect([isCardOver(changed, converted), isCardOver(converted, linked(RIGHT)), isCardOver(changed, linked(RIGHT))]).toEqual([true, false, false]);
    expect([rewritten(changed, converted).keepsOld, rewritten(changed, linked(RIGHT)).keepsOld]).toEqual([false, true]);
  });

  it('takes the place of the note of the converter, which a run that was killed left, and tells what somebody wrote in it', () => {
    for (const next of [carried(RIGHT), linked(RIGHT)]) {
      expect(rewritten(converted, next)).toEqual({ text: next, keepsOld: false });
      expect(rewritten(`${converted}\nAsk Ben\n`, next)).toEqual({ text: `${next}\nAsk Ben\n`, keepsOld: true });
      for (const own of ['tags: a', 'my path: a']) expect(rewritten(converted.replace('\n---\n', `\n${own}\n---\n`), next)).toEqual({ text: next, keepsOld: true });
    }
  });

  it('that has its head more than once, as version 0.3.0 wrote it, is told with all of them', () => {
    const line = 'Carried by Ana  "B"  on 2026-05-12. The file is [Prices  "A" 1.csv](a.csv).';
    const held = carried(`# Prices  "A" 1.csv\n\n${line}\n\n${WRONG}\n\nAsk Ben`);
    expect(rewritten(held, carried(RIGHT))).toEqual({ text: `${carried(RIGHT)}\nAsk Ben\n`, keepsOld: true });
    expect(rewritten(held.replace(new RegExp(' on (2026.*\\n\\n\\|)'), ', says Ben, on $1'), carried(RIGHT)).keepsOld).toBe(true);
  });

  it('with a reason of version 0.3.0 in the place of a text gives way to the text, with the lines below it', () => {
    const REFUSED =
      'unrenderable: txt is not a convertible Office/text format. For formats Graph can render (rtf, …), upload the file to OneDrive and use `download-drive-item-as-pdf`.';
    const unread = { ...link, lastModified: undefined, modifiedBy: undefined, original: undefined };
    for (const [held, next] of [
      [renderThreadCard({ ...card, note: REFUSED }), carried(RIGHT)],
      [renderThreadCard({ ...card, sender: undefined, original: undefined }), converted],
      [renderThreadCard(card), carried(RIGHT)],
      [renderLinkCard({ ...unread, note: REFUSED }), linked(RIGHT)],
      [renderLinkCard(unread), converted],
    ] as const) {
      expect(rewritten(held, next)).toEqual({ text: next, keepsOld: false });
      expect(rewritten(`${held}\nAsk Ben\n`, next)).toEqual({ text: `${next}\nAsk Ben\n`, keepsOld: true });
      for (const own of ['tags: a', 'size: 5', 'my url: a']) expect(rewritten(held.replace('\n---\n', `\n${own}\n---\n`), next)).toEqual({ text: next, keepsOld: true });
      expect(rewritten(held.replace(/(on 2026-05-12\..*)/, '$1 Ask Ben.'), next)).toEqual({ text: next, keepsOld: true });
    }
  });

  it('does not say any more that a part is missing when it is there now', () => {
    const { text, keepsOld } = rewritten(renderLinkCard({ ...link, note: 'throttled: busy', body: WRONG }), linked(RIGHT));
    expect([text, keepsOld]).toEqual([linked(RIGHT), true]);
    const own = rewritten(renderLinkCard({ ...link, note: 'throttled: busy', body: `${WRONG}\n\nAsk Ben` }), linked(RIGHT));
    expect(own).toEqual({ text: `${linked(RIGHT)}\nAsk Ben\n`, keepsOld: true });
  });

  it('with a reason that nobody knows leaves a copy, but not when the new card says the same', () => {
    const busy = 'throttled: too many requests';
    expect(rewritten(renderThreadCard({ ...card, note: busy }), carried(RIGHT)).keepsOld).toBe(true);
    for (const render of [(body: string): string => renderThreadCard({ ...card, note: busy, body }), (body: string): string => renderLinkCard({ ...link, note: busy, body })]) {
      expect(rewritten(render(WRONG), render(RIGHT))).toEqual({ text: render(RIGHT), keepsOld: false });
      expect(rewritten(render(WRONG).replace(busy, `${busy}, mine`), render(RIGHT))).toEqual({ text: render(RIGHT), keepsOld: true });
      expect(rewritten(`${render(WRONG)}\nAsk Ben\n`, render(RIGHT)).text).toBe(`${render(RIGHT)}\nAsk Ben\n`);
    }
  });
});
