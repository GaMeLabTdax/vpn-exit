import plugin from '../lib/index.js'

const routes = new Map()
const table = []
const webServer = {
  register(route) {
    routes.set(route.path, route)
    return () => routes.delete(route.path)
  },
  tapIndex() {
    return () => {}
  },
}

const root = {
  effect() { return () => {} },
  on(event, handler) {
    if (event === 'webserver/index-inject') handler(table)
    return () => {}
  },
  inject(_deps, cb) { cb({ webServer }) },
}

plugin.apply(root)
plugin.apply(root) // second load must not duplicate the row

function fakeReq(method, host) {
  return { method, headers: { host }, url: '/dsh-vpn-exit/status' }
}

function run(route, req) {
  return new Promise((resolve) => {
    const res = {
      status: 0,
      headers: null,
      body: '',
      writeHead(code, headers) { this.status = code; this.headers = headers; return this },
      end(chunk) { if (chunk !== undefined) this.body += chunk; resolve(this) },
    }
    Promise.resolve(route.handler(req, res)).catch((err) => resolve({ status: -1, body: String(err) }))
  })
}

const out = { name: plugin.name, rows: table.length, routes: [...routes.keys()] }

const row = table[0]
out.rowKind = row && row.kind
out.rowTextHasUrl = !!(row && row.text.includes('/dsh-vpn-exit/widget.js'))
try {
  new Function(row.text)
  out.loaderSyntax = 'ok'
} catch (err) {
  out.loaderSyntax = String(err.message)
}
try {
  out.dedupe = 'rows=' + table.length
} catch (err) {}

const widgetRoute = routes.get('/dsh-vpn-exit/widget.js')
const w = await run(widgetRoute, fakeReq('GET', '127.0.0.1:62043'))
out.widget = { status: w.status, bytes: w.body.length, marked: w.body.includes('__dshVpnExit') }
const wh = await run(widgetRoute, fakeReq('HEAD', '127.0.0.1:62043'))
out.widgetHead = { status: wh.status, bytes: wh.body.length }

const statusRoute = routes.get('/dsh-vpn-exit/status')
const started = Date.now()
const s = await run(statusRoute, fakeReq('GET', '127.0.0.1:62043'))
out.status = { http: s.status, ms: Date.now() - started, body: String(s.body).slice(0, 400) }

const forbidden = await run(statusRoute, fakeReq('GET', 'evil.example.com'))
out.forbidden = { http: forbidden.status, body: String(forbidden.body).slice(0, 120) }

const post = await run(statusRoute, fakeReq('POST', '127.0.0.1:62043'))
out.post = { http: post.status, body: String(post.body).slice(0, 80) }

console.log(JSON.stringify(out, null, 2))
