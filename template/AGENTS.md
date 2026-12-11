# Rules for agents in a greenfield sandbox

These rules apply to every coding agent (Claude Code, Codex, OpenCode) running in a greenfield sandbox.

## Where you are

- You run in a container. You can read and write the project folder you were started in, and your own home
  directory. Nothing else on the user's Mac exists here.
- **Network.** Only HTTPS, and only to hosts on an allow-list. A request that fails with
  `CONNECT tunnel failed, response 403` or `Tunnel connection failed: 403` was refused because its host is not on the
  list. Do not retry and do not work around it. Tell the user to run `greenfield allow <host>` in a terminal on the
  Mac, outside this sandbox, then try again.
- **Local model servers.** A server on the Mac that the user allowed, such as Ollama, is at `localhost:<port>`.
- **Git.** This repository's git config and hooks are read-only. The message
  `could not write config file ... Device or resource busy` is expected and harmless.
  - Push with `git push origin HEAD`, without `-u`.
  - Open a pull request with `gh pr create --head <branch>`.
  - Do not add remotes and do not create git worktrees.
  - Deleting or renaming a branch can fail with `packed-refs.lock: Read-only file system`. That is expected. Ask the
    user to do it on the Mac.
- **GitHub.** The sandbox has a GitHub login only if the user gave it one. `gh auth status` tells you. Without one,
  commit your work and tell the user to push from the Mac. Never ask the user for a token.
- **Packages.** You have no root, so `apt-get` and `sudo` do not work. Use `uv`, `npm` or `bun` for project
  dependencies. If a system package is missing, stop and tell the user to run `greenfield allow apt:<package>` in a
  terminal on the Mac, then start a new session.
- **Docker.** It works only if the user allowed it; `docker info` tells you. If it does not, tell the user to run
  `greenfield allow docker` in a terminal on the Mac, then start a new session.
  - The engine needs about 20 seconds after the session starts. If `docker` cannot connect, wait and retry.
  - Mount only paths inside the project folder. Nothing else exists for the containers you start.
  - A port you publish is reachable at `$GF_DOCKER:<port>`, not at `localhost`.
  - Containers reach the internet only through the allow-list, like you. A blocked host needs
    `greenfield allow <host>` on the Mac.
- **Secrets.** Git-ignored secret-looking files (`.env`, key files, a top-level `secrets/` folder) are hidden and
  read as empty.
  Do not try to recover them. Ask the user for the value you need.

## Plan big, execute small

- The most capable model plans, reviews, and makes judgment calls. It does not do tedious or mechanical work itself.
- Break planned work into small, fully specified tasks and hand them to cheaper agents or models:
  - mid-tier (for example Sonnet): defined implementation tasks where the spec says how it should work.
  - small (for example Haiku): mechanical work such as renames, boilerplate, file moves, formatting, simple lookups
    and running checks.
  - another agent (for example Codex through Orca workers) when it is cheaper or better at the task.
- Each task brief states the goal, the files, the exact acceptance check, and what is out of scope.
- The planning model verifies the results (diff and check output) before reporting them as done.

## Billing

- Use subscription logins (a Claude subscription, a ChatGPT plan for Codex). Never use pay-per-token API keys for
  agents, loops or CI.
