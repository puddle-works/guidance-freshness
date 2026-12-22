/**
 * @puddleworks/ncsc-guidance-freshness — NCSC guidance freshness and status tracker
 *
 * For a set list of ncsc.gov.uk and gov.uk guidance pages, record each page's
 * title, dates, version and any deprecated, withdrawn or superseded notice as a
 * snapshot, and answer what changed since the previous one, with plain page
 * reads and without calling a model.
 *
 * Out of scope:
 * - Finding new guidance pages or crawling collections
 * - Summarising what the guidance says
 * - Sites other than ncsc.gov.uk and gov.uk
 *
 * First drafted by puddleworks-factory from the app spec `ncsc-guidance-freshness`.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { answer } from "./_lib/answer.ts";
import {
  compare,
  type Compared,
  KINDS,
  type Snapshot,
  snapshotOf,
  SnapshotSchema,
} from "./_lib/compare.ts";
import { DetailsSchema } from "./_lib/details.ts";
import { parsePages } from "./_lib/pages.ts";
import { type Reading, readPages } from "./_lib/read.ts";

/** Settings fixed once per model instance by the builder, not the person running it. */
export const GlobalArgsSchema = z.object({
  pages: z.string().min(1).describe(
    "The guidance pages to check: full https addresses on www.ncsc.gov.uk or www.gov.uk, separated by spaces, commas or new lines. A phrase is answered for up to 6 pages; a longer list is checked with the workflow.",
  ),
});
/** The settings, as the run method receives them. */
export type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** Arguments for `run` — one per specification input. */
export const RunArgsSchema = z.object({});
/** The inputs of one run. */
export type RunArgs = z.infer<typeof RunArgsSchema>;

/** One page, as this run found it. */
export const PageSchema = z.object({
  page: z.string().describe("The address on the list."),
  address: z.string().describe("The address reached after redirects."),
  status: z.enum(["read", "unread"]),
  httpStatus: z.number().int().nullable().describe(
    "Null when there was no answer.",
  ),
  reason: z.string().nullable().describe("Why the page could not be read."),
  lastModified: z.string().nullable().describe(
    "The Last-Modified header. It never counts as a change.",
  ),
  details: DetailsSchema.nullable().describe("Null for a page not read."),
  change: z.enum(KINDS).describe("What happened to it since it was last read."),
  before: DetailsSchema.nullable().describe(
    "Its details when it was last read; null when it never was.",
  ),
});

/** One run's result: the answer as text, and every page behind it. */
export const ResultSchema = z.object({
  args: RunArgsSchema,
  items: z.array(z.object({ text: z.string() })).describe(
    "The whole answer as one item; none when no guidance changed and every page was read.",
  ),
  pages: z.array(PageSchema).describe("Every page on the list, in its order."),
  previousCheckAt: z.string().nullable().describe(
    "When the snapshot this run is compared with was taken; null when there is none.",
  ),
  ranAt: z.iso.datetime(),
});
/** One run's result, as written to the result resource. */
export type Result = z.infer<typeof ResultSchema>;

/** The most pages a phrase is answered for: at one read a second, more don't fit the router's wait. */
export const PHRASE_PAGES = 6;
/** Milliseconds after its start when a phrase's reads end. */
export const PHRASE_MS = 7500;

/** Reads every page on the list. It changes nothing; the method compares the pages and keeps them. */
export function run(_args: RunArgs, settings: GlobalArgs): Promise<Reading[]> {
  // Not an async function: a bad list should fail before anything is read.
  return readPages(parsePages(settings.pages), fetch);
}

/** The same for a phrase: whatever is not read by `deadline` is reported so. */
export function runForPhrase(
  settings: GlobalArgs,
  deadline: number,
): Promise<Reading[]> {
  return readPages(parsePages(settings.pages), fetch, deadline);
}

/** What the methods call. Tests swap these here to check the wiring without the real behaviour. */
export const behaviour = { run, runForPhrase };

interface MethodContext {
  globalArgs: GlobalArgs;
  logger?: {
    info: (message: string, values: Record<string, unknown>) => void;
  };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
  // swamp always gives these; the generated test, which stubs `run`, does not.
  modelType?: unknown;
  modelId?: string;
  createFileWriter?: (
    specName: string,
    name: string,
  ) => { writeText: (text: string) => Promise<{ name: string }> };
  dataRepository?: {
    getContent: (
      type: unknown,
      modelId: string,
      name: string,
    ) => Promise<Uint8Array | null>;
  };
}

/** Reads and writes the snapshot. */
function kept(context: MethodContext) {
  const { createFileWriter, dataRepository, modelType, modelId } = context;
  if (!createFileWriter || !dataRepository || modelId === undefined) {
    throw new Error("swamp gave this run no way to read or keep snapshots");
  }
  return {
    // Read as bytes: readResource would resolve page text that looks like a
    // vault reference.
    read: async (): Promise<Snapshot | "unreadable" | null> => {
      const bytes = await dataRepository.getContent(
        modelType,
        modelId,
        "snapshot",
      );
      if (bytes === null) return null;
      try {
        return SnapshotSchema.parse(
          JSON.parse(new TextDecoder().decode(bytes)),
        );
      } catch {
        return "unreadable";
      }
    },
    write: (snapshot: Snapshot) =>
      createFileWriter("snapshot", "snapshot").writeText(
        JSON.stringify(snapshot),
      ),
  };
}

function pageOf(
  { reading, known, kind }: Compared,
): z.infer<typeof PageSchema> {
  const read = reading.status === "read";
  return {
    page: reading.page,
    address: reading.address,
    status: reading.status,
    httpStatus: reading.httpStatus,
    reason: read ? null : reading.reason,
    lastModified: read ? reading.lastModified : null,
    details: read ? reading.details : null,
    change: kind,
    before: known?.details ?? null,
  };
}

/** Compares what was read with the snapshot, writes the answer, then keeps the new snapshot. */
async function finish(
  args: RunArgs,
  context: MethodContext,
  readings: Reading[],
  checkedAt: string,
) {
  const store = readings.length > 0 ? kept(context) : null;
  const found = await store?.read() ?? null;
  const unreadable = found === "unreadable";
  // A snapshot in which no page was ever read is nothing to compare with.
  const before = found === "unreadable" || found === null ||
      Object.keys(found.pages).length === 0
    ? null
    : found;
  const compared = compare(readings, before);
  const text = store
    ? answer(compared, before?.checkedAt ?? null, unreadable)
    : null;
  const result: Result = {
    args,
    items: text === null ? [] : [{ text }],
    pages: compared.map(pageOf),
    previousCheckAt: before?.checkedAt ?? null,
    ranAt: new Date().toISOString(),
  };
  // The answer first: if it can't be written, what changed stays new.
  const dataHandles = [await context.writeResource("result", "result", result)];
  if (store) {
    dataHandles.push(await store.write(snapshotOf(compared, checkedAt)));
  }
  context.logger?.info("Read {read} of {all} pages", {
    read: readings.filter((r) => r.status === "read").length,
    all: readings.length,
  });
  return { dataHandles };
}

const PURPOSE =
  "For a set list of ncsc.gov.uk and gov.uk guidance pages, record each page's title, dates, version and any deprecated, withdrawn or superseded notice as a snapshot, and answer what changed since the previous one.";

/** The `@puddleworks/ncsc-guidance-freshness` model: `run` checks the whole list, `runFromPhrase` a short one in time for a phrase. */
export const model = {
  type: "@puddleworks/ncsc-guidance-freshness",
  version: "2026.12.22.1",
  globalArguments: GlobalArgsSchema,
  resources: {
    result: {
      description:
        "One run's answer as text, and every page on the list with its title, dates, version, notice and Last-Modified header, or why it could not be read, beside its details when it was last read.",
      schema: ResultSchema,
      lifetime: "infinite" as const,
      garbageCollection: 100,
    },
  },
  files: {
    snapshot: {
      description:
        "What is known of every page on the list after one run, as JSON; the next run compares with the latest version. A page that could not be read keeps its last known details.",
      contentType: "application/json",
      lifetime: "infinite" as const,
      garbageCollection: 100,
    },
  },
  methods: {
    run: {
      description: `${PURPOSE} Checks the whole list, whatever its length.`,
      arguments: RunArgsSchema,
      execute: async (args: RunArgs, context: MethodContext) => {
        const checkedAt = new Date().toISOString();
        context.logger?.info("Checking the pages on the list", {});
        const readings = await behaviour.run(args, context.globalArgs);
        return await finish(args, context, readings, checkedAt);
      },
    },
    runFromPhrase: {
      description:
        `${PURPOSE} For a phrase, which has only seconds: checks a list of up to ${PHRASE_PAGES} pages, and for a longer one says to run the workflow.`,
      arguments: RunArgsSchema,
      execute: async (args: RunArgs, context: MethodContext) => {
        const start = Date.now();
        context.logger?.info("Checking the pages on the list for a phrase", {});
        const count = parsePages(context.globalArgs.pages).length;
        if (count > PHRASE_PAGES) {
          context.logger?.info("More than {most} pages, so none is read", {
            most: PHRASE_PAGES,
          });
          const result: Result = {
            args,
            items: [{
              text:
                `The list has ${count} pages. A phrase is answered for up to ${PHRASE_PAGES}. To check them all, run: swamp workflow run @puddleworks/ncsc-guidance-freshness`,
            }],
            pages: [],
            previousCheckAt: null,
            ranAt: new Date().toISOString(),
          };
          return {
            dataHandles: [
              await context.writeResource("result", "result", result),
            ],
          };
        }
        const readings = await behaviour.runForPhrase(
          context.globalArgs,
          start + PHRASE_MS,
        );
        return await finish(
          args,
          context,
          readings,
          new Date(start).toISOString(),
        );
      },
    },
  },
};
