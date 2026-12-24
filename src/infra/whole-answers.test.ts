import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import type { GraphAnswer, GraphOfBytes } from './whole-answers.ts';
import { withWholeAnswers } from './whole-answers.ts';

const FILE = '/drives/b!1/items/01A';
const CONTENT = `${FILE}/content`;
const REDIRECT = 'https://tenant.sharepoint.com/download?tempauth=one';
const PICTURE = 'https://eu-api.asm.skype.com/v1/objects/0-weu-1/views/imgo';

const bytes = (size: number): GraphAnswer =>
  ok({
    contentType: 'application/pdf',
    size,
    base64: Buffer.alloc(size, 65).toString('base64'),
  });

const EMPTY_TEXT = ok({ contentType: 'text/html', size: 0, text: '' });

type Given = {
  readonly meta?: GraphAnswer;
  readonly content?: ReadonlyArray<GraphAnswer>;
  readonly followed?: ReadonlyArray<GraphAnswer>;
  readonly picture?: GraphAnswer;
};

// A graph that answers from its lists in turn, the last answer again when they run out, and keeps every address asked.
const graphOf = (given: Given): { readonly graph: GraphOfBytes; readonly asked: string[] } => {
  const asked: string[] = [];
  const turns = (answers: ReadonlyArray<GraphAnswer> | undefined): ((address: string) => Promise<GraphAnswer>) => {
    const left = [...(answers ?? [])];
    return async (address) => {
      asked.push(address);
      return (left.length > 1 ? left.shift() : left[0]) ?? err({ type: 'api_error', status: 404, message: 'no answer given' });
    };
  };
  const only = (answer: GraphAnswer | undefined): ReadonlyArray<GraphAnswer> => (answer === undefined ? [] : [answer]);
  return {
    graph: {
      get: turns(only(given.meta)),
      getBinary: turns(given.content),
      fetchUrl: turns(given.followed),
      teamsChatMedia: turns(only(given.picture)),
    },
    asked,
  };
};

const readerOf = (given: Given): { readonly graph: GraphOfBytes; readonly asked: string[] } => {
  const { graph, asked } = graphOf(given);
  return { graph: withWholeAnswers(graph) as GraphOfBytes, asked };
};

// The way the library downloads a file: its metadata, its content, and the address the content redirects to.
const download = async (graph: GraphOfBytes, path = CONTENT): Promise<GraphAnswer> => {
  await graph.get(FILE);
  await graph.getBinary(path);
  return graph.fetchUrl(REDIRECT);
};

const TO_REDIRECT = [ok({ '@microsoft.graph.downloadUrl': REDIRECT })];

const nothing = (what: string): GraphAnswer =>
  err({
    type: 'network_error',
    message: `Microsoft answered with 0 bytes for ${what}`,
  });

describe('an answer of Microsoft that carries no bytes', () => {
  it('for a file with a size is a read that failed, on the redirect as on the content itself', async () => {
    const redirected = readerOf({
      meta: ok({ size: 48_213 }),
      content: TO_REDIRECT,
      followed: [bytes(0)],
    });
    const direct = readerOf({
      meta: ok({ size: 48_213 }),
      content: [EMPTY_TEXT],
    });

    expect(await download(redirected.graph)).toEqual(nothing('a file of 48213 bytes'));
    expect(await direct.graph.getBinary(CONTENT)).toEqual(nothing('a file of 48213 bytes'));
    expect(direct.asked).toEqual([CONTENT, FILE]);
  });

  it('for a file whose size is 0 stands: the file is really empty', async () => {
    const { graph } = readerOf({
      meta: ok({ size: 0 }),
      content: TO_REDIRECT,
      followed: [bytes(0)],
    });

    expect(await download(graph)).toEqual(bytes(0));
  });

  it('for a file whose size Microsoft does not say is a read that failed', async () => {
    const { graph } = readerOf({
      meta: ok({ name: 'Plan.pdf' }),
      content: [bytes(0)],
    });

    expect(await graph.getBinary(CONTENT)).toEqual(nothing('a file'));
  });

  it('hands back why the size could not be asked for', async () => {
    const busy = err({
      type: 'api_error' as const,
      status: 429,
      message: 'Graph is busy',
      retryAfterSeconds: 7,
    });
    const { graph } = readerOf({ meta: busy, content: [bytes(0)] });

    expect(await graph.getBinary(CONTENT)).toEqual(busy);
  });

  it('for the PDF or the text that Microsoft renders of a file is a read that failed, also of a file in the drive of the user', async () => {
    const { graph } = readerOf({
      meta: ok({ size: 900 }),
      content: [bytes(0)],
    });

    expect(await graph.getBinary(`${CONTENT}?format=pdf`)).toEqual(nothing('a file of 900 bytes'));
    expect(await graph.getBinary('/me/drive/items/01T/content?format=pdf')).toEqual(nothing('a file of 900 bytes'));
  });

  it('for a page of a notebook, a picture of a chat or an attached email is a read that failed, with no size to ask for', async () => {
    const { graph, asked } = readerOf({
      content: [EMPTY_TEXT],
      picture: bytes(0),
    });

    expect(await graph.getBinary('/sites/s-1/onenote/pages/p-1/content')).toEqual(nothing('a page of a notebook'));
    expect(await graph.teamsChatMedia?.(PICTURE)).toEqual(nothing('a picture'));
    expect(await graph.getBinary('/me/messages/m-1/attachments/a-1/$value')).toEqual(nothing('an item'));
    expect(asked).toEqual(['/sites/s-1/onenote/pages/p-1/content', PICTURE, '/me/messages/m-1/attachments/a-1/$value']);
  });
});

describe('an answer of Microsoft that carries fewer bytes than the file has', () => {
  it('is asked for again, and the whole file is what counts', async () => {
    const { graph, asked } = readerOf({
      meta: ok({ size: 900 }),
      content: TO_REDIRECT,
      followed: [bytes(400), bytes(900)],
    });

    expect(await download(graph)).toEqual(bytes(900));
    expect(asked).toEqual([FILE, CONTENT, REDIRECT, REDIRECT]);
  });

  it('is a read that failed when the second answer has another length and is short too', async () => {
    const { graph } = readerOf({
      meta: ok({ size: 900 }),
      content: TO_REDIRECT,
      followed: [bytes(400), bytes(500)],
    });

    expect(await download(graph)).toEqual(
      err({
        type: 'network_error',
        message: 'Microsoft answered with 400 and then 500 bytes for a file of 900 bytes',
      })
    );
  });

  it('stands when Microsoft gives the same length two times: SharePoint lists some Office files larger than it sends them', async () => {
    const { graph } = readerOf({
      meta: ok({ size: 900 }),
      content: TO_REDIRECT,
      followed: [bytes(880), bytes(880)],
    });

    expect(await download(graph)).toEqual(bytes(880));
  });

  it('is a read that failed when the second answer is a refusal', async () => {
    const refused = err({
      type: 'api_error' as const,
      status: 503,
      message: 'busy',
    });
    const { graph } = readerOf({
      meta: ok({ size: 900 }),
      content: TO_REDIRECT,
      followed: [bytes(400), refused],
    });

    expect(await download(graph)).toEqual(refused);
  });

  it('is not measured for what Microsoft renders of the file, nor for a file as long as its size or longer', async () => {
    const rendered = readerOf({
      meta: ok({ size: 900 }),
      content: TO_REDIRECT,
      followed: [bytes(400), bytes(1)],
    });
    const whole = readerOf({
      meta: ok({ size: 900 }),
      content: TO_REDIRECT,
      followed: [bytes(900), bytes(1)],
    });
    const longer = readerOf({
      meta: ok({ size: 900 }),
      content: TO_REDIRECT,
      followed: [bytes(950), bytes(1)],
    });

    expect(await download(rendered.graph, `${CONTENT}?format=pdf`)).toEqual(bytes(400));
    expect(await download(whole.graph)).toEqual(bytes(900));
    expect(await download(longer.graph)).toEqual(bytes(950));
    expect(whole.asked).toEqual([FILE, CONTENT, REDIRECT]);
  });
});

// The library gives a text as words: it counts their bytes without a byte order mark, and it counts
// 3 bytes for each byte that is no UTF-8.
const words = (text: string): GraphAnswer => ok({ contentType: 'text/plain', size: Buffer.byteLength(text), text });

describe('a text file that comes at most a byte order mark shorter than its size', () => {
  it('is whole when it holds the mark alone', async () => {
    const { graph, asked } = readerOf({ meta: ok({ size: 3 }), content: TO_REDIRECT, followed: [words('')] });

    expect(await download(graph)).toEqual(words(''));
    expect(asked).toEqual([FILE, CONTENT, REDIRECT, FILE]);
  });

  it('is whole when it holds the mark and words, and is asked for one time', async () => {
    const { graph, asked } = readerOf({ meta: ok({ size: 8 }), content: TO_REDIRECT, followed: [words('Hello')] });

    expect(await download(graph)).toEqual(words('Hello'));
    expect(asked).toEqual([FILE, CONTENT, REDIRECT]);
  });

  it('is whole when a byte that is no UTF-8 makes up for a part of the mark', async () => {
    const { graph, asked } = readerOf({ meta: ok({ size: 9 }), content: TO_REDIRECT, followed: [words('Hello\uFFFD')] });

    expect(await download(graph)).toEqual(words('Hello\uFFFD'));
    expect(asked).toEqual([FILE, CONTENT, REDIRECT]);
  });

  it('is asked for again when more than the mark is missing', async () => {
    const { graph, asked } = readerOf({ meta: ok({ size: 9 }), content: TO_REDIRECT, followed: [words('Hello'), words('Hello you')] });

    expect(await download(graph)).toEqual(words('Hello you'));
    expect(asked).toEqual([FILE, CONTENT, REDIRECT, REDIRECT]);
  });

  it('is a read that failed when it is empty and its size is no mark, or when Microsoft rendered it', async () => {
    const small = readerOf({ meta: ok({ size: 2 }), content: TO_REDIRECT, followed: [words('')] });
    const large = readerOf({ meta: ok({ size: 4 }), content: TO_REDIRECT, followed: [words('')] });
    const rendered = readerOf({ meta: ok({ size: 3 }), content: [words('')] });

    expect(await download(small.graph)).toEqual(nothing('a file of 2 bytes'));
    expect(await download(large.graph)).toEqual(nothing('a file of 4 bytes'));
    expect(await rendered.graph.getBinary(`${CONTENT}?format=html`)).toEqual(nothing('a file of 3 bytes'));
  });

  it('is a rule for text only: a file of another kind is read again, and fails with 0 bytes', async () => {
    const empty = readerOf({ meta: ok({ size: 3 }), content: TO_REDIRECT, followed: [bytes(0)] });
    const short = readerOf({ meta: ok({ size: 8 }), content: TO_REDIRECT, followed: [bytes(5), bytes(8)] });

    expect(await download(empty.graph)).toEqual(nothing('a file of 3 bytes'));
    expect(await download(short.graph)).toEqual(bytes(8));
  });
});

describe('every other answer', () => {
  it('passes as it came: a refusal, an address nobody was sent to, and an answer without a size', async () => {
    const refused = err({
      type: 'api_error' as const,
      status: 403,
      message: 'accessDenied',
    });
    const { graph } = readerOf({
      content: [refused],
      followed: [bytes(0)],
      picture: ok({ odd: true }),
    });

    expect(await graph.getBinary(CONTENT)).toEqual(refused);
    expect(await graph.fetchUrl('https://tenant.sharepoint.com/other')).toEqual(bytes(0));
    expect(await graph.teamsChatMedia?.(PICTURE)).toEqual(ok({ odd: true }));
  });

  it('a graph with no bytes to give is handed on as it is, and one without chat pictures gets none', () => {
    const { graph } = graphOf({});
    const without = {
      get: graph.get,
      getBinary: graph.getBinary,
      fetchUrl: graph.fetchUrl,
    };

    expect(withWholeAnswers('write graph')).toBe('write graph');
    expect(withWholeAnswers(null)).toBeNull();
    for (const lacking of ['get', 'getBinary', 'fetchUrl']) {
      const partial = { ...without, [lacking]: undefined };
      expect(withWholeAnswers(partial)).toBe(partial);
    }
    expect(Object.keys(withWholeAnswers(without) as object).sort((a, b) => a.localeCompare(b))).toEqual(['fetchUrl', 'get', 'getBinary']);
  });
});
