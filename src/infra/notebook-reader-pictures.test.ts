import { describe, expect, it } from 'bun:test';
import type { LostPicture } from '../domain/notebook-pictures.ts';
import type { Notebook } from '../domain/onenote.ts';
import { ok } from '../domain/result.ts';
import { createNotebookReaderFromCall } from './notebook-reader-marcel.ts';

const MINE: Notebook = { id: 'nb', name: 'My notes', webUrl: '', site: undefined };
const ADDRESS = "https://graph.microsoft.com/v1.0/users\\('me'\\)/onenote/resources/1-a!2/$value";
const LEFT = `Text ![plan](${ADDRESS}) and ![](${ADDRESS} "Plan").`;

const lostIn = async (answer: unknown, notebook = MINE): Promise<ReadonlyArray<LostPicture>> => {
  const lost: LostPicture[] = [];
  const read = await createNotebookReaderFromCall(async () => ok(answer)).pageMarkdown(notebook, 'p1', (picture) => lost.push(picture));
  expect(read.ok).toBe(true);
  return lost;
};

describe('the pictures that the text of a notebook page does not hold', () => {
  it('are each told with the reason of the library, a refusal with the kind and the words of its answer', async () => {
    const missing = [
      { part: 'picture', reason: 'refused', name: ADDRESS, error: { type: 'api_error', status: 429, message: 'slow down' } },
      { part: 'picture', reason: 'refused', name: ADDRESS, error: { type: 'api_error', status: 403, message: 'accessDenied' } },
      { part: 'picture', reason: 'too-large', name: ADDRESS },
      { part: 'picture', reason: 'not-a-picture', name: ADDRESS },
    ];

    expect(await lostIn({ text: LEFT, missing })).toEqual([
      { reason: 'refused', answer: 'throttled: slow down', status: 429 },
      { reason: 'refused', answer: 'permanent: accessDenied', status: 403 },
      { reason: 'too-large' },
      { reason: 'not-a-picture' },
    ]);
  });

  it('are told without an answer when the refusal has none that can be read', async () => {
    const errors = [undefined, null, 'no', { type: 'api_error' }, { message: 'no' }];

    expect(await lostIn({ text: '', missing: errors.map((error) => ({ part: 'picture', reason: 'refused', error })) })).toEqual(errors.map(() => ({ reason: 'refused' })));
  });

  it('are told with the words alone when the refusal has no number', async () => {
    const error = { type: 'network_error', message: 'no answer' };

    expect(await lostIn({ text: '', missing: [{ part: 'picture', reason: 'refused', error }] })).toStrictEqual([{ reason: 'refused', answer: 'transient: no answer' }]);
  });

  it('leave out what is missing of another kind, and an entry that is none', async () => {
    expect(await lostIn({ text: '', missing: [{ part: 'replies', reason: 'refused' }, 'picture', null] })).toStrictEqual([]);
  });

  it('are found by the addresses left in the text, with no reason, when the library says nothing', async () => {
    expect(await lostIn({ text: LEFT })).toEqual([{ reason: 'unknown' }, { reason: 'unknown' }]);
  });

  it('are none in a page whose pictures came, or that only links to an address', async () => {
    expect(await lostIn({ text: `![plan](data:image/png;base64,AQID) and [the file](${ADDRESS}) and ![web](https://example.com/a.png)` })).toStrictEqual([]);
  });

  it('are not told for a page of a site, whose pictures the program never asks for', async () => {
    expect(await lostIn({ text: '<img src="https://graph.microsoft.com/v1.0/sites/s/onenote/resources/a/$value">' }, { ...MINE, site: { id: 's', name: 'Leads' } })).toStrictEqual(
      []
    );
  });
});
