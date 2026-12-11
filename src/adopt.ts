import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";

export function adopt(dir: string, src: string): { code: number; laid: string[]; skipped: string[]; error?: string } {
  const out = { code: 0, laid: [] as string[], skipped: [] as string[] };
  const git = (...a: string[]) => Bun.spawnSync(["git", "-C", dir, ...a], { stdout: "pipe", stderr: "pipe" });
  const t = existsSync(dir) ? git("rev-parse", "--show-toplevel") : null;
  if (t === null || t.exitCode !== 0) return { ...out, code: 2, error: dir + " is not inside a git repository." };
  const top = realpathSync(t.stdout.toString().trim());
  if (Bun.spawnSync(["git", "-C", top, "status", "--porcelain"], { stdout: "pipe" }).stdout.toString() !== "")
    return { ...out, code: 2, error: "the repository has uncommitted changes. Commit or stash them, then run adopt again." };
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((p) => lstatSync(join(src, p)).isFile());
  for (const p of files.sort()) {
    const to = join(top, p);
    let near = dirname(to);
    while (!existsSync(near)) near = dirname(near);
    const real = realpathSync(near);
    let lst = true;
    try { lstatSync(to); } catch { lst = false; }
    if (lst) out.skipped.push(`${p} (already exists)`);
    else if (real !== top && !real.startsWith(top + sep)) out.skipped.push(`${p} (outside the repository)`);
    else {
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, readFileSync(join(src, p)), { flag: "wx" });
      out.laid.push(p);
    }
  }
  return out;
}
