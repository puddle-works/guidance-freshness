/**
 * Tests of what @puddleworks/ncsc-guidance-freshness does, one or more per
 * acceptance criterion. The pages are made up, in the shape of the real markup;
 * nothing here uses the network.
 *
 * @module
 */
import {
  assert,
  assertEquals,
  assertMatch,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "jsr:@std/assert@1.0.19";
import { FakeTime } from "jsr:@std/testing@1.0.21/time";
import { stub } from "jsr:@std/testing@1.0.21/mock";
import { endsThePage, readNcsc } from "./_lib/ncsc.ts";
import { pageAddress, parsePages } from "./_lib/pages.ts";
import { MAX_BYTES, readPages } from "./_lib/read.ts";
import { clean, dateOrNull, day } from "./_lib/text.ts";
import { model, type Result, ResultSchema } from "./ncsc_guidance_freshness.ts";

const NOW = "2026-12-22T14:00:00.000Z";
const N = "https://www.ncsc.gov.uk";
const G = "https://www.gov.uk";
const DEPRECATED =
  `<p>These principles will be replaced by <a href="/collection/widgets" data-x="1">the NCSC’s Widget approach</a>. While these principles are now deprecated, they are kept. The blog <a href="/blogs/widgets">says more</a>.</p>`;

interface Page {
  title?: string;
  published?: string | null;
  reviewed?: string | null;
  version?: string | null;
  modified?: string;
  box?: string;
  text?: string;
}
/** A page of ncsc.gov.uk in the real markup's shape. */
function ncsc(p: Page = {}): string {
  const { title = "Using widgets", version = "1.0", box, text = "" } = p;
  const { published = "2018-07-15", reviewed = "2019-05-21" } = p;
  const time = (name: string, date: string | null) =>
    date
      ? `<div class="text-fl-sm"><h4 class="h6 uppercase">${name}</h4> <time datetime="${date}T12:00:00Z">a day</time></div>`
      : "";
  return `<!DOCTYPE html><html><head><title>${title} | National Cyber Security Centre</title>
    <script type="application/ld+json">{"@type": "Article","datePublished": "2018-07-15"${
    p.modified ? `,"dateModified": "${p.modified}"` : ""
  }}</script><style>h4{}</style></head><body><svg><title>icon</title></svg><h1>x</h1>${
    box
      ? `<div class="border border-l-4 border-l-snippet-accent mt-fl-md"><div class="p"><div>${box}</div></div></div>`
      : ""
  }<p>${text}</p>${time("Published", published)}${time("Reviewed", reviewed)}${
    version
      ? `<div class="text-fl-sm"><h4 class="h6">Version</h4> ${version}</div>`
      : ""
  }<h3>Related</h3><h4 class="h6">Published</h4> <time datetime="2026-05-27T12:00:00Z">27 May</time></body></html>`;
}
/** A page as gov.uk's content API gives it. An ordinary one has an empty notice. */
const govuk = (more: Record<string, unknown> = {}) => ({
  title: "Widget scheme: overview",
  schema_name: "publication",
  first_published_at: "2014-04-07T00:00:00+01:00",
  public_updated_at: "2026-03-13T16:20:49+00:00",
  updated_at: "2026-12-21T17:13:32+00:00",
  withdrawn_notice: {},
  ...more,
});
const moved = (path: string, destination: string, type = "exact") => ({
  title: null,
  schema_name: "redirect",
  redirects: [{ path, type, destination }],
});

const html = (body: string, headers: Record<string, string> = {}) => () =>
  new Response(body, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "last-modified": "Mon, 21 Dec 2026 10:14:35 GMT",
      ...headers,
    },
  });
const json = (value: unknown) => () =>
  new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json; charset=utf-8" },
  });
const status = (code: number, location?: string) => () =>
  new Response(null, { status: code, headers: location ? { location } : {} });
const never = () => new Promise<Response>(() => {});

type Site = Record<string, () => Response | Promise<Response>>;
/** A stand-in for fetch, with when each address was asked for, in ms from the start. */
function web(site: Site) {
  const start = Date.now();
  const asked: Array<[string, number]> = [];
  return {
    asked,
    fetch: (url: string) => {
      asked.push([url, Date.now() - start]);
      const page = site[url];
      if (!page) return Promise.reject(new TypeError(`no ${url} in this test`));
      return Promise.resolve(page());
    },
  };
}

const realTimeout = globalThis.setTimeout;
const realTurn = () => new Promise<void>((next) => realTimeout(next, 0));

/** Runs `work` on a fake clock, moving it on until the work is done. */
async function onClock<T>(time: FakeTime, work: Promise<T>): Promise<T> {
  let done = false;
  const ended = work.finally(() => done = true);
  ended.catch(() => {});
  for (let i = 0; !done && i < 500; i++) {
    // Whatever needs no waiting is done first, then the next timer is due.
    for (let turn = 0; turn < 5; turn++) await realTurn();
    if (!done) await time.nextAsync();
  }
  assert(done, "the work never ended");
  return await ended;
}

/** A swamp that keeps data between runs, and the runs. */
function swamp() {
  const files = new Map<string, string>();
  const order: string[] = [];
  const logged: string[] = [];
  let failResult = false;
  const context = (pages: string) => ({
    globalArgs: { pages },
    modelType: "t",
    modelId: "m",
    logger: { info: (message: string) => void logged.push(message) },
    writeResource: (
      spec: string,
      name: string,
      data: Record<string, unknown>,
    ) => {
      if (failResult) return Promise.reject(new Error("disk full"));
      order.push(spec);
      files.set("result", JSON.stringify(data));
      return Promise.resolve({ name });
    },
    createFileWriter: (spec: string, name: string) => ({
      writeText: (text: string) => {
        order.push(spec);
        files.set(name, text);
        return Promise.resolve({ name });
      },
    }),
    dataRepository: {
      getContent: (_type: unknown, _id: string, name: string) =>
        Promise.resolve(
          files.has(name) ? new TextEncoder().encode(files.get(name)) : null,
        ),
    },
  });
  async function check(
    site: Site,
    pages = Object.keys(site).join(" "),
    method: "run" | "runFromPhrase" = "run",
    at = NOW,
  ) {
    using time = new FakeTime(new Date(at));
    const net = web(site);
    using _fetch = stub(globalThis, "fetch", net.fetch as typeof fetch);
    await onClock(time, model.methods[method].execute({}, context(pages)));
    const result: Result = ResultSchema.parse(
      JSON.parse(files.get("result")!),
    );
    return { result, text: result.items[0]?.text ?? null, asked: net.asked };
  }
  return {
    files,
    order,
    logged,
    check,
    fail: (on: boolean) => failResult = on,
    snapshot: () => JSON.parse(files.get("snapshot")!),
  };
}
const A = `${N}/guidance/a`, B = `${N}/guidance/b`, C = `${N}/collection/c`;
const LATER = "2026-12-23T09:30:00.000Z";

// ---- AC1

Deno.test("AC1: the pages reviewed, changed or deprecated since the last run, each with its dates", async () => {
  const s = swamp();
  const P = `${G}/government/publications/widgets`;
  const API = `${G}/api/content/government/publications/widgets`;
  const pages = [A, B, C, P].join("\n");
  await s.check({
    [A]: html(ncsc({ title: "Alpha", modified: "2020-01-02" })),
    [B]: html(ncsc({ title: "Beta" })),
    [C]: html(ncsc({ title: "Gamma", reviewed: null })),
    [API]: json(govuk()),
  }, pages);
  const { text, asked, result } = await s.check(
    {
      [A]: html(
        ncsc({
          title: "Alpha",
          reviewed: "2026-12-01",
          modified: "2026-12-02",
          version: "1.1",
        }),
      ),
      [B]: html(ncsc({ title: "Beta &amp; more", version: null })),
      [C]: html(ncsc({ title: "Gamma", reviewed: null, box: DEPRECATED })),
      [API]: json(govuk()),
    },
    pages,
    "run",
    LATER,
  );
  assertEquals(
    text,
    `3 of 4 pages are different since the last check (2026-12-22 14:00 UTC).
Deprecated:
- Gamma
  ${C}
  published 15 Jul 2018, version 1.0
  new notice: "These principles will be replaced by the NCSC’s Widget approach. While these principles are now deprecated, they are kept." It points to ${N}/collection/widgets
Reviewed:
- Alpha
  ${A}
  published 15 Jul 2018, reviewed 1 Dec 2026 (was 21 May 2019), modified 2 Dec 2026 (was 2 Jan 2020), version 1.1 (was 1.0)
Changed:
- Beta & more
  ${B}
  published 15 Jul 2018, reviewed 21 May 2019, version no longer given (was 1.0)
  its title was "Beta"`,
  );
  assertEquals(asked.map(([url]) => url), [A, B, C, API]);
  assertEquals(result.pages.map((p) => p.change), [
    "reviewed",
    "changed",
    "deprecated",
    "same",
  ]);
  assertEquals(result.previousCheckAt, NOW);
});

Deno.test("AC1: each of a page's own dates, version and title is a change; the header and the address are not", async () => {
  const cases: Array<[string, Page, Page, string]> = [
    ["title", {}, { title: "Other" }, "changed"],
    ["published", {}, { published: "2018-07-16" }, "changed"],
    ["reviewed", {}, { reviewed: "2026-01-01" }, "reviewed"],
    ["a first reviewed", { reviewed: null }, {}, "reviewed"],
    ["reviewed gone", {}, { reviewed: null }, "changed"],
    [
      "modified",
      { modified: "2020-01-01" },
      { modified: "2020-01-02" },
      "changed",
    ],
    ["version", {}, { version: "2.0" }, "changed"],
    ["the text only", {}, { text: "another word" }, "same"],
  ];
  for (const [name, before, after, change] of cases) {
    const s = swamp();
    await s.check({ [A]: html(ncsc(before)) });
    const { result } = await s.check({ [A]: html(ncsc(after)) });
    assertEquals(result.pages[0].change, change, name);
  }
  const s = swamp();
  await s.check({ [A]: html(ncsc()) });
  const { text, result } = await s.check({
    [A]: status(301, "/guidance/b"),
    [B]: html(ncsc(), { "last-modified": "Tue, 22 Dec 2026 09:40:14 GMT" }),
  }, A);
  assertEquals(text, null);
  assertEquals(result.pages[0].address, B);
  assertEquals(result.pages[0].lastModified, "2026-12-22T09:40:14.000Z");
});

Deno.test("one moment written two ways is no change", async () => {
  const P = `${G}/x`, API = `${G}/api/content/x`;
  const s = swamp();
  await s.check({ [API]: json(govuk()) }, P);
  const { text } = await s.check({
    [API]: json(govuk({ public_updated_at: "2026-03-13T16:20:49Z" })),
  }, P);
  assertEquals(text, null);
});

Deno.test("two times on one day are both shown", async () => {
  const P = `${G}/x`, API = `${G}/api/content/x`;
  const s = swamp();
  await s.check({ [API]: json(govuk()) }, P);
  const { text } = await s.check({
    [API]: json(govuk({ public_updated_at: "2026-03-13T17:00:00+00:00" })),
  }, P);
  assertStringIncludes(
    text!,
    "modified 13 Mar 2026 17:00 (was 13 Mar 2026 16:20)",
  );
});

// ---- AC2

Deno.test("AC2: the first run lists every page with its dates and says there is no earlier snapshot", async () => {
  const s = swamp();
  const P = `${G}/x`, API = `${G}/api/content/x`;
  const { text, result } = await s.check({
    [A]: html(ncsc({ title: "Alpha" })),
    [C]: html(ncsc({ title: "Gamma", box: DEPRECATED })),
    [API]: json(govuk()),
  }, `${A}, ${C}, ${P}`);
  assertEquals(
    text,
    `There is no earlier snapshot to compare with. The 3 pages read today:
- Alpha
  ${A}
  published 15 Jul 2018, reviewed 21 May 2019, version 1.0
- Gamma
  ${C}
  published 15 Jul 2018, reviewed 21 May 2019, version 1.0
  deprecated: "These principles will be replaced by the NCSC’s Widget approach. While these principles are now deprecated, they are kept." It points to ${N}/collection/widgets
- Widget scheme: overview
  ${P}
  published 7 Apr 2014, modified 13 Mar 2026`,
  );
  assertEquals(result.previousCheckAt, null);
  assertEquals(Object.keys(s.snapshot().pages), [A, C, P]);
});

Deno.test("AC2: a first run that reads nothing leaves the next one a first run", async () => {
  const s = swamp();
  const { text } = await s.check({ [A]: status(503) });
  assertEquals(
    text,
    `There is no earlier snapshot to compare with. No page could be read.
Could not be read:
- ${A} (HTTP 503)`,
  );
  const next = await s.check({ [A]: html(ncsc()) });
  assertStringIncludes(next.text!, "There is no earlier snapshot");
});

// ---- AC3

Deno.test("AC3: a notice is reported when new or different, not again, and when it goes", async () => {
  const s = swamp();
  const box = (text: string) => ({ [A]: html(ncsc({ box: text })) });
  await s.check({ [A]: html(ncsc()) });
  const seen = async (text: string) => {
    const { result, text: said } = await s.check(box(text));
    return [result.pages[0].change, said] as const;
  };
  assertEquals((await seen(DEPRECATED))[0], "deprecated");
  assertEquals<unknown>(await seen(DEPRECATED), ["same", null]);
  const [change, said] = await seen(
    `<p>This guidance has been withdrawn.</p>`,
  );
  assertEquals(change, "deprecated");
  assertStringIncludes(
    said!,
    `changed notice: "This guidance has been withdrawn." It points to no page.`,
  );
  const [linked] = await seen(
    `<p>This guidance has been withdrawn.</p><p><a href='https://www.gov.uk/new'>See this</a></p>`,
  );
  assertEquals(linked, "deprecated");
  const [gone, saidGone] = await seen(`<p>Key recommendations</p>`);
  assertEquals(gone, "changed");
  assertStringIncludes(
    saidGone!,
    `its notice is gone; it said: "This guidance has been withdrawn."`,
  );
});

Deno.test("AC3: the page a notice points to", async () => {
  const link = async (box: string) => {
    const { result } = await swamp().check({ [A]: html(ncsc({ box })) });
    return result.pages[0].details!.notice?.link;
  };
  assertEquals(
    await link(
      `<p>First <a href="/no">no</a>. Superseded by <a class="b" href="../b?x=1&amp;y=2">b</a>.</p>`,
    ),
    `${N}/b?x=1&y=2`,
  );
  assertEquals(
    await link(
      `<p>This page is withdrawn.</p><p>See <a href="https://example.com/z">z</a></p>`,
    ),
    "https://example.com/z",
  );
  assertEquals(
    await link(
      `<p>This page is withdrawn. <a href="mailto:a@example.com">Ask</a></p>`,
    ),
    null,
  );
  assertEquals(await link(`<p>This page is withdrawn.</p>`), null);
});

Deno.test("AC3: a withdrawn gov.uk page, and an ordinary one", async () => {
  const P = `${G}/government/collections/widgets`;
  const API = `${G}/api/content/government/collections/widgets`;
  const s = swamp();
  const first = await s.check({ [API]: json(govuk()) }, P);
  assertEquals(first.result.pages[0].details!.notice, null);
  const { text } = await s.check({
    [API]: json(govuk({
      withdrawn_notice: {
        explanation:
          `<div class="govspeak"><p>This content has been moved: <a href="${N}/collection/c" class="govuk-link">${N}/collection/c</a></p>\n</div>`,
        withdrawn_at: "2016-06-09T13:30:13Z",
      },
    })),
  }, P);
  assertStringIncludes(
    text!,
    `new notice since 9 Jun 2016: "This content has been moved: ${N}/collection/c" It points to ${N}/collection/c`,
  );
  const bare = await swamp().check({
    [API]: json(
      govuk({ withdrawn_notice: { withdrawn_at: "2016-06-09T13:30:13Z" } }),
    ),
  }, P);
  assertEquals(bare.result.pages[0].details!.notice?.text, "Withdrawn.");
});

Deno.test("AC3: words that say the page itself is over", () => {
  for (
    const sentence of [
      "These principles will be replaced by the NCSC’s Cross domain approach and architecture.",
      "While these principles are now deprecated, they are retained.",
      "This guidance was withdrawn on 5 May 2026.",
      "This guidance has been superseded by the new collection.",
      "This cloud security guidance has now been withdrawn.",
      "This page is no longer maintained.",
      "This collection is being replaced.",
      "These design patterns have been formally deprecated.",
      "Please note: this document will soon be retired.",
      "This collection of guidance has been withdrawn.",
      "This version of the guidance has been superseded.",
      "This edition of our guidance has now been withdrawn.",
      "This guidance on cloud security principles has been withdrawn.",
      "The content on this page is no longer maintained.",
      "Please note that this page is no longer supported.",
      "Superseded by the cross domain collection.",
      "Withdrawn: see the new page",
      "Withdrawn 5 May 2026",
      "Withdrawn in May 2026",
      "Deprecated since May 2024",
      "Archived – see the new page",
      "Withdrawn.",
    ]
  ) assert(endsThePage(sentence), sentence);
});

Deno.test("AC3: words that don't", () => {
  for (
    const sentence of [
      "Key recommendations",
      "SSL is deprecated.",
      "All versions of SSL are deprecated and considered insecure.",
      "TLS 1.1 and 1.0 have also been deprecated by the IETF.",
      "These versions have been formally deprecated by the IETF.",
      "This guidance replaces the previous guidance.",
      "This guidance supersedes the 2018 version.",
      "This guidance explains why TLS 1.0 has been deprecated.",
      "This guidance is not deprecated.",
      "This guidance was updated on 5 May 2026.",
      "The algorithms in this guidance are deprecated.",
      "Some sections of this guidance have been withdrawn.",
      "This section of the guidance has been withdrawn.",
      "If this guidance is withdrawn, we will say so.",
      "This version of the protocol has been withdrawn.",
      "This guidance on TLS explains which versions have been withdrawn.",
      "This guidance on TLS says that SSL has been withdrawn.",
      "This guidance on TLS says SSL is deprecated.",
      "The algorithms on this page are no longer supported.",
      "If the content on this page is withdrawn, we will say so.",
      "This explains how pages are archived.",
      "Deprecated protocols should be disabled.",
      "Deprecated 3DES ciphers must be disabled.",
      "Deprecated in TLS 1.3, RC4 must be disabled.",
      "Retired devices must be wiped.",
      "Replaced parts should be destroyed.",
    ]
  ) assert(!endsThePage(sentence), sentence);
});

Deno.test("AC3: the words count only inside a notice box", async () => {
  const notice = async (page: Page) =>
    (await swamp().check({ [A]: html(ncsc(page)) })).result.pages[0].details!
      .notice;
  assertEquals(
    await notice({ text: "This guidance has been withdrawn." }),
    null,
  );
  assertEquals(
    await notice({
      box: "<h2>Key recommendations</h2><ul><li>Use TLS 1.3</li></ul>",
      text: "This guidance has been withdrawn.",
    }),
    null,
  );
  // A list item or heading ends a sentence even without a full stop.
  assertEquals(
    await notice({ box: "<h3>This page</h3><p>is withdrawn</p>" }),
    null,
  );
});

// ---- AC4

Deno.test("AC4: a page that can't be read is reported with why, and the others are still checked", async () => {
  const big = new Uint8Array(MAX_BYTES + 1);
  const cases: Array<[string, Site, string, number | null]> = [
    ["404", { [B]: status(404) }, "HTTP 404", 404],
    ["503", { [B]: status(503) }, "HTTP 503", 503],
    ["network", {}, "no answer", null],
    ["hangs", { [B]: never }, "no answer in time", null],
    [
      "body hangs",
      {
        [B]: () =>
          new Response(new ReadableStream(), {
            headers: { "content-type": "text/html" },
          }),
      },
      "no answer in time",
      null,
    ],
    [
      "PDF",
      { [B]: html("%PDF", { "content-type": "application/pdf" }) },
      "it is not a web page",
      200,
    ],
    [
      "too large",
      {
        [B]: () =>
          new Response(big, { headers: { "content-type": "text/html" } }),
      },
      "its answer is too large",
      null,
    ],
    [
      "loop",
      { [B]: status(302, B) },
      "it was redirected more than 3 times",
      302,
    ],
    [
      "outside",
      { [B]: status(301, "https://example.com/x") },
      `it moved to https://example.com/x, which is not an https address on www.ncsc.gov.uk or www.gov.uk`,
      301,
    ],
    [
      "not https",
      { [B]: status(301, "http://www.ncsc.gov.uk/b") },
      `it moved to http://www.ncsc.gov.uk/b, which is not an https address on www.ncsc.gov.uk or www.gov.uk`,
      301,
    ],
    [
      "no dates",
      {
        [B]: html(
          "<html><head><title>Just a moment...</title></head></html>",
        ),
      },
      "it was read, but no title and dates were found; its layout may have changed",
      200,
    ],
  ];
  await Promise.resolve();
  for (const [name, site, reason, code] of cases) {
    const s = swamp();
    const good = { [A]: html(ncsc()), [C]: html(ncsc({ title: "Gamma" })) };
    const pages = [A, B, C].join(" ");
    await s.check({ ...good, [B]: html(ncsc({ title: "Beta" })) }, pages);
    const { text, result } = await s.check({
      ...good,
      ...site,
      [C]: html(ncsc({ title: "Gamma", version: "2" })),
    }, pages);
    assertEquals(
      result.pages.map((p) => p.change),
      ["same", "unread", "changed"],
      name,
    );
    assertEquals(result.pages[1].reason, reason, name);
    assertEquals(result.pages[1].httpStatus, code, name);
    assertStringIncludes(
      text!,
      `Could not be read:\n- ${B} (${reason}); last read 22 Dec 2026`,
      name,
    );
  }
});

Deno.test("AC4: a page keeps its last known details until it is read again", async () => {
  const s = swamp();
  await s.check({ [A]: html(ncsc()), [B]: html(ncsc()) });
  await s.check(
    { [A]: html(ncsc()), [B]: status(500) },
    undefined,
    "run",
    LATER,
  );
  assertEquals(s.snapshot().pages[B].readAt, NOW);
  assertEquals(s.snapshot().pages[A].readAt, LATER);
  const same = await s.check({ [A]: html(ncsc()), [B]: html(ncsc()) });
  assertEquals(same.text, null);
  await s.check({ [A]: html(ncsc()), [B]: status(500) });
  const back = await s.check({
    [A]: html(ncsc()),
    [B]: html(ncsc({ version: "3" })),
  });
  assertStringIncludes(back.text!, "version 3 (was 1.0)");
});

Deno.test("AC4: moved gov.uk pages are followed", async () => {
  const api = (path: string) => `${G}/api/content${path}`;
  const read = async (page: string, site: Site) => {
    const { result, asked } = await swamp().check(site, page);
    return { ...result.pages[0], asked: asked.map(([url]) => url) };
  };
  // A redirect document, twice.
  const chain = await read(`${G}/one`, {
    [api("/one")]: json(moved("/one", "/two#part")),
    [api("/two")]: json(moved("/two", `${G}/three?a=b`)),
    [api("/three")]: json(govuk()),
  });
  assertEquals([chain.address, chain.details?.title], [
    `${G}/three`,
    "Widget scheme: overview",
  ]);
  // The API's own redirect, for a part of a guide, is already an API address.
  const part = await read(`${G}/guide/part`, {
    [api("/guide/part")]: status(303, api("/guide")),
    [api("/guide")]: json(govuk({ title: "Guide" })),
  });
  assertEquals([part.address, part.details?.title], [`${G}/guide`, "Guide"]);
  assertEquals(part.asked, [api("/guide/part"), api("/guide")]);
  // To the other site, which is read from its markup.
  const across = await read(`${G}/one`, {
    [api("/one")]: json(moved("/one", A)),
    [A]: html(ncsc()),
  });
  assertEquals([across.address, across.details?.version], [A, "1.0"]);
  const prefix = await read(`${G}/old/part`, {
    [api("/old/part")]: json(moved("/old", "/new", "prefix")),
    [api("/new")]: json(govuk()),
  });
  assertEquals(prefix.address, `${G}/new`);
  // Off both sites, nowhere, and an answer that isn't JSON.
  const off = await read(`${G}/one`, {
    [api("/one")]: json(moved("/one", "https://example.com/")),
  });
  assertMatch(off.reason!, /^it moved to https:\/\/example\.com\/, which/);
  for (const body of [json(moved("/other", "/two")), json([]), html("<p>")]) {
    const odd = await read(`${G}/one`, { [api("/one")]: body });
    assertMatch(odd.reason!, /its layout may have changed$/);
  }
});

Deno.test("a date the page doesn't give is not taken from a related page lower down", () => {
  const seen = (page: Page) => readNcsc(ncsc(page), A);
  assertEquals(seen({ published: null })?.published, null);
  assertEquals(seen({ published: null })?.reviewed, "2019-05-21T12:00:00Z");
  assertEquals(seen({ published: null, reviewed: null })?.published, null);
  assertEquals(seen({ published: null, reviewed: null })?.version, "1.0");
});

Deno.test("a page made to be slow to read is read quickly all the same", () => {
  for (
    const part of [
      "<h4 ",
      "<h4>",
      "<!--",
      "<script ",
      "<script>",
      "<title>",
      '<a class="',
      '<div class="border-l-snippet-accent">',
      '<div class="border-l-snippet-accent ',
      '<a href="',
      "border-l-snippet-accent",
      "this ",
      "this guidance on ",
      "this version of the ",
      " ",
    ]
  ) {
    const start = performance.now();
    const many = part.repeat(Math.ceil(1_000_000 / part.length));
    readNcsc(many, A);
    readNcsc(ncsc({ box: many }), A);
    const took = performance.now() - start;
    assert(took < 2000, `${part}: ${Math.round(took)} ms`);
  }
});

// ---- AC5

Deno.test("AC5: nothing changed gives no items, so the agreed sentence is the answer", async () => {
  const s = swamp();
  const site = {
    [A]: html(ncsc({ modified: "2020-01-01" })),
    [C]: html(ncsc({ box: DEPRECATED })),
  };
  await s.check(site);
  const { result } = await s.check(site);
  assertEquals(result.items, []);
  assertEquals(result.pages.length, 2);
});

Deno.test("AC5: with a page unread it is not said", async () => {
  const s = swamp();
  await s.check({ [A]: html(ncsc()), [B]: html(ncsc()) });
  const { text } = await s.check({ [A]: html(ncsc()), [B]: status(404) });
  assertEquals(
    text,
    `No guidance changed on the pages that were read.
Could not be read:
- ${B} (HTTP 404); last read 22 Dec 2026`,
  );
});

// ---- Pacing, and the phrase

Deno.test("requests start at least a second apart, redirects included, and a slow page holds nobody up", async () => {
  using time = new FakeTime(new Date(NOW));
  const net = web({
    [A]: never,
    [B]: status(301, "/guidance/d"),
    [`${N}/guidance/d`]: html(ncsc()),
    [C]: html(ncsc()),
  });
  const readings = await onClock(time, readPages([A, B, C], net.fetch));
  assertEquals(readings.map((r) => r.status), ["unread", "read", "read"]);
  assertEquals(net.asked.length, 4);
  net.asked.forEach(([url, at], i) => {
    if (i > 0) assert(at - net.asked[i - 1][1] >= 1000, `${url} at ${at}`);
  });
  assert(net.asked[3][1] < 3200, "the last start waited for the slow page");
});

Deno.test("a run logs that it starts, and a phrase that it reads nothing", async () => {
  const s = swamp();
  await s.check({ [A]: html(ncsc()) });
  assertEquals(s.logged, [
    "Checking the pages on the list",
    "Read {read} of {all} pages",
  ]);
  s.logged.length = 0;
  const seven = Array.from({ length: 7 }, (_, i) => `${N}/guidance/p${i}`);
  await s.check({}, seven.join(" "), "runFromPhrase");
  assertEquals(s.logged, [
    "Checking the pages on the list for a phrase",
    "More than {most} pages, so none is read",
  ]);
});

Deno.test("a phrase is answered for six pages, and reads nothing for seven", async () => {
  const urls = (n: number) =>
    Array.from({ length: n }, (_, i) => `${N}/guidance/p${i}`);
  const site = (n: number): Site =>
    Object.fromEntries(urls(n).map((u) => [u, html(ncsc())]));
  const s = swamp();
  const six = await s.check(site(6), undefined, "runFromPhrase");
  assertEquals(six.result.pages.map((p) => p.status), Array(6).fill("read"));
  const kept = s.files.get("snapshot");
  const seven = await s.check(site(7), undefined, "runFromPhrase");
  assertEquals(
    seven.text,
    "The list has 7 pages. A phrase is answered for up to 6. To check them all, run: swamp workflow run @puddleworks/ncsc-guidance-freshness",
  );
  assertEquals(seven.asked, []);
  assertEquals(s.files.get("snapshot"), kept);
  const all = await s.check(site(7));
  assertEquals(all.asked.length, 7);
});

Deno.test("a phrase answers what it has when its time is up", async () => {
  const s = swamp();
  const { result, asked } = await s.check(
    {
      [A]: never,
      [B]: html(ncsc()),
      [C]: status(302, C),
      [`${N}/d`]: html(ncsc()),
      [`${N}/e`]: html(ncsc()),
      [`${N}/f`]: never,
    },
    undefined,
    "runFromPhrase",
  );
  assertEquals(
    result.pages.map((p) => p.status === "read" ? "read" : p.reason),
    [
      "no answer in time",
      "read",
      "no answer in time",
      "read",
      "read",
      "no answer in time",
    ],
  );
  const took = Date.parse(result.ranAt) - Date.parse(NOW);
  assert(took >= 7000 && took <= 7600, `${took} ms`);
  assert(asked.every(([, at]) => at < 7500));
});

// ---- The list

Deno.test("the list takes spaces, commas and new lines, and each page once", () => {
  assertEquals(
    parsePages(
      ` ${A},${B}\n${A}#part ${A}/?q=1,\n\n${G}/api/content/x ${G}/x/ `,
    ),
    [A, B, `${G}/x`],
  );
});

Deno.test("any other address is refused by name", () => {
  for (
    const bad of [
      "http://www.ncsc.gov.uk/a",
      "https://ncsc.gov.uk/a",
      "https://www.ncsc.gov.uk.example.com/a",
      "https://example.com/www.ncsc.gov.uk",
      `https://${"someone"}@www.gov.uk/a`,
      "https://www.gov.uk:8443/a",
      "www.gov.uk/a",
      "file:///etc/hosts",
    ]
  ) {
    assertEquals(pageAddress(bad), null, bad);
    assertThrows(() => parsePages(`${A} ${bad}`), Error, `"${bad}"`);
  }
  assertThrows(() => parsePages(" , \n"), Error, "lists no page");
});

Deno.test("a bad list fails both methods before anything is read or kept", async () => {
  for (const method of ["run", "runFromPhrase"] as const) {
    const s = swamp();
    await assertRejects(
      () => s.check({}, "https://example.com/a", method),
      Error,
      `"https://example.com/a"`,
    );
    assertEquals(s.files.size, 0);
  }
});

// ---- What is kept

Deno.test("the answer is written before the snapshot, and a failed answer keeps the change new", async () => {
  const s = swamp();
  await s.check({ [A]: html(ncsc()) });
  assertEquals(s.order, ["result", "snapshot"]);
  const changed = { [A]: html(ncsc({ version: "2" })) };
  s.fail(true);
  await assertRejects(() => s.check(changed), Error, "disk full");
  s.fail(false);
  assertStringIncludes((await s.check(changed)).text!, "version 2 (was 1.0)");
});

Deno.test("an earlier snapshot that can't be read is said to be", async () => {
  for (const bad of ["not json", `{"checkedAt":"x"}`]) {
    const s = swamp();
    s.files.set("snapshot", bad);
    const { text } = await s.check({ [A]: html(ncsc()) });
    assertMatch(
      text!,
      /^The earlier snapshot can't be read, so there is nothing to compare with\. The 1 page read today:/,
    );
  }
});

Deno.test("a page added to the list is new, and one taken off is forgotten", async () => {
  const s = swamp();
  await s.check({ [A]: html(ncsc()) });
  const { text } = await s.check({
    [A]: html(ncsc()),
    [B]: html(ncsc({ title: "Beta" })),
  });
  assertEquals(
    text,
    `No guidance changed on the pages checked before.
New on the list, or read for the first time:
- Beta
  ${B}
  published 15 Jul 2018, reviewed 21 May 2019, version 1.0`,
  );
  await s.check({ [B]: html(ncsc({ title: "Beta" })) });
  assertEquals(Object.keys(s.snapshot().pages), [B]);
});

// ---- Text

Deno.test("page text is one safe, short line", async () => {
  assertEquals(
    clean("a\u202e\u0007\n b ${{ vault.get(x) }}", 100),
    "a b $ {{ vault.get(x) }}",
  );
  const { result, text } = await swamp().check({
    [A]: html(ncsc({
      title: `${"x".repeat(300)}`,
      box: `<p>This page is withdrawn ${"y".repeat(600)}</p>`,
    })),
  });
  const { title, notice } = result.pages[0].details!;
  assertEquals([[...title].length, [...notice!.text].length], [201, 501]);
  assert(!text!.includes("\uE000"));
});

Deno.test("only a plain ISO date is a date", () => {
  for (
    const good of [
      "2025-03-12",
      "2018-07-15T12:00:00Z",
      "2014-04-07T00:00:00+01:00",
      "2026-03-13T16:20:49.123Z",
    ]
  ) assertEquals(dateOrNull(good), good);
  for (
    const bad of [
      "2026-01-01 (${{ vault.get(a, b) }})",
      "2026-01-01\u001b[31m",
      "2026-13-01",
      "15 July 2018",
      "",
      null,
      20260101,
    ]
  ) assertEquals(dateOrNull(bad), null, String(bad));
});

Deno.test("dates are days in London", () => {
  assertEquals(day("2014-04-07T00:00:00+01:00"), "7 Apr 2014");
  assertEquals(day("2016-06-09T23:30:00Z"), "10 Jun 2016");
  assertEquals(day("2025-03-12"), "12 Mar 2025");
  assertEquals(day("2018-07-15T12:00:00Z"), "15 Jul 2018");
});
