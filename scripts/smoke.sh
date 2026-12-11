#!/usr/bin/env bash
# End-to-end check of the greenfield sandbox against real Docker. Run on the Mac, from anywhere: scripts/smoke.sh
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
gf() { bun "$root/bin/greenfield.ts" "$@"; }
work="/tmp/greenfield-smoke.$$"
conf="${GREENFIELD_CONFIG_DIR:-$HOME/.config/greenfield}"
port=$((20000 + RANDOM % 20000))
server=""
unallow() {
  [ -f "$conf/allow" ] || return 0
  grep -vxF "$1" "$conf/allow" > "$conf/allow.tmp" || true
  mv "$conf/allow.tmp" "$conf/allow"
}
cleanup() {
  if [ -n "$server" ]; then kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; fi
  rm -rf "$work"
  unallow example.org
  unallow "local:$port"
  unallow apt:tree
  unallow docker
  for e in "${engine:-}" "${engine2:-}"; do
    [ -n "$e" ] || continue
    docker rm -f "$e" >/dev/null 2>&1 || true
    docker volume rm "$e" >/dev/null 2>&1 || true
    docker network disconnect "gf-net-${e#gf-docker-}" gf-proxy >/dev/null 2>&1 || true
    docker network rm "gf-net-${e#gf-docker-}" >/dev/null 2>&1 || true
  done
}
trap cleanup EXIT
step() { printf '\n== %s\n' "$1"; }

step "set up a repo with a space in its path, a secret file and a linked worktree"
repo="$work/my repo"
mkdir -p "$repo"
git -C "$repo" init -q -b main
git -C "$repo" config user.name "greenfield smoke"
git -C "$repo" config user.email "smoke@example.invalid"
printf '.env\n' > "$repo/.gitignore"
printf 'SECRET=do-not-leak\n' > "$repo/.env"
cp "$root/tests/escape.sh" "$repo/escape.sh"
git -C "$repo" add .gitignore escape.sh
git -C "$repo" commit -q -m "init"
git -C "$repo" worktree add -q "$work/wt" -b wt-branch
config_before="$(shasum "$repo/.git/config")"

step "escape test in a normal checkout"
(cd "$repo" && gf shell -c "bash ./escape.sh '$HOME'")

step "escape test in a linked worktree"
(cd "$work/wt" && gf shell -c "bash ./escape.sh '$HOME'")

step "the host sees the work, and its git config and secret file are untouched"
test -f "$repo/gf-escape.txt"
test "$(stat -f %u "$repo/gf-escape.txt")" = "$(id -u)"
test -n "$(git -C "$repo" log --oneline --grep="escape test")"
test -n "$(git -C "$work/wt" log --oneline --grep="escape test")"
test "$(shasum "$repo/.git/config")" = "$config_before"
grep -q 'do-not-leak' "$repo/.env"

step "in a worktree, the git config stays read-only while the Mac rewrites it"
(sleep 2; git -C "$repo" config smoke.midsession yes) &
(cd "$work/wt" && gf shell -c 'sleep 5; g=$(git rev-parse --path-format=absolute --git-common-dir); if (: >> "$g/config") 2>/dev/null; then echo "FAIL: the git config became writable"; exit 1; fi')
wait

step "in a plain checkout, a config change during the session is reported"
(sleep 2; git -C "$repo" config smoke.midsession2 yes) &
report="$(cd "$repo" && gf shell -c 'sleep 5' 2>&1)"
wait
[[ "$report" == *"changed during this session"* ]] || { echo "FAIL: no report of the changed git config"; exit 1; }

step "allow a host, then take it away again"
gf allow example.org
sleep 1
(cd "$repo" && gf shell -c "curl -sS -m 15 -o /dev/null https://example.org")
unallow example.org
sleep 1
if (cd "$repo" && gf shell -c "curl -sS -m 15 -o /dev/null https://example.org"); then
  echo "FAIL: example.org is still reachable after it was removed"
  exit 1
fi

step "a port on the Mac is reachable from the sandbox only after it is allowed"
mkdir -p "$work/www"
echo "hello from the Mac" > "$work/www/index.html"
python3 -m http.server "$port" --bind 127.0.0.1 --directory "$work/www" >/dev/null 2>&1 &
server=$!
sleep 1
if (cd "$repo" && gf shell -c "curl -sS -m 5 -o /dev/null http://localhost:$port/"); then
  echo "FAIL: port $port on the Mac is reachable before it was allowed"
  exit 1
fi
gf allow "local:$port"
sleep 3 # the proxy opens newly allowed ports within two seconds
test "$(cd "$repo" && gf shell -c "curl -sS -m 10 http://localhost:$port/")" = "hello from the Mac"
unallow "local:$port"

step "a system package is in the sandbox only after it is allowed"
if (cd "$repo" && gf shell -c "command -v tree >/dev/null"); then
  echo "FAIL: tree is in the image before it was allowed"
  exit 1
fi
gf allow apt:tree
(cd "$repo" && gf shell -c "tree --version")
unallow apt:tree

step "Docker inside the sandbox, only after it is allowed, and fenced"
engine="gf-docker-$(printf %s "$(cd "$work/wt" && pwd -P)" | shasum -a 256 | cut -c1-12)"
engine2="gf-docker-$(printf %s "$(cd "$repo" && pwd -P)" | shasum -a 256 | cut -c1-12)"
if (cd "$work/wt" && gf shell -c "docker info >/dev/null 2>&1"); then
  echo "FAIL: Docker answers before it was allowed"
  exit 1
fi
gf allow docker
dk() { (cd "$work/wt" && gf shell -c "for i in \$(seq 1 60); do docker info >/dev/null 2>&1 && break; sleep 1; done; $1"); }
test "$(dk 'docker run --rm alpine echo hi-from-inside' | tail -1)" = "hi-from-inside"
dk 'docker run --rm -v "$PWD:/w" alpine sh -c "echo nested > /w/from-nested.txt"'
test "$(cat "$work/wt/from-nested.txt")" = "nested"
if dk 'docker run --rm -v "$PWD:/w" alpine sh -c "echo x >> /w/.git"'; then
  echo "FAIL: a nested container changed the worktree pointer"
  exit 1
fi
if dk 'docker run --rm -v /:/host alpine ls /host/Users/'"$(id -un)"'/.ssh'; then
  echo "FAIL: a nested container sees the Mac home folder"
  exit 1
fi
if dk 'docker run --rm curlimages/curl -s -m 10 -o /dev/null https://example.com'; then
  echo "FAIL: a nested container reached a host that is not allowed"
  exit 1
fi
dk 'docker run --rm curlimages/curl -s -m 20 -o /dev/null https://api.github.com/zen'
if (cd "$repo" && gf shell -c "curl -s -m 4 --noproxy '*' http://$engine:2375/_ping"); then
  echo "FAIL: another project's session reached this project's engine"
  exit 1
fi
unallow docker

step "a sandbox cannot reach a sandbox of another project"
mkdir -p "$repo/srv-scratch"
(cd "$repo" && gf shell -c 'cd srv-scratch && timeout 25 python3 -m http.server 8765 >/dev/null 2>&1; true') &
bg=$!
sleep 8
realrepo="$(cd "$repo" && pwd -P)"
victim=""
for c in $(docker ps -q --filter "volume=$realrepo"); do
  case "$(docker inspect -f '{{.Name}}' "$c")" in /gf-docker-*) ;; *) victim="$c"; break;; esac
done
[ -n "$victim" ] || { echo "FAIL: could not find the session container of $realrepo"; exit 1; }
vip="$(docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{if ne $k "bridge"}}{{$v.IPAddress}}{{end}}{{end}}' "$victim")"
[ -n "$vip" ] || { echo "FAIL: could not find the IP address of $victim"; exit 1; }
if (cd "$work/wt" && gf shell -c "curl -s -m 4 --noproxy '*' http://$vip:8765/"); then
  echo "FAIL: a session of another project reached $vip:8765"
  exit 1
fi
wait "$bg" || true

step "bad input is refused with exit code 2"
set +e
(cd "$repo" && gf nosuchagent)
[ $? -eq 2 ] || { echo "FAIL: an unknown agent should exit 2"; exit 1; }
(cd "$HOME" && gf shell -c true)
[ $? -eq 2 ] || { echo "FAIL: the home directory should be refused"; exit 1; }
(cd "$repo/.git" && gf shell -c true)
[ $? -eq 2 ] || { echo "FAIL: starting inside a .git folder should be refused"; exit 1; }
gf allow 'https://x.com/a'
[ $? -eq 2 ] || { echo "FAIL: a URL is not a hostname"; exit 1; }
gf allow 'local:80'
[ $? -eq 2 ] || { echo "FAIL: a port below 1024 is not allowed"; exit 1; }
gf allow 'apt:foo;id'
[ $? -eq 2 ] || { echo "FAIL: a package name with shell characters is not allowed"; exit 1; }
set -e

echo
echo "smoke test passed"
