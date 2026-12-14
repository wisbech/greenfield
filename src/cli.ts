import { existsSync, mkdirSync, rmSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { parseAllow, parseLocal } from "../template/sandbox/proxy.mjs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { adopt } from "./adopt.ts";
import {
  ENGINE_IMAGE, NETWORK, PROXY, type Git, aptPackages, deniedHosts, dockerAllowed, engineArgv, engineName, engineSig, gitMounts,
  hostIds, imageTag, projectNetwork, proxyArgv, refuse, runArgv, secretPaths, validEntry, withSig,
  ENGINE_PROBE,
} from "./plan.ts";

const TEMPLATE_DIR = join(import.meta.dir, "..", "template");

function agentLine(): string {
  const names = readdirSync(join(TEMPLATE_DIR, "agents")).filter((n) => /^[a-z0-9][a-z0-9-]*$/.test(n)).sort();
  return `Agents: ${names.join(", ")}, shell. The default is claude.`;
}

const USAGE = `Usage: greenfield [agent] [arguments for the agent]
       greenfield allow <host>
       greenfield allow local:<port>
       greenfield allow apt:<package>
       greenfield allow docker
       greenfield adopt [dir]

Starts a coding agent in a sandbox, in the current project folder.
${agentLine()}
'greenfield allow <host>' lets every sandbox reach one more host over HTTPS.
'greenfield allow local:<port>' lets every sandbox reach that port on this machine, as localhost:<port>.
'greenfield allow apt:<package>' adds a system package to the sandbox image.
'greenfield allow docker' gives each project's sandbox its own Docker engine.
'greenfield adopt [dir]' copies a protected-path check and a review workflow into a git repository, never overwriting a file.
`;

function say(msg: string): void {
  process.stderr.write("greenfield: " + msg + "\n");
}

function quiet(argv: string[], timeoutMs = 20000): { code: number; out: string } {
  try {
    const r = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe", timeout: timeoutMs });
    return { code: r.exitCode ?? 1, out: r.stdout.toString() + r.stderr.toString() };
  } catch {
    return { code: 127, out: "" };
  }
}

// Keeps the bridge gateway (the Docker host/VM) from answering on the internal networks. Requires Docker Engine 28+.
const ISOLATED = ["-o", "com.docker.network.bridge.gateway_mode_ipv4=isolated", "-o", "com.docker.network.bridge.gateway_mode_ipv6=isolated"];

// Containers on a project network other than the proxy and the engine: the sessions using it.
function sessionsOn(net: string, engine: string): number {
  const r = quiet(["docker", "ps", "--filter", "network=" + net, "--format", "{{.Names}}"]);
  if (r.code !== 0) return 0;
  return r.out.split("\n").filter((n) => n !== "" && n !== PROXY && n !== engine).length;
}

function loud(argv: string[], env?: Record<string, string>): number {
  const r = Bun.spawnSync(argv, {
    stdin: "inherit", stdout: "inherit", stderr: "inherit", env: { ...process.env, ...env },
  });
  return r.exitCode ?? 1;
}

function configDirFor(home: string): string {
  const dir = process.env.GREENFIELD_CONFIG_DIR ?? join(home, ".config", "greenfield");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function templateFiles(): { path: string; content: string }[] {
  return (readdirSync(TEMPLATE_DIR, { recursive: true }) as string[])
    .filter((p) => statSync(join(TEMPLATE_DIR, p)).isFile())
    .map((p) => ({ path: p, content: readFileSync(join(TEMPLATE_DIR, p), "utf8") }));
}

function allow(host: string | undefined): number {
  if (process.env.GREENFIELD_SANDBOX) {
    say("run this on the host, outside the sandbox.");
    return 2;
  }
  if (host === undefined) {
    process.stderr.write(USAGE);
    return 2;
  }
  let h: string;
  try {
    h = validEntry(host);
  } catch (e) {
    say((e as Error).message);
    return 2;
  }
  const file = join(configDirFor(realpathSync(homedir())), "allow");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (!parseAllow(text).includes(h))
    appendFileSync(file, (text !== "" && !text.endsWith("\n") ? "\n" : "") + h + "\n");
  process.stdout.write("allowed " + h + "\n");
  if (h === "docker") say("new sandbox sessions get their own Docker engine. The image is rebuilt on the next start.");
  if (h.startsWith("apt:")) say("the sandbox image is rebuilt with it on the next start.");
  if (h.startsWith("local:")) say(`new sandbox sessions see the host's port ${h.slice(6)} as localhost:${h.slice(6)}.`);
  return 0;
}

function adoptCmd(dir: string): number {
  const r = adopt(dir, join(import.meta.dir, "..", "adopt"));
  if (r.error) {
    say(r.error);
    return r.code;
  }
  const lines = [...r.laid.map((p) => "laid " + p), ...r.skipped.map((p) => "skipped " + p)].sort((a, b) => a.slice(a.indexOf(" ") + 1).localeCompare(b.slice(b.indexOf(" ") + 1)));
  if (lines.length > 0) process.stdout.write(lines.join("\n") + "\n");
  say("review and commit the files on a branch, then open a pull request.");
  say("for the review workflow, run 'claude setup-token' and save it as the repository secret CLAUDE_CODE_OAUTH_TOKEN.");
  say("list paths agents must not change in .github/greenfield/protected.");
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  if (["-h", "--help", "help"].includes(argv[0])) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (argv[0] === "allow") return allow(argv[1]);
  if (argv[0] === "adopt") return adoptCmd(argv[1] ?? ".");
  if (argv[0]?.startsWith("-")) {
    process.stderr.write(USAGE);
    return 2;
  }
  const agent = argv[0] ?? "claude";
  const agentArgs = argv.slice(1);
  const cwd = realpathSync(process.cwd());
  const home = realpathSync(homedir());

  // A main .git folder never holds a commondir file; one left by a killed session would make git read an agent-written config.
  for (let d = cwd; ; d = dirname(d)) {
    if (statSync(join(d, ".git"), { throwIfNoEntry: false })?.isDirectory() && existsSync(join(d, ".git", "commondir"))) {
      rmSync(join(d, ".git", "commondir"), { force: true });
      say("removed a .git/commondir file left by an earlier session.");
    }
    if (existsSync(join(d, ".git")) || d === dirname(d)) break;
  }

  const rp = (args: string[]) => quiet(["git", "-C", cwd, "rev-parse", ...args]);
  let git: Git | null = null;
  const top = rp(["--show-toplevel"]);
  if (top.code === 0) {
    git = {
      top: realpathSync(top.out.trim()),
      commonDir: realpathSync(rp(["--path-format=absolute", "--git-common-dir"]).out.trim()),
      gitDir: realpathSync(rp(["--absolute-git-dir"]).out.trim()),
    };
  }
  if (git === null && (existsSync(join(cwd, ".git")) || quiet(["git", "-C", cwd, "rev-parse", "--git-dir"]).code === 0)) {
    say("git cannot use this folder as a project. cd into the project folder, or repair the repository, then run greenfield again.");
    return 2;
  }
  const root = git ? git.top : cwd;

  const reason = refuse(root, home);
  if (reason !== null) {
    process.stderr.write(reason + "\n");
    return 2;
  }

  if (quiet(["docker", "info"]).code !== 0) {
    if (Bun.which("orb")) {
      say("starting OrbStack...");
      quiet(["orb", "start"], 60000);
      for (let i = 0; i < 30 && quiet(["docker", "info"]).code !== 0; i++) Bun.sleepSync(1000);
    }
    if (quiet(["docker", "info"]).code !== 0) {
      say("Docker is not running. Start Docker (or OrbStack on macOS), then run greenfield again.");
      return 2;
    }
  }

  const configDir = configDirFor(home);
  if (!existsSync(join(configDir, "allow"))) writeFileSync(join(configDir, "allow"), "");
  const allowFile = join(configDir, "allow");
  const entries = parseAllow(readFileSync(allowFile, "utf8"));
  const apt = aptPackages(entries);
  const on = dockerAllowed(entries);
  const ids = hostIds(process.platform, process.getuid?.(), process.getgid?.());
  const tag = imageTag([
    ...templateFiles(),
    ...(apt.length > 0 ? [{ path: "@apt", content: apt.join(" ") }] : []),
    ...(on ? [{ path: "@docker", content: "1" }] : []),
    ...(ids ? [{ path: "@uid", content: `${ids.uid}:${ids.gid}` }] : []),
  ]);
  if (quiet(["docker", "image", "inspect", tag]).code !== 0) {
    say("building the sandbox image (the first run takes a few minutes)...");
    if (loud(["docker", "build", "-q", "-f", join(TEMPLATE_DIR, "sandbox", "Dockerfile"), "-t", tag,
      ...(apt.length > 0 ? ["--build-arg", "GF_APT=" + apt.join(" ")] : []),
      ...(on ? ["--build-arg", "GF_DOCKER=1"] : []),
      ...(ids ? ["--build-arg", `GF_UID=${ids.uid}`, "--build-arg", `GF_GID=${ids.gid}`] : []),
      TEMPLATE_DIR]) !== 0) {
      say(apt.length > 0 ? "the image build failed. Check the apt: entries in " + allowFile + "." : "the image build failed.");
      return 1;
    }
  }

  if (quiet(["docker", "network", "inspect", NETWORK]).code !== 0 &&
    quiet(["docker", "network", "create", "--internal", ...ISOLATED, NETWORK]).code !== 0) {
    say("could not create the sandbox network (" + NETWORK + "). greenfield requires Docker Engine 28+.");
    return 1;
  }

  const want = `${tag} true ${configDir}`;
  const proxyState = () => quiet(["docker", "inspect", "-f", "{{.Config.Image}} {{.State.Running}} {{range .Mounts}}{{.Source}}{{end}}", PROXY]);
  const st = proxyState();
  if (!(st.code === 0 && st.out.trim() === want)) {
    quiet(["docker", "rm", "-f", PROXY]);
    quiet(["docker", ...proxyArgv(tag, configDir, process.platform === "linux")]);
    quiet(["docker", "network", "connect", "bridge", PROXY]);
    if (proxyState().out.trim() !== want) {
      say("could not start the network guard (gf-proxy).");
      return 1;
    }
  }

  const net = projectNetwork(root);
  if (quiet(["docker", "network", "inspect", net]).code !== 0 &&
    quiet(["docker", "network", "create", "--internal", ...ISOLATED, "--label", "greenfield=1", "--label", `greenfield.root=${root}`, net]).code !== 0) {
    say("could not create this project's network (" + net + "). greenfield requires Docker Engine 28+.");
    return 1;
  }
  quiet(["docker", "network", "connect", net, PROXY]);

  const gm = git ? gitMounts(git, existsSync) : { args: [], guards: [], strong: true };
  let hide = { files: [] as string[], dirs: [] as string[] };
  if (git) {
    const ls = quiet(["git", "-C", git.top, "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]);
    hide = secretPaths(git.top, ls.out.split("\0").filter((s) => s !== ""));
  }
  const hidden = [...hide.files, ...hide.dirs];
  if (hidden.length > 0 && git)
    say("hidden from the agent: " + hidden.map((p) => p.slice(git.top.length + 1)).join(", "));

  const cfgPath = git ? join(git.commonDir, "config") : "";
  const cdPath = git ? join(git.commonDir, "commondir") : "";
  const watch = git !== null && !gm.strong;
  let cfgBefore: string | null = null, cdBefore = false;
  if (watch) {
    say("plain checkout: the git guard is weaker here than in a git worktree, such as an Orca workspace. See README.");
    cfgBefore = existsSync(cfgPath) ? readFileSync(cfgPath, "utf8") : null;
    cdBefore = existsSync(cdPath);
  }

  const engine = engineName(root);
  // Engines whose project folder is gone are removed, with their volume and network; idle ones are removed, keeping both.
  const listed = quiet(["docker", "ps", "-a", "--filter", "label=greenfield.engine=1", "--format", '{{.Names}}\t{{.Label "greenfield.root"}}']);
  for (const line of listed.out.split("\n")) {
    const [en, er] = line.split("\t");
    if (!en || !en.startsWith("gf-docker-")) continue;
    const en2 = "gf-net-" + en.slice("gf-docker-".length);
    if (existsSync(er ?? "")) {
      if (en !== engine && sessionsOn(en2, en) === 0) {
        quiet(["docker", "rm", "-f", en]);
        if (statSync(join(er, ".git"), { throwIfNoEntry: false })?.isDirectory()) rmSync(join(er, ".git", "commondir"), { force: true });
      }
      continue;
    }
    quiet(["docker", "rm", "-f", en]);
    quiet(["docker", "volume", "rm", en]);
    quiet(["docker", "network", "disconnect", en2, PROXY]);
    quiet(["docker", "network", "rm", en2]);
  }

  // Project networks whose folder is gone, with their engine and volume.
  const nets = quiet(["docker", "network", "ls", "--filter", "label=greenfield.root", "--format", '{{.Name}}\t{{.Label "greenfield.root"}}']);
  for (const line of nets.out.split("\n")) {
    const [n, r] = line.split("\t");
    if (!n || !n.startsWith("gf-net-") || existsSync(r ?? "")) continue;
    const en = "gf-docker-" + n.slice("gf-net-".length);
    quiet(["docker", "rm", "-f", en]);
    quiet(["docker", "volume", "rm", en]);
    quiet(["docker", "network", "disconnect", n, PROXY]);
    quiet(["docker", "network", "rm", n]);
  }

  let sessionNet: string | null = null;
  // An engine with no session attached is left over from a killed session: remove it, whether Docker is on or off.
  if (sessionsOn(net, engine) === 0) quiet(["docker", "rm", "-f", engine]);
  if (on) {
    const argv = engineArgv({ root, gitArgs: gm.args, hide });
    const sig = engineSig(argv);
    let ok = false;
    for (let i = 0; i < 3 && !ok; i++) {
      const cur = quiet(["docker", "inspect", "-f", '{{index .Config.Labels "greenfield.sig"}} {{.State.Running}}', engine]);
      const [curSig, running] = cur.out.trim().split(" ");
      let usable = true, fresh = true;
      if (cur.code !== 0 || curSig !== sig || running !== "true") {
        quiet(["docker", "rm", "-f", engine]);
        if (quiet(["docker", "image", "inspect", ENGINE_IMAGE]).code !== 0) {
          say("pulling the Docker engine image (first time only)...");
          loud(["docker", "pull", ENGINE_IMAGE]);
        }
        usable = quiet(["docker", ...withSig(argv)], 120000).code === 0;
      } else fresh = false;
      if (!usable) break;
      if (fresh) say("Docker engine starting in the background (ready in about 20 seconds).");
      if (gm.guards.length === 0 && hidden.length === 0) { ok = true; break; }
      // A reused engine keeps its old hidden-file mounts, so also check them (f: file must be a char device, d: folder a mountpoint).
      // shortcut: the engine sees a Mac-side change 1 to 3 seconds late, so a re-save in that window can slip past.
      const script = ENGINE_PROBE;
      const g = quiet(["docker", "exec", engine, "sh", "-c", script, "sh", ...gm.guards, ...hide.files.map((f) => "f:" + f), ...hide.dirs.map((d) => "d:" + d)]);
      if (g.code === 0) ok = true;
      else if (g.code === 97) quiet(["docker", "rm", "-f", engine]);
      else break;
    }
    if (ok) sessionNet = net;
    else {
      quiet(["docker", "rm", "-f", engine]);
      say("could not start the Docker engine; this session runs without Docker.");
    }
  }

  const ports = parseLocal(readFileSync(join(configDir, "allow"), "utf8"));
  const envNames = ["TERM", "COLORTERM"].filter((n) => process.env[n] !== undefined);
  const identity: Record<string, string> = {};
  const who = quiet(["git", "-C", cwd, "config", "user.name"]);
  if (who.code === 0 && who.out.trim() !== "") {
    identity.GIT_AUTHOR_NAME = identity.GIT_COMMITTER_NAME = who.out.trim();
    envNames.push("GIT_AUTHOR_NAME", "GIT_COMMITTER_NAME");
  }
  const mail = quiet(["git", "-C", cwd, "config", "user.email"]);
  if (mail.code === 0 && mail.out.trim() !== "") {
    identity.GIT_AUTHOR_EMAIL = identity.GIT_COMMITTER_EMAIL = mail.out.trim();
    envNames.push("GIT_AUTHOR_EMAIL", "GIT_COMMITTER_EMAIL");
  }

  if (sessionNet !== null) {
    identity.GF_DOCKER = engine;
    envNames.push("GF_DOCKER");
  }
  if (ports.length > 0) {
    identity.GF_LOCAL_PORTS = ports.join(" ");
    envNames.push("GF_LOCAL_PORTS");
  }

  const started = new Date().toISOString();
  const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  identity.GF_GUARDS = gm.guards.join("\n");
  identity.GF_HIDDEN = hide.files.join("\n");
  envNames.push("GF_GUARDS", "GF_HIDDEN");
  // gf-enter exits 97 before the agent starts when a read-only mount came up writable; try again.
  let code = 97;
  for (let i = 0; i < 5 && code === 97; i++)
    code = loud(["docker", ...runArgv({ image: tag, root, cwd, gitArgs: gm.args, network: net, hide, tty, envNames, agent, agentArgs })], identity);
  if (code === 97) {
    say("a read-only guard would not stay read-only; refusing to start.");
    code = 1;
  }
  // Nested containers die with their engine; remove it unless another session of this project still uses it.
  if (sessionsOn(net, engine) === 0) quiet(["docker", "rm", "-f", engine]);
  if (watch && git) {
    if (!cdBefore && existsSync(cdPath)) {
      rmSync(cdPath, { force: true });
      say("removed a .git/commondir file that appeared during this session.");
    }
    if (cfgBefore !== null && (!existsSync(cfgPath) || readFileSync(cfgPath, "utf8") !== cfgBefore)) {
      const dir = join(configDir, "backup");
      mkdirSync(dir, { recursive: true });
      const bak = join(dir, createHash("sha256").update(git.commonDir).digest("hex").slice(0, 12) + "-config");
      writeFileSync(bak, cfgBefore);
      say(`.git/config changed during this session. If you did not change it on the host, restore the copy from before: cp '${bak.replaceAll("'", "'\\''")}' '${cfgPath.replaceAll("'", "'\\''")}'`);
    }
  }

  const blocked = deniedHosts(quiet(["docker", "logs", "--since", started, PROXY]).out);
  if (blocked.length > 0)
    say("blocked this session: " + blocked.join(", ") + ". To allow one, run: greenfield allow <host>");
  return code;
}
