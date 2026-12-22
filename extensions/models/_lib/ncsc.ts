/**
 * Reads a guidance page of ncsc.gov.uk from its markup, with fixed patterns.
 *
 * @module
 */
import { type Details, MAX, type Notice } from "./details.ts";
import {
  absolute,
  clean,
  dateOrNull,
  decode,
  type Sentence,
  sentences,
} from "./text.ts";

const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b";
const ENDED =
  "(?:deprecated|withdrawn|superseded|replaced|retired|archived|no longer (?:being )?(?:maintained|supported|current|updated))\\b";
const ADVERB = "(?:(?:now|also|since|soon|being|[a-z]+ly)\\s+)?";
const NOUN =
  "(?:guidance|guides?|pages?|principles?|patterns?|collections?|documents?|advice|publications?|content|articles?|framework)";

/** "These principles are now deprecated": the page is the subject, and the verb is passive. */
const OF_THE_PAGE = new RegExp(
  `\\b(?:this|these)\\s+(?:[\\w’'-]+\\s+){0,4}?${NOUN}\\s+` +
    `(?:is|are|was|were|(?:has|have)\\s+${ADVERB}been|will\\s+${ADVERB}be)\\s+${ADVERB}${ENDED}`,
  "i",
);
/** "Superseded by …", "Withdrawn 5 May 2026", "Withdrawn." */
const LEADING = new RegExp(
  `^${ENDED}(?:\\s+(?:by|on|since)\\b|\\s*:|\\s+[–—-]\\s|\\s+\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}|\\s+in\\s+(?:${MONTH}|\\d{4}\\b)|[.!]?$)`,
  "i",
);

/** Whether a sentence in a notice box says the page itself is deprecated, withdrawn or superseded. */
export function endsThePage(sentence: string): boolean {
  return OF_THE_PAGE.test(sentence) || LEADING.test(sentence);
}

/** The inside of each notice box, to the box's own closing tag. */
function boxes(html: string): string[] {
  const found: string[] = [];
  const open =
    /<([a-z][a-z0-9]*)\b[^>]*\sclass="(?:[^"]*\s)?border-l-snippet-accent(?:\s[^"]*)?"[^>]*>/gi;
  for (const start of html.matchAll(open)) {
    const from = start.index + start[0].length;
    const tag = new RegExp(`<(/?)${start[1]}\\b[^>]*>`, "gi");
    tag.lastIndex = from;
    let depth = 1;
    for (let m = tag.exec(html); m; m = tag.exec(html)) {
      depth += m[1] ? -1 : 1;
      if (depth === 0) {
        found.push(html.slice(from, m.index));
        break;
      }
    }
  }
  return found;
}

function notice(html: string, address: string): Notice | null {
  for (const box of boxes(html)) {
    const all = sentences(box);
    const saying = all.filter((s) => endsThePage(s.text));
    if (saying.length === 0) continue;
    const linked = (list: Sentence[]) =>
      list.map((s) => absolute(s.href, address)).find((l) => l !== null);
    return {
      text: clean(saying.map((s) => s.text).join(" "), MAX.notice),
      link: linked(saying) ?? linked(all) ?? null,
      since: null,
    };
  }
  return null;
}

/** The details of a page, or null when it has none of the dates and version this knows how to find. */
export function readNcsc(html: string, address: string): Details | null {
  // The page's own modified date is in a script, so it is read first.
  const jsonLd = [
    ...html.matchAll(
      /<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi,
    ),
  ].map((m) => m[1]).join("\n");
  const body = html.replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const time = (heading: string) =>
    dateOrNull(
      new RegExp(
        `<h4\\b[^>]*>\\s*${heading}\\s*</h4>\\s*<time\\b[^>]*\\sdatetime="([^"]*)"`,
        "i",
      ).exec(body)?.[1],
    );
  const published = time("Published");
  const reviewed = time("Reviewed");
  const version = clean(
    decode(/<h4\b[^>]*>\s*Version\s*<\/h4>\s*([^<]*)/i.exec(body)?.[1] ?? ""),
    MAX.version,
  ) || null;
  const title = clean(
    decode(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1] ?? ""),
    MAX.title,
  ).replace(/\s*\|\s*National Cyber Security Centre$/, "");
  if (!title || (!published && !reviewed && !version)) return null;
  return {
    title,
    published,
    reviewed,
    modified: dateOrNull(/"dateModified"\s*:\s*"([^"]*)"/.exec(jsonLd)?.[1]),
    version,
    notice: notice(body, address),
  };
}
