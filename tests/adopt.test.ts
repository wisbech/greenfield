import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adopt } from "../src/adopt.ts";

const dirs: string[] = [];
const tmp = () => dirs[dirs.push(mkdtempSync(join(tmpdir(), "gf-adopt-"))) - 1];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function src(): string {
  const s = tmp();
  mkdirSync(join(s, ".github", "x"), { recursive: true });
  writeFileSync(join(s, ".github", "x", "a.yml"), "new a\n");
  writeFileSync(join(s, "b.txt"), "new b\n");
  return s;
}

function repo(): string {
  const r = tmp();
  Bun.spawnSync(["git", "init", "-q", r]);
  writeFileSync(join(r, "keep.txt"), "k\n");
  Bun.spawnSync(["git", "-C", r, "add", "."]);
  Bun.spawnSync(["git", "-C", r, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "i"]);
  return r;
}

test("lays every file into a clean repo", () => {
  const r = repo(), res = adopt(r, src());
  expect(res.code).toBe(0);
  expect(res.laid).toEqual([".github/x/a.yml", "b.txt"]);
  expect(readFileSync(join(r, ".github", "x", "a.yml"), "utf8")).toBe("new a\n");
});

test("an existing file is skipped and unchanged", () => {
  const r = repo();
  writeFileSync(join(r, "b.txt"), "mine\n");
  Bun.spawnSync(["git", "-C", r, "add", "."]);
  Bun.spawnSync(["git", "-C", r, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "b"]);
  const res = adopt(r, src());
  expect(res.skipped).toEqual(["b.txt (already exists)"]);
  expect(res.laid).toEqual([".github/x/a.yml"]);
  expect(readFileSync(join(r, "b.txt"), "utf8")).toBe("mine\n");
});

test("refuses a dirty tree", () => {
  const r = repo();
  writeFileSync(join(r, "untracked"), "x");
  const res = adopt(r, src());
  expect(res.code).toBe(2);
  expect(res.error).toMatch(/Commit or stash/);
  expect(res.laid).toEqual([]);
});

test("refuses a non-git directory", () => {
  expect(adopt(tmp(), src()).code).toBe(2);
});

test("run from a subfolder lays at the top level", () => {
  const r = repo();
  mkdirSync(join(r, "sub"));
  expect(adopt(join(r, "sub"), src()).laid).toEqual([".github/x/a.yml", "b.txt"]);
  expect(readFileSync(join(r, "b.txt"), "utf8")).toBe("new b\n");
});
