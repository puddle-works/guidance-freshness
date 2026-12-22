/**
 * Compares the pages of this run with the snapshot before it.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { type Details, DetailsSchema } from "./details.ts";
import type { Reading } from "./read.ts";
import { sameDate } from "./text.ts";

/** What is known of a page: its details when it was last read. */
export const KnownSchema = z.object({
  address: z.string(),
  readAt: z.string(),
  lastModified: z.string().nullable(),
  details: DetailsSchema,
});
/** What is known of a page. */
export type Known = z.infer<typeof KnownSchema>;

/** One run's snapshot: what is known of every page on the list, by its address there. */
export const SnapshotSchema = z.object({
  checkedAt: z.string(),
  pages: z.record(z.string(), KnownSchema),
});
/** One run's snapshot. */
export type Snapshot = z.infer<typeof SnapshotSchema>;

/** What happened to a page since it was last read. */
export const KINDS = [
  "deprecated",
  "reviewed",
  "changed",
  "new",
  "same",
  "unread",
] as const;
/** What happened to a page. */
export type Kind = (typeof KINDS)[number];

/** A page of this run beside what was known of it. */
export interface Compared {
  reading: Reading;
  known: Known | null;
  kind: Kind;
}

function kindOf(before: Details, after: Details): Kind {
  const [was, is] = [before.notice, after.notice];
  if (is && (is.text !== was?.text || is.link !== was?.link)) {
    return "deprecated";
  }
  if (after.reviewed && !sameDate(before.reviewed, after.reviewed)) {
    return "reviewed";
  }
  return (was && !is) || before.title !== after.title ||
      before.version !== after.version ||
      (["published", "reviewed", "modified"] as const).some((date) =>
        !sameDate(before[date], after[date])
      )
    ? "changed"
    : "same";
}

/** Each page of this run beside the snapshot before it. The Last-Modified header and the address never count. */
export function compare(
  readings: Reading[],
  before: Snapshot | null,
): Compared[] {
  return readings.map((reading) => {
    const known = before && Object.hasOwn(before.pages, reading.page)
      ? before.pages[reading.page]
      : null;
    const kind = reading.status === "unread"
      ? "unread"
      : known === null
      ? "new"
      : kindOf(known.details, reading.details);
    return { reading, known, kind };
  });
}

/** The snapshot to keep: this run's details, and the last known ones of a page that was not read. */
export function snapshotOf(compared: Compared[], checkedAt: string): Snapshot {
  const pages: Record<string, Known> = {};
  for (const { reading, known } of compared) {
    if (reading.status === "read") {
      const { address, lastModified, details } = reading;
      pages[reading.page] = {
        address,
        readAt: checkedAt,
        lastModified,
        details,
      };
    } else if (known) pages[reading.page] = known;
  }
  return { checkedAt, pages };
}
