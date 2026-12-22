/**
 * Reads a page of gov.uk from the answer of its content API.
 *
 * @module
 */
import { type Details, MAX, type Notice } from "./details.ts";
import { absolute, clean, dateOrNull, sentences } from "./text.ts";

/** What the content API said: a page's details, where it moved to, or neither. */
export type GovukAnswer = { details: Details } | { movedTo: string } | null;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown) => typeof v === "string" ? v : "";

/** An ordinary page has an empty object here, not nothing. */
function notice(value: unknown, address: string): Notice | null {
  if (!isObject(value)) return null;
  const all = sentences(text(value.explanation).slice(0, 20_000));
  const since = dateOrNull(value.withdrawn_at);
  if (all.length === 0 && !since) return null;
  return {
    text: clean(all.map((s) => s.text).join(" "), MAX.notice) || "Withdrawn.",
    link: all.map((s) => absolute(s.href, address)).find((l) => l !== null) ??
      null,
    since,
  };
}

/** Where a redirect document sends the page: its own entry, else the longest one its path starts with. */
function destination(redirects: unknown, path: string): string | null {
  if (!Array.isArray(redirects)) return null;
  const entries = redirects.filter(isObject)
    .map((r) => ({ path: text(r.path), type: r.type, to: text(r.destination) }))
    .filter((r) => r.path && r.to)
    .filter((r) =>
      r.path === path ||
      (r.type === "prefix" && path.startsWith(`${r.path}/`))
    )
    .sort((a, b) => b.path.length - a.path.length);
  return entries[0]?.to ?? null;
}

/** Reads the API's answer for the page at `address`; null when it isn't one this knows. */
export function readGovuk(body: string, address: string): GovukAnswer {
  let page: unknown;
  try {
    page = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isObject(page)) return null;
  if (page.schema_name === "redirect") {
    const to = destination(page.redirects, new URL(address).pathname);
    return to ? { movedTo: to } : null;
  }
  const title = clean(text(page.title), MAX.title);
  if (!title) return null;
  return {
    details: {
      title,
      published: dateOrNull(page.first_published_at),
      // updated_at moves without an edit, so it is left alone.
      modified: dateOrNull(page.public_updated_at),
      reviewed: null,
      version: null,
      notice: notice(page.withdrawn_notice, address),
    },
  };
}
