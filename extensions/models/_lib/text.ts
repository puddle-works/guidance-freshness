/**
 * Turns markup into plain text that is safe to show, and dates into days.
 *
 * @module
 */

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
  pound: "£",
};

/** `text` with its character references decoded; one it doesn't know stays as it is. */
export function decode(text: string): string {
  return text.replace(
    /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]{2,10}));/g,
    (whole, dec, hex, name) => {
      if (name) return NAMED[name] ?? whole;
      const code = dec ? Number(dec) : parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    },
  );
}

/**
 * `text` as one line that can't do anything where it is shown: no control,
 * invisible or text-direction characters, no swamp expression, and at most
 * `max` characters.
 */
export function clean(text: string, max: number): string {
  const line = text.replace(/\s+/gu, " ").replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replaceAll("${{", "$ {{").trim();
  const chars = [...line];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : line;
}

/** A sentence, with the first link in it as the page wrote it. */
export interface Sentence {
  text: string;
  href: string | null;
}

/** The sentences of a piece of markup, in order. A block such as a paragraph ends one. */
export function sentences(html: string): Sentence[] {
  const hrefs: string[] = [];
  // A link becomes a mark no page can hold, so it survives the tags' removal.
  const marked = html.replace(/[\uE000\uE001]/g, "").replace(
    /<a\s(?:[^<>]{0,500}?\s)?href\s{0,9}=\s{0,9}(?:"([^"<>]*)"|'([^'<>]*)')[^<>]*>/gi,
    (_all, double, single) => {
      hrefs.push(decode(double ?? single).trim());
      return `\uE000${hrefs.length - 1}\uE001`;
    },
  );
  return marked
    .replace(
      /<\/?(?:p|div|li|ul|ol|h[1-6]|br|section|tr|td|th)\b[^<>]*>/gi,
      "\n",
    )
    .replace(/<[^<>]*>/g, "")
    .split("\n")
    .flatMap((block) => block.split(/(?<=[.!?])\s+/))
    .map((part) => {
      const link = /\uE000(\d+)\uE001/.exec(part);
      const bare = part.replace(/\uE000\d+\uE001/g, "");
      return {
        text: decode(bare).replace(/\s+/gu, " ").trim(),
        href: link ? hrefs[Number(link[1])] : null,
      };
    })
    .filter((s) => s.text !== "");
}

/** `href` as a full http or https address, or null when it isn't one. */
export function absolute(href: string | null, base: string): string | null {
  if (!href) return null;
  try {
    const url = new URL(href, base);
    return /^https?:$/.test(url.protocol) ? clean(url.href, 500) : null;
  } catch {
    return null;
  }
}

const LONDON = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  day: "numeric",
  month: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** `date` as its day in London, such as `7 Apr 2014`, with the time when asked. */
export function day(date: string, withTime = false): string {
  const p = Object.fromEntries(
    LONDON.formatToParts(new Date(date)).map((x) => [x.type, x.value]),
  );
  const text = `${Number(p.day)} ${MONTHS[Number(p.month) - 1]} ${p.year}`;
  return withTime ? `${text} ${p.hour}:${p.minute}` : text;
}

const ISO_DATE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/** Whether two dates are the same moment, however they are written, or both missing. */
export function sameDate(a: string | null, b: string | null): boolean {
  return a === b ||
    (a !== null && b !== null && Date.parse(a) === Date.parse(b));
}

/** `value` when it is a plain ISO date or time that can be read, else null. */
export function dateOrNull(value: unknown): string | null {
  return typeof value === "string" && ISO_DATE.test(value) &&
      !Number.isNaN(Date.parse(value))
    ? value
    : null;
}
