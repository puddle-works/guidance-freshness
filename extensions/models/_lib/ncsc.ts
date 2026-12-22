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

// Words after "this" that make something else the subject: "This section of
// the guidance …", "This explains how pages …".
const WORD =
  "(?!(?:a|an|the|of|in|on|to|for|about|how|why|that|which|where|when|what|whether|if|any|some|all|means?)\\s)[\\w’'-]+\\s+";

// Not "sections of this guidance", nor "if this guidance …".
const NOT_AFTER =
  "(?<!\\b(?:of|in|on|by|to|from|with|for|about|if|when|until|unless|before|after|whether)\\s)\\b";
// "guidance on cloud security principles", but not "guidance on TLS says …".
const ABOUT =
  "(?:on|about|for)\\s+(?:(?!(?:says?|said|explains?|covers?|describes?|shows?|lists?|assumes?|notes?|that|which|where|when|how|why|what|if)\\s)[\\w’'-]+\\s+){1,6}?";

/** "These principles are now deprecated": the page is the subject, and the verb is passive. */
const OF_THE_PAGE = new RegExp(
  `${NOT_AFTER}(?:` +
    `(?:this|these)\\s+(?:(?:${WORD}){0,2}(?:collection|set|series|suite|version|edition)\\s+of\\s+(?:(?:the|our)\\s+)?)?(?:${WORD}){0,4}?${NOUN}\\s+(?:${ABOUT}(?=(?:has|have)\\s))?` +
    `|the\\s+(?:content|information|guidance|advice)\\s+(?:on|in)\\s+this\\s+(?:page|document|collection)\\s+)` +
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

const BOX = "border-l-snippet-accent";
// Limits that no real page comes near, so that a page made to be slow isn't.
const MAX_TAG = 2000;
const MAX_BOX = 20_000;
const MAX_BOXES = 20;

/** The inside of each notice box, to the box's own closing tag. */
function boxes(html: string): string[] {
  const found: string[] = [];
  let at = html.indexOf(BOX);
  for (let seen = 0; at !== -1 && seen < MAX_BOXES; seen++) {
    let next = at + BOX.length;
    const before = html.slice(Math.max(0, at - MAX_TAG), at);
    const open = before.lastIndexOf("<");
    const rest = html.slice(at, at + MAX_TAG).indexOf(">");
    if (open !== -1 && rest !== -1) {
      const tag = before.slice(open) + html.slice(at, at + rest + 1);
      const name = /^<([a-z][a-z0-9]*)\s/i.exec(tag)?.[1];
      const classes = /\sclass="([^"]*)"/i.exec(tag)?.[1].split(/\s+/);
      if (name && classes?.includes(BOX)) {
        const from = at + rest + 1;
        const inside = html.slice(from, from + MAX_BOX);
        let depth = 1;
        for (
          const m of inside.matchAll(new RegExp(`<(/?)${name}(?=[\\s>])`, "gi"))
        ) {
          depth += m[1] ? -1 : 1;
          if (depth > 0) continue;
          found.push(inside.slice(0, m.index));
          next = from + m.index;
          break;
        }
      }
    }
    at = html.indexOf(BOX, next);
  }
  return found;
}

/** The markup without its comments, scripts and styles, and the JSON-LD that was in the scripts. */
function parts(html: string): { body: string; jsonLd: string } {
  const start = /<!--|<(script|style)\b/gi;
  let body = "";
  let jsonLd = "";
  let at = 0;
  for (let m = start.exec(html); m; m = start.exec(html)) {
    body += html.slice(at, m.index);
    const end = m[1] ? new RegExp(`</${m[1]}\\s*>`, "gi") : /-->/g;
    end.lastIndex = start.lastIndex;
    const close = end.exec(html);
    // One that never ends takes the rest of the page with it.
    if (!close) return { body, jsonLd };
    if (m[1]) {
      const inside = html.slice(start.lastIndex, close.index);
      const tag = inside.slice(0, inside.indexOf(">") + 1);
      if (/application\/ld\+json/i.test(tag)) {
        jsonLd += inside.slice(tag.length) + "\n";
      }
    }
    at = start.lastIndex = end.lastIndex;
  }
  return { body: body + html.slice(at), jsonLd };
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
  // The page's own modified date is in a script, so scripts are read first.
  const { body, jsonLd } = parts(html);
  // The page's own dates are one run of h4 headings. Related pages come after
  // the next larger heading.
  const first = body.search(
    /<h4\b[^<>]*>\s*(?:Published|Reviewed|Version)\s*<\/h4>/i,
  );
  const own = first === -1
    ? ""
    : body.slice(first).split(/<h[1-3][\s>]/i, 1)[0];
  const time = (heading: string) =>
    dateOrNull(
      new RegExp(
        `<h4\\b[^<>]*>\\s*${heading}\\s*</h4>\\s*<time\\s(?:[^<>]{0,500}\\s)?datetime="([^"<>]*)"`,
        "i",
      ).exec(own)?.[1],
    );
  const published = time("Published");
  const reviewed = time("Reviewed");
  const version = clean(
    decode(/<h4\b[^<>]*>\s*Version\s*<\/h4>\s*([^<]*)/i.exec(own)?.[1] ?? ""),
    MAX.version,
  ) || null;
  const title = clean(
    decode(/<title\b[^<>]*>([^<]*)<\/title>/i.exec(body)?.[1] ?? ""),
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
