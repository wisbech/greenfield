import { createHash } from "node:crypto";

export const NETWORK = "gf-net";
export const PROXY = "gf-proxy";
export const HOME_VOLUME = "gf-home";
export const AGENT_HOME = "/home/agent";
export const IMAGE_REPO = "greenfield-agent";

/** Absolute real paths, exactly as git prints them. For a normal checkout gitDir equals commonDir. */
export interface Git { top: string; commonDir: string; gitDir: string }
export interface Hidden { files: string[]; dirs: string[] }
export interface RunOptions {
  image: string; root: string; cwd: string; gitArgs: string[]; hide: Hidden; tty: boolean; envNames: string[];
  agent: string; agentArgs: string[]; network: string;
}

export function refuse(root: string, home: string): string | null {
  if (root === "/" || root === home || home.startsWith(root + "/"))
    return `greenfield: refusing to start in ${root}: it contains your home directory. cd into a project folder first.`;
  if (root.includes(":"))
    return `greenfield: refusing to start in ${root}: Docker cannot mount a path that contains ':'.`;
  return null;
}

export function validHost(input: string): string {
  const h = input.trim().toLowerCase();
  const bare = h.startsWith(".") ? h.slice(1) : h;
  if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(bare))
    throw new Error("not a hostname: " + input);
  return h;
}

const APT_RE = /^[a-z0-9][a-z0-9+.-]{1,62}$/;

export function validEntry(input: string): string {
  const h = input.trim().toLowerCase();
  if (h === "docker") return "docker";
  const m = /^local:(\d+)$/.exec(h);
  if (h.startsWith("apt:")) {
    if (APT_RE.test(h.slice(4))) return h;
  } else if (m) {
    const port = Number(m[1]);
    if (port >= 1024 && port <= 65535 && port !== 8080) return "local:" + port;
  } else if (!h.startsWith("local:")) {
    try { return validHost(input); } catch {}
  }
  throw new Error("not a hostname, local:<port>, apt:<package> or docker: " + input);
}

export function aptPackages(entries: string[]): string[] {
  const out = new Set<string>();
  for (const e of entries) if (e.startsWith("apt:") && APT_RE.test(e.slice(4))) out.add(e.slice(4));
  return [...out].sort();
}

export const ENGINE_IMAGE = "docker:29-dind-rootless";

export function dockerAllowed(entries: string[]): boolean {
  return entries.includes("docker");
}

const h12 = (root: string) => createHash("sha256").update(root).digest("hex").slice(0, 12);
export const engineName = (root: string): string => "gf-docker-" + h12(root);
export const projectNetwork = (root: string): string => "gf-net-" + h12(root);

export interface EngineOptions { root: string; gitArgs: string[]; hide: Hidden }

export function engineArgv(o: EngineOptions): string[] {
  const name = engineName(o.root), net = projectNetwork(o.root);
  const a = ["run", "-d", "--name", name, "--network", net,
    "--label", "greenfield=1", "--label", "greenfield.engine=1", "--label", `greenfield.root=${o.root}`,
    "-e", "DOCKER_TLS_CERTDIR=", "-e", `HTTP_PROXY=http://${PROXY}:8080`, "-e", `HTTPS_PROXY=http://${PROXY}:8080`,
    "-e", "NO_PROXY=localhost,127.0.0.1",
    "--device", "/dev/net/tun", "--security-opt", "seccomp=unconfined", "--security-opt", "systempaths=unconfined",
    "--cap-drop", "ALL", "--cap-add", "SETUID", "--cap-add", "SETGID",
    "-v", `${name}:/home/rootless/.local/share/docker`,
    "-v", `${o.root}:${o.root}`, ...o.gitArgs];
  for (const p of o.hide.files) a.push("-v", `/dev/null:${p}:ro`);
  for (const p of o.hide.dirs) a.push("--mount", `type=tmpfs,destination=${p}`);
  a.push(ENGINE_IMAGE);
  return a;
}

export function engineSig(argv: string[]): string {
  return createHash("sha256").update(argv.join("\0")).digest("hex").slice(0, 12);
}

export function withSig(argv: string[]): string[] {
  return [...argv.slice(0, 2), "--label", `greenfield.sig=${engineSig(argv)}`, ...argv.slice(2)];
}

export interface GitMounts { args: string[]; guards: string[]; strong: boolean }

export function gitMounts(git: Git, has: (path: string) => boolean): GitMounts {
  const G = git.commonDir, GD = git.gitDir, args: string[] = [];
  if (GD !== G) {
    args.push("-v", `${git.top}/.git:${git.top}/.git:ro`, "-v", `${G}:${G}:ro`);
    for (const n of ["objects", "refs", "logs", "lfs", "rr-cache"]) if (has(`${G}/${n}`)) args.push("-v", `${G}/${n}:${G}/${n}`);
    args.push("-v", `${GD}:${GD}`, "-v", `${GD}/commondir:${GD}/commondir:ro`, "-v", `${GD}/gitdir:${GD}/gitdir:ro`);
    return { args, guards: [`${git.top}/.git`, G, `${GD}/commondir`, `${GD}/gitdir`], strong: true };
  }
  args.push("-v", `${G}:${G}`);
  const guards = ["config", "hooks", "commondir"].map((n) => `${G}/${n}`).filter(has);
  for (const g of guards) args.push("-v", `${g}:${g}:ro`);
  return { args, guards, strong: false };
}

// shortcut: files inside a fully ignored directory are not listed by git, so they are not hidden; upgrade by listing without --directory if that matters
export function secretPaths(top: string, ignored: string[]): Hidden {
  const out: Hidden = { files: [], dirs: [] };
  for (const e of ignored) {
    if (e.includes(":") || e.includes(",")) continue;
    if (e.endsWith("/")) {
      if (e === "secrets/") out.dirs.push(`${top}/secrets`);
      continue;
    }
    const base = e.slice(e.lastIndexOf("/") + 1);
    const env = /^\.env($|\.)/.test(base) && !/\.(example|sample|template)$/.test(base);
    if (env || /\.(pem|key|p12)$/.test(base)) out.files.push(`${top}/${e}`);
  }
  return out;
}

export function runArgv(o: RunOptions): string[] {
  const a = ["run", "--rm", "-i", ...(o.tty ? ["-t"] : []), "--init",
    "--network", o.network, "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "4096", "--label", "greenfield=1",
    "-v", `${HOME_VOLUME}:${AGENT_HOME}`, "-v", `${o.root}:${o.root}`, ...o.gitArgs];
  for (const p of o.hide.files) a.push("-v", `/dev/null:${p}:ro`);
  for (const p of o.hide.dirs) a.push("--mount", `type=tmpfs,destination=${p}`);
  a.push("-w", o.cwd);
  for (const n of o.envNames) a.push("-e", n);
  return [...a, o.image, o.agent, ...o.agentArgs];
}

export function hostIds(platform: string, uid?: number, gid?: number): { uid: number; gid: number } | null {
  if (platform !== "linux") return null;
  if (!Number.isInteger(uid) || !Number.isInteger(gid) || (uid as number) <= 0 || (gid as number) <= 0) return null;
  return { uid: uid as number, gid: gid as number };
}

export function proxyArgv(image: string, configDir: string, addHostGateway = false): string[] {
  return ["run", "-d", "--name", PROXY, "--restart", "unless-stopped", "--network", NETWORK,
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--label", "greenfield=1",
    "-v", `${configDir}:/etc/greenfield-host:ro`,
    ...(addHostGateway ? ["--add-host", "host.docker.internal:host-gateway"] : []),
    "--entrypoint", "node", image, "/opt/greenfield/proxy.mjs"];
}

export function imageTag(files: { path: string; content: string }[]): string {
  const h = createHash("sha256");
  for (const f of [...files].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0)))
    h.update(f.path + "\0" + f.content + "\0");
  return `${IMAGE_REPO}:${h.digest("hex").slice(0, 12)}`;
}

export function deniedHosts(log: string): string[] {
  const seen = new Set<string>();
  for (const line of log.split("\n")) {
    const m = /^DENIED \[?([^\]\s]+?)\]?:\d+$/.exec(line);
    if (m) seen.add(m[1]);
  }
  return [...seen];
}

// Run in a reused engine: exit 97 when a guard is writable, a hidden file is not a char device or a hidden folder is not a mount.
export const ENGINE_PROBE = 'for g; do case "$g" in f:*) [ -c "${g#f:}" ] || exit 97; continue;; d:*) mountpoint -q "${g#d:}" || exit 97; continue;; esac; if [ -d "$g" ]; then (: > "$g/.gf-probe") 2>/dev/null && { rm -f "$g/.gf-probe"; exit 97; }; else (: >> "$g") 2>/dev/null && exit 97; fi; done; exit 0';
