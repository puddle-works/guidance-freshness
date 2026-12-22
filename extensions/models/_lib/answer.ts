/**
 * Writes what a run found as text.
 *
 * @module
 */
import type { Compared, Kind } from "./compare.ts";
import type { Details, Notice } from "./details.ts";
import { day, sameDate } from "./text.ts";

const pagesText = (n: number) => `${n} page${n === 1 ? "" : "s"}`;
const minute = (date: string) =>
  `${new Date(date).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** `reviewed 21 Apr 2026 (was 13 Dec 2019)`; null when there is nothing to say. */
function dated(
  name: string,
  is: string | null,
  was: string | null | undefined,
  show: (value: string, full: boolean) => string,
  same: (a: string | null, b: string | null) => boolean = sameDate,
): string | null {
  if (was === undefined || same(was, is)) {
    return is && `${name} ${show(is, false)}`;
  }
  if (is === null) return `${name} no longer given (was ${show(was!, false)})`;
  if (was === null) return `${name} ${show(is, false)} (not given before)`;
  // Two times on one day read the same without the time.
  const full = show(is, false) === show(was, false);
  return `${name} ${show(is, full)} (was ${show(was, full)})`;
}

function noticeText(label: string, notice: Notice): string {
  const since = notice.since ? ` since ${day(notice.since)}` : "";
  return `${label}${since}: "${notice.text}" ${
    notice.link ? `It points to ${notice.link}` : "It points to no page."
  }`;
}

function noticeLine(is: Details, was: Details | undefined): string | null {
  const [now, before] = [is.notice, was?.notice];
  if (now) {
    const known = before && before.text === now.text &&
      before.link === now.link;
    return noticeText(
      !was || known ? "deprecated" : before ? "changed notice" : "new notice",
      now,
    );
  }
  return before ? `its notice is gone; it said: "${before.text}"` : null;
}

function pageLines({ reading, known }: Compared): string[] {
  if (reading.status === "unread") {
    const last = known ? `; last read ${day(known.readAt)}` : "";
    return [`- ${reading.page} (${reading.reason})${last}`];
  }
  const { page, address, details: is } = reading;
  const was = known?.details;
  const date = (value: string, full: boolean) => day(value, full);
  const dates = [
    dated("published", is.published, was?.published, date),
    dated("reviewed", is.reviewed, was?.reviewed, date),
    dated("modified", is.modified, was?.modified, date),
    dated(
      "version",
      is.version,
      was?.version,
      (value) => value,
      (a, b) => a === b,
    ),
  ].filter((part) => part !== null);
  return [
    `- ${is.title}`,
    `  ${page}${address === page ? "" : ` (now at ${address})`}`,
    `  ${dates.join(", ") || "no dates given"}`,
    ...(was && was.title !== is.title
      ? [`  its title was "${was.title}"`]
      : []),
    ...[noticeLine(is, was)].filter((l) => l !== null).map((l) => `  ${l}`),
  ];
}

const HEADINGS: Array<[Kind, string]> = [
  ["deprecated", "Deprecated:"],
  ["reviewed", "Reviewed:"],
  ["changed", "Changed:"],
  ["new", "New on the list, or read for the first time:"],
  ["unread", "Could not be read:"],
];

/**
 * The answer, or null when nothing is different and every page was read.
 * `previousCheckAt` is null when there is no earlier snapshot, and `unreadable`
 * says there was one that can't be read.
 */
export function answer(
  compared: Compared[],
  previousCheckAt: string | null,
  unreadable = false,
): string | null {
  const of = (kind: Kind) => compared.filter((c) => c.kind === kind);
  const section = (kind: Kind, heading: string) => {
    const lines = of(kind).flatMap(pageLines);
    return lines.length ? [heading, ...lines] : [];
  };
  const unread = of("unread").length;
  if (previousCheckAt === null) {
    const read = compared.length - unread;
    const why = unreadable
      ? "The earlier snapshot can't be read, so there is nothing to compare with."
      : "There is no earlier snapshot to compare with.";
    return [
      read
        ? `${why} The ${pagesText(read)} read today:`
        : `${why} No page could be read.`,
      ...of("new").flatMap(pageLines),
      ...section("unread", "Could not be read:"),
    ].join("\n");
  }
  const different = compared.length - unread - of("same").length;
  if (different + unread === 0) return null;
  const changed = different - of("new").length;
  const since = `since the last check (${minute(previousCheckAt)})`;
  return [
    changed
      ? `${changed} of ${pagesText(compared.length)} ${
        changed === 1 ? "is" : "are"
      } different ${since}.`
      : unread
      ? "No guidance changed on the pages that were read."
      : "No guidance changed on the pages checked before.",
    ...HEADINGS.flatMap(([kind, heading]) => section(kind, heading)),
  ].join("\n");
}
