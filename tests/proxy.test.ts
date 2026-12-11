import { expect, test } from "bun:test";
import { DOCKER_HOSTS, hostList, isAllowed, isPrivate, parseAllow, parseLocal } from "../template/sandbox/proxy.mjs";

test("parseAllow ignores comments and blank lines and lowercases", () => {
  expect(parseAllow("# c\n\nExample.COM  # trailing\n\t.dot.org\n")).toEqual(["example.com", ".dot.org"]);
  expect(parseAllow("")).toEqual([]);
});

test("a plain entry matches that host only", () => {
  const list = ["example.com"];
  expect(isAllowed("example.com", 443, list)).toBe(true);
  expect(isAllowed("EXAMPLE.com.", 443, list)).toBe(true);
  expect(isAllowed("sub.example.com", 443, list)).toBe(false);
  expect(isAllowed("notexample.com", 443, list)).toBe(false);
});

test("a dotted entry also matches subdomains", () => {
  const list = [".dot.org"];
  expect(isAllowed("a.dot.org", 443, list)).toBe(true);
  expect(isAllowed("dot.org", 443, list)).toBe(true);
  expect(isAllowed("baddot.org", 443, list)).toBe(false);
});

test("only port 443 is allowed, and unknown or empty hosts are denied", () => {
  expect(isAllowed("example.com", 80, ["example.com"])).toBe(false);
  expect(isAllowed("example.com", 8443, ["example.com"])).toBe(false);
  expect(isAllowed("1.1.1.1", 443, ["example.com"])).toBe(false);
  expect(isAllowed("", 443, ["example.com"])).toBe(false);
});

test("private, loopback and link-local addresses are private", () => {
  for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.9", "192.168.1.93", "169.254.169.254", "0.250.250.254", "100.64.0.1"])
    expect(isPrivate(a)).toBe(true);
  for (const a of ["1.1.1.1", "140.82.112.3", "172.32.0.1"]) expect(isPrivate(a)).toBe(false);
});

test("parseLocal picks the valid local ports from the allow file, once each", () => {
  const text = "example.com\nlocal:11434\nLOCAL:1234 # LM Studio\nlocal:80\nlocal:8080\nlocal:99999\nlocal:abc\nlocal:11434\n";
  expect(parseLocal(text)).toEqual([11434, 1234]);
  expect(parseLocal("")).toEqual([]);
  expect(isAllowed("local", 443, parseAllow(text))).toBe(false);
});

test("hostList drops local:, apt: and docker entries", () => {
  expect(hostList("github.com\n", "example.org\nlocal:11434\napt:tree\n")).toEqual(["github.com", "example.org"]);
});

test("hostList adds the registries only when the owner's file has docker", () => {
  expect(hostList("github.com\n", "docker\n")).toEqual(["github.com", ...DOCKER_HOSTS]);
  expect(isAllowed("docker", 443, hostList("", "docker\n"))).toBe(false);
  expect(hostList("docker\n", "")).toEqual([]);
});
