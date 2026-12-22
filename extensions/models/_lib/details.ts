/**
 * What is kept of a page, whichever site it is on.
 *
 * @module
 */
import { z } from "npm:zod@4";

/** The most characters kept of a title and of a notice. */
export const MAX = { title: 200, notice: 500, version: 50 };

/** A page's own words that it is deprecated, withdrawn or superseded. */
export const NoticeSchema = z.object({
  text: z.string(),
  link: z.string().nullable().describe("The page the notice points to."),
  since: z.string().nullable().describe("When gov.uk says it was withdrawn."),
});
/** A page's own notice. */
export type Notice = z.infer<typeof NoticeSchema>;

/** What a page says about itself. */
export const DetailsSchema = z.object({
  title: z.string(),
  published: z.string().nullable(),
  reviewed: z.string().nullable(),
  modified: z.string().nullable().describe(
    "The modified date the page itself gives; not the Last-Modified header.",
  ),
  version: z.string().nullable(),
  notice: NoticeSchema.nullable(),
});
/** What a page says about itself. */
export type Details = z.infer<typeof DetailsSchema>;
