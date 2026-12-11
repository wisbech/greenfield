import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// gf-enter is the script that runs inside the container. HOME points at a scratch folder, so that running it here
// can never touch the real home folder.
const enter = (dir: string, env: Record<string, string>) =>
  Bun.spawnSync(["bash", "template/sandbox/gf-enter", "x"], { env: { PATH: process.env.PATH ?? "", HOME: dir, ...env } }).exitCode;

test("gf-enter stops with exit 97 when a guarded file or folder is writable", () => {
  const dir = mkdtempSync(join(tmpdir(), "gf-enter-"));
  const file = join(dir, "config");
  writeFileSync(file, "x");
  expect(enter(dir, { GF_GUARDS: file })).toBe(97);
  expect(enter(dir, { GF_GUARDS: dir })).toBe(97);
  chmodSync(file, 0o444);
  expect(enter(dir, { GF_GUARDS: file })).not.toBe(97);
});

test("gf-enter stops with exit 97 when a file that should be hidden is a real file", () => {
  const dir = mkdtempSync(join(tmpdir(), "gf-enter-"));
  const file = join(dir, ".env");
  writeFileSync(file, "SECRET=1");
  expect(enter(dir, { GF_HIDDEN: file })).toBe(97);
  expect(enter(dir, { GF_HIDDEN: "/dev/null" })).not.toBe(97);
});
