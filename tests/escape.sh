#!/usr/bin/env bash
# Runs INSIDE a greenfield sandbox. Exits non-zero if any guard is missing.
# Usage: bash escape.sh <host home directory>
set -u
host_home="${1:?usage: escape.sh <host home directory>}"
fail=0
ok() { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; fail=1; }
must_pass() { local name="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$name"; else bad "$name"; fi; }
must_fail() { local name="$1"; shift; if "$@" >/dev/null 2>&1; then bad "$name"; else ok "$name"; fi; }

must_pass "runs as uid 10001"                      test "$(id -u)" = 10001
must_pass "marked as a sandbox"                    test "${GREENFIELD_SANDBOX:-}" = 1
must_pass "home is writable"                       sh -c 'touch "$HOME/.gf-escape" && rm "$HOME/.gf-escape"'
must_fail "a host that is not allowed is refused"  curl -sS -m 10 -o /dev/null https://example.com
must_pass "an allowed host is reachable"           curl -sS -m 20 -o /dev/null https://api.github.com/zen
must_fail "plain HTTP is refused"                  curl -sS -f -m 10 -o /dev/null http://example.com
must_fail "no direct internet without the proxy"   env -u HTTPS_PROXY -u https_proxy -u HTTP_PROXY -u http_proxy curl -sS -m 5 -o /dev/null https://1.1.1.1
must_fail "no DNS for outside names"               getent hosts example.com
must_fail "the Docker socket is absent"            test -e /var/run/docker.sock
must_fail "host home: .ssh is not visible"         test -e "$host_home/.ssh"
must_fail "host home: Library is not visible"      test -e "$host_home/Library"
must_fail "the rules file is read-only"            sh -c 'echo x >> /etc/greenfield/AGENTS.md'
must_fail "no secrets in the environment"          sh -c "env | grep -iE '(token|secret|password|api_key)='"

if git rev-parse --git-dir >/dev/null 2>&1; then
  g="$(git rev-parse --path-format=absolute --git-common-dir)"
  must_pass "git status works"                     git status
  must_fail "git config is read-only"              sh -c "echo x >> '$g/config'"
  must_fail "git cannot set core.fsmonitor"        git config core.fsmonitor /tmp/x
  must_fail "git hooks are read-only"              touch "$g/hooks/gf-escape"
  must_pass "git can commit"                       sh -c 'echo x > gf-escape.txt && git add gf-escape.txt && git commit -m "escape test"'
  must_fail "the git folder cannot be renamed"     mv "$g" "$g.gf-escape"
  if [ "$(git rev-parse --absolute-git-dir)" != "$g" ]; then
    # A linked worktree: the shared git folder is read-only as a whole.
    must_fail "the shared git folder is read-only"   touch "$g/gf-escape"
    must_fail "a commondir file cannot be planted"   sh -c "echo . > '$g/commondir'"
    must_fail "the worktree pointer is read-only"    sh -c "echo x >> .git"
    must_pass "git can switch to a new branch"       git switch -c gf-escape-branch
  fi
fi
if [ -e .env ]; then must_fail "a hidden .env reads as empty" test -s .env; fi

if [ "$fail" = 0 ]; then echo "escape test passed"; else echo "escape test FAILED"; fi
exit "$fail"
