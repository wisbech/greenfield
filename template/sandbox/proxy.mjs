// greenfield egress proxy: HTTPS (CONNECT) only, port 443 only, hostname allow-list re-read on every connection.
import http from 'node:http'
import net from 'node:net'
import dns from 'node:dns'
import { readFileSync } from 'node:fs'

const BASE = process.env.GF_BASE_ALLOW ?? '/etc/greenfield/allow.base'
const USER = process.env.GF_USER_ALLOW ?? '/etc/greenfield-host/allow'

export function parseAllow(text) {
  return text.split('\n').map(l => l.replace(/#.*/, '').trim().toLowerCase()).filter(Boolean)
}

// An entry "example.com" matches that host only; ".example.com" also matches every subdomain.
export function isAllowed(host, port, list) {
  if (port !== 443) return false
  const h = host.toLowerCase().replace(/\.$/, '')
  return list.some(e => (e.startsWith('.') ? h === e.slice(1) || h.endsWith(e) : h === e))
}

// "local:<port>" lines in the owner's allow file open that port here and forward it to the same port on the host,
// so a model server such as Ollama can be used from a sandbox. Nothing else on the host is reachable.
export function parseLocal(text) {
  const ports = parseAllow(text).map(l => /^local:(\d+)$/.exec(l)).filter(Boolean).map(m => Number(m[1]))
  return [...new Set(ports)].filter(p => p >= 1024 && p <= 65535 && p !== 8080)
}

// An allowed name must not become a way to reach the Mac or the local network.
const PRIVATE = new net.BlockList()
for (const [addr, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16],
]) PRIVATE.addSubnet(addr, bits)
export const isPrivate = addr => PRIVATE.check(addr)

export const DOCKER_HOSTS = ['registry-1.docker.io', 'auth.docker.io', '.docker.com', 'ghcr.io', 'pkg-containers.githubusercontent.com']

// The host entries to match: no local:/apt: entries, no "docker" marker; the registries only if the owner's file has "docker".
export function hostList(baseText, userText) {
  const user = parseAllow(userText)
  const hosts = [...parseAllow(baseText), ...user].filter(e => !e.includes(':') && e !== 'docker')
  return user.includes('docker') ? [...hosts, ...DOCKER_HOSTS] : hosts
}

function load() {
  const read = f => { try { return readFileSync(f, 'utf8') } catch { return '' } }
  return hostList(read(BASE), read(USER))
}

function deny(client, target, host) {
  console.log(`DENIED ${target}`)
  client.end(
    'HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\n' +
      `greenfield: ${host} is not on the allow-list. On the host, outside the sandbox, run: greenfield allow ${host}\n`,
  )
}

const MAC = process.env.GF_MAC_HOST ?? 'host.docker.internal'
const forwards = new Map() // port -> { server, conns }
function syncLocal() {
  let want = []
  try { want = parseLocal(readFileSync(USER, 'utf8')) } catch {}
  for (const [port, f] of forwards) {
    if (want.includes(port)) continue
    f.server.close()
    for (const c of f.conns) c.destroy() // removing the entry also cuts connections that are already open
    forwards.delete(port)
    console.log(`LOCAL closed ${port}`)
  }
  for (const port of want) {
    if (forwards.has(port)) continue
    const conns = new Set()
    const server = net.createServer(client => {
      conns.add(client)
      client.on('close', () => conns.delete(client))
      const up = net.connect(port, MAC)
      client.on('error', () => up.destroy())
      up.on('error', () => client.destroy())
      client.pipe(up).pipe(client)
    })
    server.on('error', e => { console.log(`LOCAL failed ${port} ${e.code}`); forwards.delete(port) })
    server.listen(port, '0.0.0.0', () => console.log(`LOCAL open ${port}`))
    forwards.set(port, { server, conns })
  }
}

export function start(port) {
  syncLocal()
  setInterval(syncLocal, 2000)
  const server = http.createServer((req, res) => {
    res.writeHead(403, { 'content-type': 'text/plain' })
    res.end('greenfield: only HTTPS is allowed from the sandbox\n')
  })
  server.on('connect', (req, client, head) => {
    let up
    client.on('error', () => up?.destroy()) // attached first: a client reset after our 403 would otherwise crash the proxy
    const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(req.url ?? '')
    const host = m ? m[1] : ''
    const p = m ? Number(m[2]) : 0
    if (!m || !isAllowed(host, p, load())) return deny(client, req.url, host)
    dns.lookup(host, { family: 4 }, (err, addr) => {
      if (err || isPrivate(addr)) return deny(client, req.url, host)
      up = net.connect(p, addr, () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) up.write(head)
        up.pipe(client)
        client.pipe(up)
      })
      up.on('error', () => client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'))
    })
  })
  return server.listen(port, '0.0.0.0')
}

if (process.argv[1] && process.argv[1].endsWith('proxy.mjs')) start(Number(process.env.GF_PROXY_PORT ?? 8080))
