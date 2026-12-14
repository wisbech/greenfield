# greenfield

Run any coding agent in a sandbox that is as easy to start as a normal session.

Public page: https://wisbech.github.io/greenfield/
Agent install: give your agent https://wisbech.github.io/greenfield/install.md

```sh
cd ~/code/my-project
greenfield            # Claude Code
greenfield opencode   # OpenCode
greenfield codex      # Codex
greenfield shell      # a plain shell inside the sandbox
```

Anything after the agent name is passed to the agent, for example `greenfield claude --continue`.
`greenfield --help` lists the agents.

## Install

Needs Docker (Engine 28+: [OrbStack](https://orbstack.dev), Docker Desktop, Colima, or Linux Docker Engine) and [Bun](https://bun.sh). Works on macOS, Linux, and Windows via WSL2 (tested on macOS with OrbStack).

```sh
git clone https://github.com/wisbech/greenfield ~/.greenfield
cd ~/.greenfield && bun link
```

Install from a clone that you never open inside a sandbox, such as `~/.greenfield`. An agent working on greenfield
itself must not be able to change the copy your machine runs.

The first `greenfield` builds the sandbox image, which takes a few minutes. After that a start takes under a second.

## First run

The first time you start an agent, it asks you to log in. The login is kept inside the sandbox for next time.

- **Claude Code** prints a link: open it on the Mac, approve, and paste the code back.
- **Codex** prints a link and a short code.
- **OpenCode** connects a provider from inside, with `/connect`, or uses a model server on your Mac (see below).

Use a subscription or a local model, never a pay-per-token API key.

## Agents

Each agent is one small file in `template/agents/`. The file name is the name you type: lowercase letters, digits
and hyphens.

| Agent | What it runs |
| --- | --- |
| `claude` | Claude Code on a Claude subscription |
| `codex` | Codex on a ChatGPT plan |
| `opencode` | OpenCode, with whatever provider you connect |
| `claude-local` | Claude Code against a model server on `localhost:11434` that speaks the Anthropic API, such as Ollama. An OpenAI-only server will not work here; see [Local model servers](#local-model-servers) for OpenCode |
| `codex-local` | Codex against a local model server, such as Ollama. Always pass a model: `greenfield codex-local -m <model>` |

To add an agent, add a file. These are the fields:

```sh
# template/agents/claude
install='npm install -g @anthropic-ai/claude-code@2.1.325'   # run once, when the image is built
hosts='api.anthropic.com claude.ai claude.com platform.claude.com'   # hosts this agent may reach
check=(claude auth status)     # exits 0 when the agent is logged in
login=(claude auth login)      # runs when check fails
run=(claude --dangerously-skip-permissions)   # the command that starts the agent
```

Only `run` is required. A file with only `run` reuses an agent that another file installs, with different settings:
that is how `claude-local` points Claude Code at a local model. The next `greenfield` rebuilds the image.

## System packages

The agent has no root, so it cannot install system packages itself. When one is missing, add it on the Mac:

```sh
greenfield allow apt:postgresql-client
```

The next start rebuilds the sandbox image with it, which takes under a minute. Packages come from Debian's
repository, and are in every sandbox from then on.

## Docker inside the sandbox

Off by default. To turn it on, on the Mac:

```sh
greenfield allow docker
```

From then on each project folder gets its own small Docker engine, in a second container. The agent can use
`docker run`, `docker build` and `docker compose`. The containers it starts are fenced like the agent itself: they
see the project folder and nothing else of your Mac, and they reach only the hosts on the allow-list.

- The engine starts in the background when a session starts and answers about 20 seconds later. It is removed when
  the last session in that folder ends, and the containers the agent started end with it. Images stay cached for next
  time. If a session is killed or its terminal is closed, the engine and its containers keep running until the next
  greenfield start, and the end-of-session git checks do not run; that start removes a leftover `commondir` file.
- Images are pulled through the allow-list. Docker Hub and GitHub's registry are allowed while Docker is on. Another
  registry needs `greenfield allow <host>`.
- A port a container publishes is reachable from the agent at the engine's name, not at `localhost`. The agent knows
  this.
- Each project folder has its own engine and its own image cache, so a new Orca workspace pulls its images again.
- Your Mac's own Docker is never given to the sandbox.

## Local model servers

A model server on your Mac, such as Ollama or LM Studio, is not reachable from the sandbox until you allow its port:

```sh
greenfield allow local:11434     # Ollama's port
```

In new sandbox sessions, `localhost:11434` is then the Mac's port 11434, so an agent config written for the Mac works
unchanged inside the sandbox. Most local servers speak the OpenAI API at `http://localhost:<port>/v1`. The model
server keeps its own logins on the Mac, and the agent never sees them.

An allowed port is open to every sandbox, and to whatever the server lets a client do. Ollama, for example, lets a
client download and delete models. A newly allowed port reaches sessions started after it. Removing the entry cuts
the port off at once.

OpenCode needs to be told about the server once, inside the sandbox. Start `greenfield shell` and write
`~/.config/opencode/opencode.json`, with one line under `models` for each model you want:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "ollama": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Ollama",
      "options": { "baseURL": "http://localhost:11434/v1" },
      "models": { "qwen3:8b": { "name": "qwen3:8b" } }
    }
  }
}
```

Then `greenfield opencode`, and pick the model. `greenfield claude-local --model <model>` needs no setup.

## GitHub is optional

By default the sandbox has no GitHub login. The agent commits, the commits are in your project folder at once, and
you push from the Mac as usual.

To let agents push and open pull requests themselves, give the sandbox a login once:

```sh
greenfield shell
gh auth login
```

Whatever you log in with is readable by the agents. The safe choice is a fine-grained token limited to the
repositories you want agents to touch. A normal login works too, but it can reach every repository you own.

## Adopt a repository

`greenfield adopt` copies a protected-path check and a review workflow for pull requests into an existing git
repository. Run it in the repository, or give it a folder: `greenfield adopt ~/code/app`. Files land at the
repository root, whichever folder you run it from.

It never overwrites anything. A file that already exists is left alone and listed as skipped. It refuses to run
on a repository with uncommitted changes, so commit or stash first. It does not run `git add` or commit.

Review the files, commit them on a branch and open a pull request. For the review workflow, run
`claude setup-token` and save the value as the repository secret `CLAUDE_CODE_OAUTH_TOKEN`.

## What the sandbox does

| The agent can | The agent cannot |
| --- | --- |
| Read and write the project folder you started it in | See or change anything else on your Mac |
| Commit. Push and open pull requests, if you gave the sandbox a GitHub login | Use your Mac's GitHub token, SSH keys or other logins |
| Reach the model providers, GitHub, npm and PyPI over HTTPS, and a port on your Mac that you allowed | Reach any other host, any other port on your Mac, or use plain HTTP |
| Install project dependencies with `uv`, `npm` or `bun`, and use system packages you allowed | Install system packages itself |
| Use Docker, if you allowed it, in an engine of its own | Use your Mac's Docker, or start a container that sees more than the project folder |
| | Change the repository's git config or hooks, in a git worktree such as an Orca workspace (see the limits below for a plain checkout) |
| | Read git-ignored secret-looking files: `.env`, key files, a top-level `secrets/` folder (unless you re-save one on your Mac while a session is open, see the limits below) |

Inside the sandbox, Claude Code runs without permission prompts. The sandbox is the guard.

## When a host is blocked

When an agent needs a host that is not on the list, the request fails, and greenfield prints the blocked hosts when
the session ends. To allow one, on the Mac:

```sh
greenfield allow docs.example.com
```

It takes effect at once, for every sandbox. The list is `~/.config/greenfield/allow`, one entry per line.
A line starting with a dot, such as `.example.com`, also allows subdomains.

## What it does not protect against

- **Files in the project folder are still files.** If an agent writes a script, a `package.json` hook or a `Makefile`
  target, it runs on your Mac when you run it there. Read the diff first, or run builds inside the sandbox.
- **The git guard is strong in a worktree and weaker in a plain checkout.**
  - In a git worktree, which every Orca workspace is, the repository's shared git folder is mounted read-only. Its
    config and hooks cannot be changed, and nothing can be added at its top level. Only its data folders (objects,
    refs, logs) and the worktree's own folder stay writable, so the agent can commit, switch branches, fetch and
    push. Nothing the agent can write there makes your Mac's git run a command. The agent cannot delete or rename
    branches; do that on the Mac.
  - In a plain checkout, git keeps its working files next to its config, so the folder has to stay writable. The
    config and hooks are mounted read-only, but the config becomes writable to a running session if the Mac
    rewrites it, which `git push -u` and `git remote add` do. greenfield tells you at the end of a session if the
    config changed, keeps the copy from before, and removes a planted `commondir` file. Prefer a worktree when the
    agent works on code you do not fully trust.
- **A determined attacker who controls the agent** can send data to GitHub or a model provider, because those hosts
  are allowed, and can plant a nested `.git` folder inside the project. The sandbox stops accidents and common
  malware. It is not a guarantee against a targeted attack.
- **With Docker on, the engine is a second, less tightly fenced container.** It has to run with one kernel filter
  switched off. A determined attacker who controls the agent controls that engine and everything in the project
  folder. Reaching your Mac from there would take a kernel exploit, which nobody has tested. Leave Docker off for
  work on code you do not trust. Containers the agent starts have no memory or disk limit, so a runaway one can fill
  OrbStack's disk. A container the agent created with a restart policy starts again in the next session of that
  project; `docker volume rm gf-docker-<id>` resets that project's engine.
- **Secret hiding is narrow.** It covers files that git ignores, in a git repository. A secret that is tracked,
  not ignored, or inside a folder that is ignored as a whole stays readable. A hidden file or `secrets/` folder that
  you re-save on your Mac while a session is open (most editors save by replacing the file) becomes readable to that
  session and its Docker containers. Close the project's sessions before editing secrets.
- **The agent can read its own logins**, and agents share one home folder. To reset everything the sandbox remembers:
  `docker volume rm gf-home`.
- **The agent can damage the project folder itself.** Git history and your remote are the backup.

## Housekeeping

| To do this | Run |
| --- | --- |
| Check that every guard works | `scripts/smoke.sh` |
| Forget all logins and agent state | `docker volume rm gf-home` |
| Restart the network guard | `docker rm -f gf-proxy` (the next start recreates it) |
| See what was blocked | `docker logs gf-proxy` |
| Remove old sandbox images | `docker image prune` |
| Update | `git pull` in `~/.greenfield`; the next start rebuilds the image if it changed |
| Remove every project's Docker engine and image cache | `docker rm -f $(docker ps -aq --filter label=greenfield.engine=1)`, then `docker volume ls -q \| grep '^gf-docker-' \| xargs docker volume rm`, then `docker network ls -q --filter name=gf-net- \| xargs docker network rm` |

## How it works

`greenfield` starts a container from one image that holds every agent in `template/agents/`. Each project folder gets its own Docker network with no route to the internet, so sandboxes of different projects cannot reach each other. Its only way out is a small proxy (`gf-proxy`) that allows HTTPS to the hosts on the list,
and forwards the local ports you allowed to your Mac.
The project folder is mounted at the same path as on the Mac, so paths in agent output match. Agent logins live in a
Docker volume (`gf-home`). The rules every agent gets are in `template/AGENTS.md`.

## License

MIT. See [LICENSE](LICENSE).
