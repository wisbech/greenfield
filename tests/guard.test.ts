import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { touched } from "../adopt/.github/greenfield/guard.mjs";

const guard = join(import.meta.dir, "../adopt/.github/greenfield/guard.mjs");
const wf = (n: string) => readFileSync(join(import.meta.dir, "../adopt/.github/workflows", n), "utf8");

test("exact paths and folder prefixes match; the old name of a rename is just another path", () => {
  const list = "docs/keep.md\n.github/\n";
  expect(touched(["docs/keep.md", "docs/other.md"], list)).toEqual(["docs/keep.md"]);
  expect(touched([".github/workflows/x.yml", "src/a.ts"], list)).toEqual([".github/workflows/x.yml"]);
  expect(touched(["src/new.ts", ".github/old.yml"], list)).toEqual([".github/old.yml"]);
});

test("comments and blank lines are ignored, and a prefix does not match a sibling name", () => {
  expect(touched(["#x", ".githubx/a", ".github"], "# note\n\n.github/\n")).toEqual([]);
});

test("result is sorted and de-duplicated", () => {
  expect(touched(["b/y", "a/x", "b/y"], "a/\nb/\n")).toEqual(["a/x", "b/y"]);
});

test("script exits 0 when clean, 1 when touched, 2 when the list is unreadable", () => {
  const dir = mkdtempSync(join(tmpdir(), "gf-guard-"));
  try {
    const list = join(dir, "protected");
    writeFileSync(list, ".github/\n");
    const run = (file: string, input: string) =>
      Bun.spawnSync([process.execPath, guard, file], { stdin: Buffer.from(input) });
    expect(run(list, "src/a.ts\n").exitCode).toBe(0);
    const hit = run(list, ".github/workflows/x.yml\nsrc/a.ts\n");
    expect(hit.exitCode).toBe(1);
    expect(hit.stdout.toString()).toContain(".github/workflows/x.yml");
    expect(hit.stdout.toString()).not.toContain("src/a.ts");
    expect(run(join(dir, "missing"), "src/a.ts\n").exitCode).toBe(2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("both workflows judge from the base branch and use the subscription token only", () => {
  const guardYml = wf("greenfield-guard.yml");
  const review = wf("greenfield-review.yml");
  for (const t of [guardYml, review]) {
    expect(t).toContain("pull_request_target");
    expect(t).not.toContain("anthropic_api_key");
    expect(t).not.toContain("pull_request.head.ref");
    expect(t).not.toMatch(/^\s*ref:/m);
  }
  expect(review).toContain("timeout-minutes: 15");
  expect(review).toContain("--max-turns 20");
  expect(review).toContain("claude_code_oauth_token");
});
