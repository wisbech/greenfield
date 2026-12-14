import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ENGINE_PROBE, aptPackages, deniedHosts, dockerAllowed, engineArgv, engineName, engineSig, gitMounts, hostIds, imageTag, projectNetwork, proxyArgv,
  refuse, runArgv, secretPaths, validEntry, validHost, withSig,
} from "../src/plan.ts";

const HOME = "/Users/me";

test("refuse: the home directory, its parents and the root are refused", () => {
  expect(refuse("/Users/me", HOME)).toMatch(/home directory/);
  expect(refuse("/Users", HOME)).toMatch(/home directory/);
  expect(refuse("/", HOME)).toMatch(/home directory/);
});

test("refuse: a project folder is fine, a path with a colon is not", () => {
  expect(refuse("/Users/me/code/my repo", HOME)).toBeNull();
  expect(refuse("/tmp/x", HOME)).toBeNull();
  expect(refuse("/Users/me2", HOME)).toBeNull();
  expect(refuse("/Users/me/a:b", HOME)).toMatch(/':'/);
});

test("validHost lowercases and keeps a leading dot", () => {
  expect(validHost("Example.COM")).toBe("example.com");
  expect(validHost(" api.github.com ")).toBe("api.github.com");
  expect(validHost(".Example.com")).toBe(".example.com");
});

test("validHost rejects anything that is not a bare hostname", () => {
  for (const bad of ["https://x.com/a", "x.com/a", "*", "*.x.com", "1.2.3.4", "-x.com", "a.com\nb.com", "localhost", "", "a..b.com", "x.com:443"])
    expect(() => validHost(bad)).toThrow("not a hostname");
});

const NORMAL = { top: "/r/my repo", commonDir: "/r/my repo/.git", gitDir: "/r/my repo/.git" };
const WORKTREE = { top: "/w/wt", commonDir: "/r/my repo/.git", gitDir: "/r/my repo/.git/worktrees/wt" };

const all = () => true;

test("gitMounts for a linked worktree: the shared git folder is read-only as a whole", () => {
  const has = (p: string) => !p.endsWith("/lfs") && !p.endsWith("/rr-cache");
  expect(gitMounts(WORKTREE, has)).toEqual({
    args: [
      "-v", "/w/wt/.git:/w/wt/.git:ro",
      "-v", "/r/my repo/.git:/r/my repo/.git:ro",
      "-v", "/r/my repo/.git/objects:/r/my repo/.git/objects",
      "-v", "/r/my repo/.git/refs:/r/my repo/.git/refs",
      "-v", "/r/my repo/.git/logs:/r/my repo/.git/logs",
      "-v", "/r/my repo/.git/worktrees/wt:/r/my repo/.git/worktrees/wt",
      "-v", "/r/my repo/.git/worktrees/wt/commondir:/r/my repo/.git/worktrees/wt/commondir:ro",
      "-v", "/r/my repo/.git/worktrees/wt/gitdir:/r/my repo/.git/worktrees/wt/gitdir:ro",
    ],
    guards: [
      "/w/wt/.git",
      "/r/my repo/.git",
      "/r/my repo/.git/worktrees/wt/commondir",
      "/r/my repo/.git/worktrees/wt/gitdir",
    ],
    strong: true,
  });
  // optional data folders are mounted writable only when they exist
  expect(gitMounts(WORKTREE, all).args).toContain("/r/my repo/.git/lfs:/r/my repo/.git/lfs");
  expect(gitMounts(WORKTREE, all).args).toContain("/r/my repo/.git/rr-cache:/r/my repo/.git/rr-cache");
});

test("gitMounts for a plain checkout: the git folder is its own mount, with config and hooks read-only", () => {
  const has = (p: string) => !p.endsWith("/commondir");
  expect(gitMounts(NORMAL, has)).toEqual({
    args: [
      "-v", "/r/my repo/.git:/r/my repo/.git",
      "-v", "/r/my repo/.git/config:/r/my repo/.git/config:ro",
      "-v", "/r/my repo/.git/hooks:/r/my repo/.git/hooks:ro",
    ],
    guards: ["/r/my repo/.git/config", "/r/my repo/.git/hooks"],
    strong: false,
  });
  expect(gitMounts(NORMAL, all).guards).toEqual([
    "/r/my repo/.git/config", "/r/my repo/.git/hooks", "/r/my repo/.git/commondir",
  ]);
});

test("secretPaths picks secret-shaped ignored entries only", () => {
  const ignored = [
    ".env", ".env.local", ".env.example", ".env.sample", ".env.template", "deploy/.env",
    "certs/server.pem", "id.key", "store.p12", "secrets/", "sub/secrets/", "node_modules/",
    "a.log", "environment.txt", "my.env", "we:ird/.env", "com,ma/.env",
  ];
  expect(secretPaths("/r/my repo", ignored)).toEqual({
    files: [
      "/r/my repo/.env", "/r/my repo/.env.local", "/r/my repo/deploy/.env",
      "/r/my repo/certs/server.pem", "/r/my repo/id.key", "/r/my repo/store.p12",
    ],
    dirs: ["/r/my repo/secrets"],
  });
});

const BASE = {
  image: "greenfield-agent:abc123abc123",
  tty: false,
  network: "gf-net-0123456789ab",
  envNames: [] as string[],
  agent: "claude",
  agentArgs: [] as string[],
};

test("runArgv for a plain checkout, exactly", () => {
  expect(
    runArgv({
      ...BASE,
      root: "/r/my repo",
      cwd: "/r/my repo/src",
      gitArgs: gitMounts(NORMAL, p => !p.endsWith("/commondir")).args,
      hide: { files: ["/r/my repo/.env"], dirs: ["/r/my repo/secrets"] },
      tty: true,
      envNames: ["TERM", "GIT_AUTHOR_NAME"],
      agent: "codex",
      agentArgs: ["--version"],
    }),
  ).toEqual([
    "run", "--rm", "-i", "-t", "--init",
    "--network", "gf-net-0123456789ab",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--pids-limit", "4096",
    "--label", "greenfield=1",
    "-v", "gf-home:/home/agent",
    "-v", "/r/my repo:/r/my repo",
    "-v", "/r/my repo/.git:/r/my repo/.git",
    "-v", "/r/my repo/.git/config:/r/my repo/.git/config:ro",
    "-v", "/r/my repo/.git/hooks:/r/my repo/.git/hooks:ro",
    "-v", "/dev/null:/r/my repo/.env:ro",
    "--mount", "type=tmpfs,destination=/r/my repo/secrets",
    "-w", "/r/my repo/src",
    "-e", "TERM", "-e", "GIT_AUTHOR_NAME",
    "greenfield-agent:abc123abc123", "codex", "--version",
  ]);
});

test("runArgv for a linked worktree puts the git mounts right after the project folder", () => {
  const gitArgs = gitMounts(WORKTREE, all).args;
  const argv = runArgv({ ...BASE, root: "/w/wt", cwd: "/w/wt", gitArgs, hide: { files: [], dirs: [] } });
  const at = argv.indexOf("/w/wt:/w/wt");
  expect(at).toBeGreaterThan(0);
  expect(argv.slice(at + 1, at + 1 + gitArgs.length)).toEqual(gitArgs);
  expect(argv).not.toContain("-t");
});

test("runArgv for a folder that is not a git repo mounts only that folder", () => {
  const argv = runArgv({ ...BASE, root: "/tmp/plain", cwd: "/tmp/plain", gitArgs: [], hide: { files: [], dirs: [] } });
  expect(argv.filter(a => a === "-v").length).toBe(2);
  expect(argv).toContain("/tmp/plain:/tmp/plain");
  expect(argv.slice(-2)).toEqual(["greenfield-agent:abc123abc123", "claude"]);
});

test("runArgv uses the given network, once, and not the shared one", () => {
  const argv = runArgv({ ...BASE, network: "gf-net-aaaaaaaaaaaa", root: "/r", cwd: "/r", gitArgs: [], hide: { files: [], dirs: [] } });
  expect(argv.filter(a => a === "--network")).toEqual(["--network"]);
  expect(argv.filter(a => a === "gf-net-aaaaaaaaaaaa")).toHaveLength(1);
  expect(argv[argv.indexOf("--network") + 1]).toBe("gf-net-aaaaaaaaaaaa");
  expect(argv).not.toContain("gf-net");
});

test("runArgv never weakens the sandbox and never carries a value in -e", () => {
  const argv = runArgv({
    ...BASE, root: "/w/wt", cwd: "/w/wt", gitArgs: gitMounts(WORKTREE, all).args,
    hide: { files: [], dirs: [] }, envNames: ["TERM", "GIT_AUTHOR_EMAIL"],
  });
  const joined = argv.join(" ");
  for (const bad of ["--privileged", "docker.sock", "--cap-add", "--pid host", "--pid=host", "--network host", "--device"])
    expect(joined).not.toContain(bad);
  argv.forEach((a, i) => {
    if (a === "-e") expect(argv[i + 1]).not.toContain("=");
  });
});

test("proxyArgv, exactly", () => {
  expect(proxyArgv("greenfield-agent:abc123abc123", "/Users/me/.config/greenfield")).toEqual([
    "run", "-d", "--name", "gf-proxy", "--restart", "unless-stopped",
    "--network", "gf-net",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--label", "greenfield=1",
    "-v", "/Users/me/.config/greenfield:/etc/greenfield-host:ro",
    "--entrypoint", "node",
    "greenfield-agent:abc123abc123", "/opt/greenfield/proxy.mjs",
  ]);
  expect(proxyArgv("greenfield-agent:abc123abc123", "/home/me/.config/greenfield", true)).toContain("host.docker.internal:host-gateway");
});

test("hostIds maps non-root Linux UID/GID only", () => {
  expect(hostIds("linux", 1000, 1000)).toEqual({ uid: 1000, gid: 1000 });
  expect(hostIds("linux", 1001, 100)).toEqual({ uid: 1001, gid: 100 });
  expect(hostIds("darwin", 501, 20)).toBeNull();
  expect(hostIds("linux", 0, 0)).toBeNull();
  expect(hostIds("linux", undefined, 1000)).toBeNull();
});

test("imageTag depends on file content, not on order", () => {
  const a = { path: "AGENTS.md", content: "rules" };
  const b = { path: "sandbox/Dockerfile", content: "FROM x" };
  const tag = imageTag([a, b]);
  expect(tag).toMatch(/^greenfield-agent:[0-9a-f]{12}$/);
  expect(imageTag([b, a])).toBe(tag);
  expect(imageTag([a, { ...b, content: "FROM y" }])).not.toBe(tag);
  expect(imageTag([{ path: "AGENTS.mdrules", content: "" }, b])).not.toBe(tag);
});

test("deniedHosts lists each blocked host once, in order", () => {
  const log = "DENIED example.com:443\nsomething else\nDENIED x.org:443\nDENIED example.com:443\nDENIED [::1]:443\n";
  expect(deniedHosts(log)).toEqual(["example.com", "x.org", "::1"]);
  expect(deniedHosts("")).toEqual([]);
});

test("validEntry accepts a hostname or a local port", () => {
  expect(validEntry("Example.COM")).toBe("example.com");
  expect(validEntry(".example.com")).toBe(".example.com");
  expect(validEntry("local:11434")).toBe("local:11434");
  expect(validEntry(" LOCAL:1234 ")).toBe("local:1234");
  expect(validEntry("apt:postgresql-client")).toBe("apt:postgresql-client");
  expect(validEntry(" APT:libstdc++6 ")).toBe("apt:libstdc++6");
});

test("validEntry rejects anything that is not a plain Debian package name after apt:", () => {
  for (const bad of ["apt:", "apt:x", "apt:-rf", "apt:foo bar", "apt:foo;id", "apt:foo=1.0", "apt:$(id)", "apt:../x", "apt:Foo_bar", "apt:a\nb"])
    expect(() => validEntry(bad)).toThrow("not a hostname, local:<port>, apt:<package> or docker");
});

test("aptPackages lists the allowed packages once each, sorted", () => {
  const entries = ["example.com", "apt:tree", "local:11434", "apt:postgresql-client", "apt:tree", "apt:Bad Name", "apt:-x"];
  expect(aptPackages(entries)).toEqual(["postgresql-client", "tree"]);
  expect(aptPackages([])).toEqual([]);
});

test("validEntry rejects bad local ports and anything that is not a hostname", () => {
  for (const bad of ["local:80", "local:8080", "local:99999", "local:", "local:abc", "local:11434/x", "local:11434 x", "https://x.com/a", "*", ""])
    expect(() => validEntry(bad)).toThrow("not a hostname, local:<port>, apt:<package> or docker");
});

test("validEntry accepts docker alone", () => {
  expect(validEntry("docker")).toBe("docker");
  expect(validEntry(" DOCKER ")).toBe("docker");
  expect(() => validEntry("docker:x")).toThrow();
  expect(() => validEntry("dockers")).toThrow();
});

test("dockerAllowed needs the exact entry", () => {
  expect(dockerAllowed(["example.com", "docker"])).toBe(true);
  expect(dockerAllowed(["docker.com", "apt:docker"])).toBe(false);
});

test("engineName and projectNetwork derive from the root", () => {
  const n = engineName("/r/my repo");
  expect(n).toMatch(/^gf-docker-[0-9a-f]{12}$/);
  expect(engineName("/r/my repo")).toBe(n);
  expect(engineName("/r/other")).not.toBe(n);
  expect(projectNetwork("/r/my repo")).toBe("gf-net-" + n.slice("gf-docker-".length));
});

const ENGINE_OPTS = {
  root: "/r/my repo",
  gitArgs: ["-v", "/r/my repo/.git:/r/my repo/.git"],
  hide: { files: ["/r/my repo/.env"], dirs: ["/r/my repo/secrets"] },
};

test("engineArgv is exactly the designed list", () => {
  const n = engineName("/r/my repo"), net = projectNetwork("/r/my repo");
  expect(engineArgv(ENGINE_OPTS)).toEqual([
    "run", "-d", "--name", n, "--network", net,
    "--label", "greenfield=1", "--label", "greenfield.engine=1", "--label", "greenfield.root=/r/my repo",
    "-e", "DOCKER_TLS_CERTDIR=", "-e", "HTTP_PROXY=http://gf-proxy:8080", "-e", "HTTPS_PROXY=http://gf-proxy:8080",
    "-e", "NO_PROXY=localhost,127.0.0.1",
    "--device", "/dev/net/tun", "--security-opt", "seccomp=unconfined", "--security-opt", "systempaths=unconfined",
    "--cap-drop", "ALL", "--cap-add", "SETUID", "--cap-add", "SETGID",
    "-v", `${n}:/home/rootless/.local/share/docker`,
    "-v", "/r/my repo:/r/my repo", "-v", "/r/my repo/.git:/r/my repo/.git",
    "-v", "/dev/null:/r/my repo/.env:ro", "--mount", "type=tmpfs,destination=/r/my repo/secrets",
    "docker:29-dind-rootless",
  ]);
});

test("engineArgv has no privileged mode, no socket, two caps and one device", () => {
  const a = engineArgv(ENGINE_OPTS);
  expect(a).not.toContain("--privileged");
  expect(a.some(x => x.includes("docker.sock"))).toBe(false);
  const caps = a.flatMap((x, i) => (x === "--cap-add" ? [a[i + 1]] : []));
  expect(caps).toEqual(["SETUID", "SETGID"]);
  const devs = a.flatMap((x, i) => (x === "--device" ? [a[i + 1]] : []));
  expect(devs).toEqual(["/dev/net/tun"]);
});

test("engineSig is stable and follows the mounts; withSig adds the label after -d", () => {
  const a = engineArgv(ENGINE_OPTS);
  expect(engineSig(a)).toMatch(/^[0-9a-f]{12}$/);
  expect(engineSig(a)).toBe(engineSig(engineArgv(ENGINE_OPTS)));
  expect(engineSig(engineArgv({ ...ENGINE_OPTS, hide: { files: [], dirs: [] } }))).not.toBe(engineSig(a));
  const w = withSig(a);
  expect(w.slice(0, 2)).toEqual(["run", "-d"]);
  expect(w.slice(2, 4)).toEqual(["--label", `greenfield.sig=${engineSig(a)}`]);
  expect([...w.slice(0, 2), ...w.slice(4)]).toEqual(a);
});

test("engine probe exits 97 for a hidden file that is a real file ", () => {
  const dir = mkdtempSync(join(tmpdir(), "gf-probe-"));
  const file = join(dir, ".env");
  writeFileSync(file, "x");
  const run = (...a: string[]) => Bun.spawnSync(["sh", "-c", ENGINE_PROBE, "sh", ...a]).exitCode;
  expect(run("f:" + file)).toBe(97);
  expect(run("f:/dev/null")).toBe(0);
});
