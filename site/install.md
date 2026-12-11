# Install greenfield (instructions for a coding agent)

Your user asked you to set greenfield up. Greenfield runs coding agents in a sandbox: a container that sees one
project folder and an allow-list of hosts. Follow these steps in order, on the user's Mac.

## Rules

- Run every step on the Mac itself. If the environment variable `GREENFIELD_SANDBOX` is set, you are inside a
  greenfield sandbox: stop and tell the user to run this from a normal terminal session.
- Ask the user before you install OrbStack or Bun. Install nothing else.
- Never ask for, create or store an API key or a token. Greenfield uses subscription logins or local models, and
  the user does every login themselves.
- Do not log the sandbox in to GitHub. That is the user's choice.

## 1. Find the repository

The repository is `https://github.com/wisbech/greenfield`, published at `https://wisbech.github.io/greenfield/`.
If you read this file from a fork at `https://OWNER.github.io/REPO/install.md`, use `https://github.com/OWNER/REPO`
instead. If you read it anywhere else, ask the user which repository to use.

## 2. Check what is there

```sh
uname -s                    # must print Darwin
command -v git docker bun   # each one that prints nothing is missing
```

Greenfield supports macOS only. On anything else, stop and say so.

## 3. Install what is missing (ask first)

```sh
brew install --cask orbstack   # gives the docker command; then open OrbStack once: orb start
brew install oven-sh/bun/bun   # Bun
```

`docker info` must succeed before you go on.

## 4. Install greenfield

```sh
git clone https://github.com/wisbech/greenfield ~/.greenfield   # or the fork URL from section 1
cd ~/.greenfield && bun link
```

- If `~/.greenfield` already exists, update it instead: `git -C ~/.greenfield pull --ff-only`.
- Install only to `~/.greenfield`. Greenfield must run from a copy that no sandboxed agent can change, so never
  install it inside a project folder.

## 5. Check it

```sh
greenfield --help
```

It must print the usage text and a list of agents. If the command is not found, `~/.bun/bin` is missing from the
user's `PATH`: tell them the line to add to their shell profile, and do not edit the profile yourself.

## 6. Hand over to the user

Stop here and tell the user what is left. These steps need a person:

1. In any project folder, run `greenfield`. The first run builds the sandbox image, which takes a few minutes.
2. Log in when the agent asks. Use a subscription, or a local model:
   `greenfield allow local:11434` lets the sandbox reach Ollama on the Mac, then `greenfield claude-local --model <model>`.
3. When an agent reports a blocked host, run `greenfield allow <host>` on the Mac.
4. Other commands, all run on the Mac: `greenfield allow docker` (a Docker engine of its own for each project),
   `greenfield allow apt:<package>` (a system package in the sandbox image), `greenfield codex` or
   `greenfield opencode` (another agent).
5. To check that every guard holds, run `scripts/smoke.sh` from `~/.greenfield`. It starts containers, so run it
   only if the user asks.

## 7. Optional: add the judge to a repository

Only if the user asks. In a repository with a clean working tree:

```sh
greenfield adopt
```

It adds a protected-path check and a pull-request review under `.github/`, never overwrites a file, and prints what
it laid and what it skipped. Leave the result uncommitted for the user to read. The review needs one repository
secret, `CLAUDE_CODE_OAUTH_TOKEN`, which the user creates with `claude setup-token`. Do not create it for them.

## Report

Tell the user, in a few lines: what you installed, the output of `greenfield --help`, and the steps from section 6
that are theirs.
