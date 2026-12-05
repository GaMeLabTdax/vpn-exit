/**
 * dsh-vpn-exit 宿主半区。
 *
 * 只做三件事，不碰任何 DSH 内部状态：
 *   1. 向 webserver/index-inject 推一行「内联 script」，由页面自己挂载外部脚本
 *      （桌面端唯一生效的注入通道；内联行不会因路由缺失而 reject 启动）。
 *   2. 注册 GET /dsh-vpn-exit/widget.js —— 悬浮徽章的浏览器脚本。
 *   3. 注册 GET /dsh-vpn-exit/status —— 宿主侧出口探测（同源 JSON，作为页面
 *      直连探测失败时的兜底，也用于对比「页面出口」与「本机出口」）。
 *
 * 所有网络请求都是只读探测，不落盘；失败一律返回结构化错误。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WIDGET_FILE = path.join(HERE, '..', 'assets', 'widget.js')

const BASE_PATH = '/dsh-vpn-exit'
const WIDGET_URL = BASE_PATH + '/widget.js'
const STATUS_URL = BASE_PATH + '/status'
const ROW_MARK = WIDGET_URL

const STATUS_CACHE_MS = 30000
const UPSTREAM_TIMEOUT_MS = 6000

let widgetCache = ''

function widgetSource() {
  if (!widgetCache) widgetCache = fs.readFileSync(WIDGET_FILE, 'utf8')
  return widgetCache
}

/** 桌面端注入行：自己建 <script> 并吞掉 onerror，路由不在时静默失败。 */
const LOADER_SCRIPT =
  '(function(){try{if(window.__dshVpnExit)return;' +
  'var d=document.body||document.head||document.documentElement;if(!d)return;' +
  'var s=document.createElement("script");s.src=' + JSON.stringify(WIDGET_URL) + ';' +
  's.async=true;s.onerror=function(){};d.appendChild(s)}catch(e){}})()'

function json(res, code, value) {
  const body = JSON.stringify(value)
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

function text(res, code, body) {
  res.writeHead(code, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

function header(req, name) {
  try {
    return String((req && req.headers && req.headers[name]) || '')
  } catch (err) {
    return ''
  }
}

function isLoopbackAuthority(authority) {
  const host = String(authority || '').toLowerCase().replace(/^\[/, '').replace(/\](:\d+)?$/, '')
  if (!host) return true
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host === '::1') return true
  const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(:\d+)?$/.exec(host)
  return !!m && [m[1], m[2], m[3]].every((x) => Number(x) <= 255)
}

/* ---------- 出口探测 ---------- */

function pick(obj, key) {
  const value = obj == null ? undefined : obj[key]
  return typeof value === 'string' ? value : value == null ? '' : String(value)
}

function normalizeWho(j) {
  if (!j || j.success === false || !j.ip) return null
  const conn = j.connection || {}
  return {
    ip: pick(j, 'ip'),
    countryCode: pick(j, 'country_code'),
    country: pick(j, 'country'),
    region: pick(j, 'region'),
    city: pick(j, 'city'),
    org: pick(conn, 'org') || pick(conn, 'isp'),
    asn: pick(conn, 'asn'),
    source: 'ipwho.is',
  }
}

function normalizeIpapi(j) {
  if (!j || j.error || !j.ip) return null
  return {
    ip: pick(j, 'ip'),
    countryCode: pick(j, 'country_code'),
    country: pick(j, 'country_name'),
    region: pick(j, 'region'),
    city: pick(j, 'city'),
    org: pick(j, 'org'),
    asn: pick(j, 'asn'),
    source: 'ipapi.co',
  }
}

function normalizeIpinfo(j) {
  if (!j || !j.ip) return null
  return {
    ip: pick(j, 'ip'),
    countryCode: pick(j, 'country'),
    country: '',
    region: pick(j, 'region'),
    city: pick(j, 'city'),
    org: pick(j, 'org'),
    asn: '',
    source: 'ipinfo.io',
  }
}

const UPSTREAM = [
  { url: 'https://ipwho.is/', normalize: normalizeWho },
  { url: 'https://ipapi.co/json/', normalize: normalizeIpapi },
  { url: 'https://ipinfo.io/json', normalize: normalizeIpinfo },
]

async function probeUpstream() {
  const failures = []
  for (const provider of UPSTREAM) {
    const started = Date.now()
    try {
      const response = await fetch(provider.url, {
        headers: { accept: 'application/json', 'user-agent': 'dsh-vpn-exit/0.1' },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      })
      if (!response.ok) {
        failures.push(provider.url + ' HTTP ' + response.status)
        continue
      }
      const data = provider.normalize(await response.json())
      if (!data) {
        failures.push(provider.url + ' unusable payload')
        continue
      }
      return Object.assign(data, {
        ok: true,
        host: true,
        latencyMs: Date.now() - started,
        ts: Date.now(),
      })
    } catch (err) {
      failures.push(provider.url + ' ' + String((err && err.message) || err))
    }
  }
  return { ok: false, host: true, error: 'all providers failed', detail: failures, ts: Date.now() }
}

let statusCache = null
let statusInFlight = null

async function currentStatus() {
  const now = Date.now()
  if (statusCache && now - statusCache.at < STATUS_CACHE_MS) return statusCache.value
  if (statusInFlight) return statusInFlight
  statusInFlight = probeUpstream()
    .then((value) => {
      statusCache = { at: Date.now(), value }
      return value
    })
    .finally(() => {
      statusInFlight = null
    })
  return statusInFlight
}

/* ---------- 插件 ---------- */

export default {
  name: 'vpn-exit',
  apply(root) {
    const disposers = []
    try {
      root.effect(() => () => {
        for (const dispose of disposers) {
          try {
            dispose()
          } catch (err) {}
        }
      })
    } catch (err) {}

    // ① 注入行必须尽早进表：桌面端在宿主启动时一次性收集。
    try {
      disposers.push(
        root.on('webserver/index-inject', (table) => {
          try {
            if (!Array.isArray(table)) return
            for (const row of table) {
              if (!row) continue
              if (row.kind === 'script-src' && row.src === WIDGET_URL) return
              if (row.kind === 'script' && typeof row.text === 'string' && row.text.indexOf(ROW_MARK) >= 0) return
            }
            table.push({ kind: 'script', placement: 'body', text: LOADER_SCRIPT })
          } catch (err) {}
        }),
      )
    } catch (err) {}

    // ② 路由与浏览器形态的 index 注入需要 webServer。
    root.inject(['webServer'], (ctx) => {
      const webServer = ctx.webServer

      try {
        disposers.push(
          webServer.register({
            kind: 'exact',
            path: WIDGET_URL,
            handler: (req, res) => {
              if (req.method !== 'GET' && req.method !== 'HEAD') return text(res, 405, 'method not allowed')
              try {
                const source = widgetSource()
                res.writeHead(200, {
                  'Content-Type': 'application/javascript; charset=utf-8',
                  'Cache-Control': 'no-store',
                  'Content-Length': Buffer.byteLength(source),
                })
                res.end(req.method === 'HEAD' ? undefined : source)
              } catch (err) {
                text(res, 500, 'widget unavailable')
              }
            },
          }),
        )
      } catch (err) {
        console.warn('[vpn-exit] 注册 /widget.js 路由失败：' + String((err && err.message) || err))
      }

      try {
        disposers.push(
          webServer.register({
            kind: 'exact',
            path: STATUS_URL,
            handler: async (req, res) => {
              if (req.method !== 'GET' && req.method !== 'HEAD') return text(res, 405, 'method not allowed')
              const authority = header(req, 'host')
              if (authority && !isLoopbackAuthority(authority)) return json(res, 403, { ok: false, error: 'forbidden' })
              try {
                const value = await currentStatus()
                if (req.method === 'HEAD') {
                  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
                  res.end()
                  return
                }
                json(res, 200, value)
              } catch (err) {
                json(res, 502, { ok: false, host: true, error: String((err && err.message) || err) })
              }
            },
          }),
        )
      } catch (err) {
        console.warn('[vpn-exit] 注册 /status 路由失败：' + String((err && err.message) || err))
      }

      // 浏览器形态（dsh web）：index 经 tapIndex 变换，直接补一个 defer 脚本。
      try {
        disposers.push(
          webServer.tapIndex((html) => {
            try {
              if (typeof html !== 'string' || html.indexOf(WIDGET_URL) >= 0) return html
              const tag = '<script defer src="' + WIDGET_URL + '"></script>'
              if (html.indexOf('</body>') >= 0) return html.replace('</body>', tag + '</body>')
              return html + tag
            } catch (err) {
              return html
            }
          }),
        )
      } catch (err) {}
    })
  },
}
