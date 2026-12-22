/**
 * Reads the listed pages with plain GETs: starts at least a second apart, and
 * a limit on time, size and redirects.
 *
 * @module
 */
import type { Details } from "./details.ts";
import { readGovuk } from "./govuk.ts";
import { readNcsc } from "./ncsc.ts";
import { API, GOVUK, NCSC, pageAddress } from "./pages.ts";
import { clean, dateOrNull } from "./text.ts";

/** Milliseconds between the starts of any two requests. */
export const GAP_MS = 1000;
/** Milliseconds one request may take, its body included. */
export const REQUEST_MS = 10_000;
/** The most bytes read of one answer. */
export const MAX_BYTES = 5_000_000;
/** The most redirects followed for one page. */
export const MAX_REDIRECTS = 3;

/** The part of `fetch` this uses, so that tests can stand in for it. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** A page as this run found it. */
export type Reading =
  & {
    /** The address on the list. */
    page: string;
    /** The address reached after redirects. */
    address: string;
    httpStatus: number | null;
  }
  & (
    | { status: "read"; lastModified: string | null; details: Details }
    | { status: "unread"; reason: string }
  );

/** Hands out turns whose starts are at least `GAP_MS` apart. A turn past `deadline` is refused. */
function pacer(deadline: number): () => Promise<boolean> {
  let last = -Infinity;
  let queue: Promise<unknown> = Promise.resolve();
  return () => {
    const turn = queue.then(async () => {
      for (;;) {
        const wait = last + GAP_MS - Date.now();
        if (Date.now() + Math.max(wait, 0) >= deadline) return false;
        if (wait <= 0) break;
        await new Promise((done) => setTimeout(done, wait));
      }
      last = Date.now();
      return true;
    });
    queue = turn;
    return turn;
  };
}

class TooLarge extends Error {}

async function bodyOf(response: Response): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new TooLarge();
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

interface Answer {
  status: number;
  location: string | null;
  type: string;
  lastModified: string | null;
  body: string;
}

/** One GET, with its body when the answer is a 200. Throws when there is no whole answer in time. */
async function get(url: string, fetch: Fetch, ms: number): Promise<Answer> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  const aborted = new Promise<never>((_, reject) =>
    stop.signal.addEventListener("abort", () => reject(new Error("time")))
  );
  aborted.catch(() => {});
  try {
    const answer = (async () => {
      const response = await fetch(url, {
        redirect: "manual",
        signal: stop.signal,
        headers: { "user-agent": "ncsc-guidance-freshness (swamp extension)" },
      });
      const { status, headers } = response;
      const seen = {
        status,
        location: headers.get("location"),
        type: headers.get("content-type") ?? "",
        lastModified: headers.get("last-modified"),
      };
      if (status === 200) return { ...seen, body: await bodyOf(response) };
      await response.body?.cancel();
      return { ...seen, body: "" };
    })();
    answer.catch(() => {});
    return await Promise.race([answer, aborted]);
  } finally {
    clearTimeout(timer);
  }
}

const LAYOUT =
  "it was read, but no title and dates were found; its layout may have changed";

/** Reads every page. One that can't be read has its reason; the others are read all the same. */
export function readPages(
  pages: string[],
  fetch: Fetch,
  deadline = Infinity,
): Promise<Reading[]> {
  const turn = pacer(deadline);

  async function readPage(page: string): Promise<Reading> {
    let address = page;
    let httpStatus: number | null = null;
    const unread = (reason: string): Reading => ({
      page,
      address,
      httpStatus,
      status: "unread",
      reason,
    });
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
      const { hostname, pathname } = new URL(address);
      const url = hostname === GOVUK
        ? `https://${GOVUK}${API}${pathname}`
        : address;
      httpStatus = null;
      if (!await turn()) return unread("no answer in time");
      let answer: Answer;
      try {
        answer = await get(
          url,
          fetch,
          Math.min(REQUEST_MS, deadline - Date.now()),
        );
      } catch (error) {
        return unread(
          error instanceof TooLarge
            ? "its answer is too large"
            : error instanceof Error && error.message === "time"
            ? "no answer in time"
            : "no answer",
        );
      }
      httpStatus = answer.status;
      let movedTo: string | null = null;
      if (answer.status >= 300 && answer.status < 400 && answer.location) {
        movedTo = answer.location;
      } else if (answer.status !== 200) {
        return unread(`HTTP ${answer.status}`);
      } else if (hostname === GOVUK) {
        const seen = readGovuk(answer.body, address);
        if (seen === null) return unread(LAYOUT);
        if ("movedTo" in seen) movedTo = seen.movedTo;
        else return read(seen.details, answer);
      } else {
        if (
          !/^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(answer.type)
        ) {
          return unread("it is not a web page");
        }
        const details = readNcsc(answer.body, address);
        return details ? read(details, answer) : unread(LAYOUT);
      }
      const next = pageAddress(movedTo, url);
      if (next === null) {
        return unread(
          `it moved to ${
            clean(movedTo, 200)
          }, which is not an https address on ${NCSC} or ${GOVUK}`,
        );
      }
      address = next;
    }
    return unread(`it was redirected more than ${MAX_REDIRECTS} times`);

    function read(details: Details, answer: Answer): Reading {
      const at = answer.lastModified ? Date.parse(answer.lastModified) : NaN;
      return {
        page,
        address,
        httpStatus,
        status: "read",
        lastModified: Number.isNaN(at)
          ? null
          : dateOrNull(new Date(at).toISOString()),
        details,
      };
    }
  }

  return Promise.all(pages.map(readPage));
}
