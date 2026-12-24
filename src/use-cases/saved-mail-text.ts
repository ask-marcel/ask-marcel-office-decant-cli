import type { MimeMessage } from '../domain/mime.ts';
import type { Result } from '../domain/result.ts';
import { unwrapSafelinks } from '../domain/safelink.ts';
import { namedPictures } from '../domain/saved-mail.ts';

// Turns the HTML of a mail into markdown, the way the body of any other mail is.
export type HtmlToMarkdown = (html: string) => Promise<Result<string, unknown>>;

// The text of a saved mail for its note. A mail written in HTML alone is read as a mail body is; when that gives
// nothing, its HTML stays as it came, so no word is lost. Outlook's wrapper comes off each link.
export const savedMailText = async (mail: MimeMessage, toMarkdown: HtmlToMarkdown | undefined): Promise<string> => {
  if (mail.rich === undefined) return unwrapSafelinks(mail.text);
  const read = await toMarkdown?.(mail.rich.html);
  const body = read?.ok === true ? read.value.trim() : '';
  return unwrapSafelinks(body.length === 0 ? mail.text : `${mail.rich.head}\n\n${namedPictures(body, mail.parts)}`.trim());
};
