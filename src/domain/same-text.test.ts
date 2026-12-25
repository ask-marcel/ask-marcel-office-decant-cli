import { describe, expect, it } from 'bun:test';
import { sayingOf } from './same-text.ts';

const TEXT = 'Bring boots and a coat, for it rains on the hill';

describe('whether a mail says what an invitation says', () => {
  it('is yes for the same words, whatever marks and breaks stand between them', () => {
    expect(sayingOf('Hello,\n\nBring **boots** and a\ncoat, for it rains \\- on the hill\n\nNina')(TEXT)).toBe(true);
  });

  it.each([
    ['a word that goes on', 'see you in room 4', 'see you in room 42'],
    ['a word that begins earlier', 'late is the train', 'plate is the train'],
    ['another number', 'the budget is 1.5', 'the budget is 15'],
    ['another sign', 'the budget is -1', 'the budget is 1'],
    ['the minus sign of a printer', 'the budget is −1', 'the budget is 1'],
    ['more for less', 'for > 5 people', 'for < 5 people'],
    ['at least for at most', 'for ≥ 5 people', 'for ≤ 5 people'],
    ['the name of a language', 'written in C#', 'written in C'],
    ['another hour', 'we meet at 9:30', 'we meet at 9 30'],
    ['money for a percent', 'we keep 5 %', 'we keep 5 €'],
    ['another money', 'we keep 5 €', 'we keep 5 $'],
    ['an accent', 'see the cote', 'see the côte'],
    ['an accent that is a sign of its own', 'see the cote', 'see the cote\u0302'],
    ['a symbol that is missing', 'all is well ✅', 'all is well'],
  ])('is no for %s', (_what, ours, theirs) => {
    const mail = `${TEXT} ${theirs} ${TEXT}`;

    expect(sayingOf(mail)(`${TEXT} ${ours} ${TEXT}`)).toBe(false);
    expect(sayingOf(mail)(mail)).toBe(true);
  });

  it('is no for a text of less than eight words, which a mail can hold by chance', () => {
    expect(sayingOf('Please bring boots and a coat for all, Nina')('bring boots and a coat for all')).toBe(false);
    expect(sayingOf('Please bring boots and a coat for all, Nina')('Please bring boots and a coat for all')).toBe(true);
  });

  it('is no when the first or the last word is only a part of one in the mail', () => {
    expect(sayingOf(`re${TEXT}`)(TEXT)).toBe(false);
    expect(sayingOf(`${TEXT}s`)(TEXT)).toBe(false);
  });

  it('is yes for a list with another space after its dash, and for a link that Outlook wrapped in the mail', () => {
    const wrapped = 'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com%2Fagenda&data=05';

    expect(sayingOf(`${TEXT}\n- Venue\n- Budget\nsee ${wrapped}`)(`${TEXT}\n-Venue\n-Budget\nsee https://example.com/agenda`)).toBe(true);
  });

  it('is no with no mail', () => {
    expect(sayingOf('')(TEXT)).toBe(false);
  });

  const RULE = '_'.repeat(80);
  const block = (url: string): string => `${RULE}\nJoin: ${url}\nMeeting ID: 123\n${RULE}`;
  const LINK = 'https://teams.microsoft.com/meet/123?p=abc';

  it.each([
    ['in lines of its own', `${TEXT}\n${RULE}\nThe way in: ${LINK}\nHelp\n${RULE}\nNina`, true],
    ['at its end', `${TEXT}\nNina\n${LINK}`, true],
    ['inside a link', `${TEXT}\n[Join](${LINK})`, true],
    ['nowhere', `${TEXT}\nNina`, false],
    ['only as the start of another', `${TEXT}\n${LINK}def`, false],
  ])('a link to join has to be in the mail too: %s', (_where, mail, said) => {
    expect(sayingOf(mail)(`${TEXT}\n${block(LINK)}`)).toBe(said);
  });

  it('a very long run of addresses is read in a short time', () => {
    const started = performance.now();

    sayingOf('http://x.y/'.repeat(40_000))(TEXT);

    expect(performance.now() - started).toBeLessThan(5_000);
  });
});

describe('a number or a link in the text of an invitation', () => {
  const saysWith = (mail: string, text: string): boolean => sayingOf(`Bring boots and a coat for all of us ${mail}`)(`Bring boots and a coat for all of us ${text}`);

  it('is the same number only when each of its digits is, and the marks after it do not count', () => {
    expect(saysWith('1.2 5', '1.25')).toBe(false);
    expect(saysWith('at 10.30 **at** the lake', 'at 10.30 at the lake')).toBe(true);
  });

  it('keeps the sign before it, with a space and without', () => {
    expect(saysWith('5', '<5')).toBe(false);
    expect(saysWith('5', '< 5')).toBe(false);
  });

  it('is the same link when the invitation writes its address two times, in either kind of address', () => {
    for (const address of ['http://example.com/lake', 'https://example.com/lake']) expect(saysWith(address, `${address}<${address}>`)).toBe(true);
  });
});
