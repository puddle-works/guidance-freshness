/**
 * Tests of the recipe's pattern and tag: what it answers, what it leaves
 * alone, and which method it calls.
 *
 * @module
 */
import { assertEquals, assertMatch } from "jsr:@std/assert@1.0.19";
import { parse } from "jsr:@std/yaml@1.0.10";
import { model } from "./ncsc_guidance_freshness.ts";

const file = new URL(
  "../../workflows/workflow-ncsc-guidance-freshness-recipe.yaml",
  import.meta.url,
);
const workflow = parse(await Deno.readTextFile(file)) as {
  tags: { puddlerouterRecipe: string };
  jobs: Array<{ steps: Array<{ task: { methodName: string } }> }>;
};
const tag = JSON.parse(workflow.tags.puddlerouterRecipe);
// As the recipe engine compiles it: the whole turn, in any letter case.
const pattern = new RegExp(`^(?:${tag.pattern})$`, "i");

Deno.test("the recipe answers both agreed phrases, with or without closing punctuation", () => {
  for (const phrase of ["ncsc guidance changes", "check ncsc guidance"]) {
    for (const end of ["", ".", "...", "?", "!", " ?", "?!"]) {
      assertEquals(pattern.test(phrase + end), true, phrase + end);
    }
  }
  assertEquals(pattern.test("NCSC guidance changes?"), true);
});

Deno.test("other sentences are left alone", () => {
  for (
    const text of [
      "ncsc guidance",
      "ncsc guidance changes since May",
      "what are the ncsc guidance changes",
      "check ncsc guidance on TLS",
      "check the ncsc guidance",
      "check ncsc guidance changes",
    ]
  ) assertEquals(pattern.test(text), false, text);
});

Deno.test("the recipe shows the answer's text, and the agreed empty answer", () => {
  assertEquals(tag.each, { path: "items", line: "{text}" });
  assertEquals(tag.template, "{lines}");
  assertEquals(tag.empty, "No guidance changed since the last check.");
  assertEquals(tag.dataName, "result");
  assertMatch(tag.source.url, /5fafe6e2-be57-4c73-929d-604e5b4242d1$/);
  assertEquals(tag.source.version, 1);
  const { methodName } = workflow.jobs[0].steps[0].task;
  assertEquals(methodName, "runFromPhrase");
  assertEquals(methodName in model.methods, true);
});
