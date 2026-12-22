/**
 * The list of pages to check, and which addresses may be read at all.
 *
 * @module
 */
import { clean } from "./text.ts";

/** The two sites this reads. */
export const NCSC = "www.ncsc.gov.uk";
/** The other site. */
export const GOVUK = "www.gov.uk";
/** Where gov.uk answers with a page's details as JSON. */
export const API = "/api/content";

/**
 * The public address of a page on one of the two sites, without its query,
 * fragment, closing slash or gov.uk's API prefix; null for any other address.
 */
export function pageAddress(text: string, base?: string): string | null {
  let url: URL;
  try {
    url = new URL(text, base);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" || url.port || url.username || url.password ||
    (url.hostname !== NCSC && url.hostname !== GOVUK)
  ) return null;
  let path = url.pathname;
  if (url.hostname === GOVUK && path.startsWith(`${API}/`)) {
    path = path.slice(API.length);
  }
  return `https://${url.hostname}${path.replace(/\/+$/, "")}`;
}

/** The addresses in the `pages` setting, once each. Any other entry is an error that names it. */
export function parsePages(setting: string): string[] {
  const entries = setting.split(/[\s,]+/).filter(Boolean);
  if (entries.length === 0) {
    throw new Error("The pages setting lists no page.");
  }
  return [
    ...new Set(entries.map((entry) => {
      const address = pageAddress(entry);
      if (address) return address;
      throw new Error(
        `The pages setting has "${
          clean(entry, 200)
        }", which is not an https address on ${NCSC} or ${GOVUK}.`,
      );
    })),
  ];
}
