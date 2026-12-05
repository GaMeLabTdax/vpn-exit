/*
 * dsh-vpn-exit —— 悬浮 VPN 出口徽章（浏览器脚本）。
 *
 * 设计约束：
 *   - 纯 DOM 注入，不依赖 React 宿主，不注册全局事件拦截；
 *   - 全部样式锁在 Shadow DOM 里，不受页面主题/皮肤影响；
 *   - 探测顺序：页面直连多家 IP 接口（反映浏览器真实出口）→ 失败时回退到
 *     宿主的同源接口 /dsh-vpn-exit/status；两条结果不一致时并列显示，
 *     方便识别「浏览器代理」与「系统级 VPN」的差别；
 *   - 位置可拖拽并记忆，120s 自动刷新，点击徽章打开详情面板。
 */
(function () {
  'use strict'
  if (window.__dshVpnExit) return
  window.__dshVpnExit = true

  var BASE = '/dsh-vpn-exit'
  var HOST_ID = 'dsh-vpn-exit-host'
  var LS_POS = 'dsh-vpn-exit:pos'
  var LS_LAST = 'dsh-vpn-exit:last'
  var REFRESH_MS = 120000
  var PROVIDER_TIMEOUT = 6000
  var HOST_TIMEOUT = 8000
  var STYLE_ID = 'dsh-vpn-exit-style'

  var PROVIDERS = [
    { url: 'https://ipwho.is/', norm: normWho },
    { url: 'https://ipapi.co/json/', norm: normIpapi },
    { url: 'https://ipinfo.io/json', norm: normIpinfo }
  ]

  function pick(obj, key) {
    var v = obj == null ? undefined : obj[key]
    if (typeof v === 'string') return v
    return v == null ? '' : String(v)
  }

  function normWho(j) {
    if (!j || j.success === false || !j.ip) return null
    var c = j.connection || {}
    return { ip: pick(j, 'ip'), countryCode: pick(j, 'country_code'), country: pick(j, 'country'), region: pick(j, 'region'), city: pick(j, 'city'), org: pick(c, 'org') || pick(c, 'isp'), asn: pick(c, 'asn'), source: 'ipwho.is' }
  }
  function normIpapi(j) {
    if (!j || j.error || !j.ip) return null
    return { ip: pick(j, 'ip'), countryCode: pick(j, 'country_code'), country: pick(j, 'country_name'), region: pick(j, 'region'), city: pick(j, 'city'), org: pick(j, 'org'), asn: pick(j, 'asn'), source: 'ipapi.co' }
  }
  function normIpinfo(j) {
    if (!j || !j.ip) return null
    return { ip: pick(j, 'ip'), countryCode: pick(j, 'country'), country: '', region: pick(j, 'region'), city: pick(j, 'city'), org: pick(j, 'org'), asn: '', source: 'ipinfo.io' }
  }

  function timeoutSignal(ms) {
    try {
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms)
    } catch (err) {}
    var ctrl = new AbortController()
    setTimeout(function () { try { ctrl.abort() } catch (err) {} }, ms)
    return ctrl.signal
  }

  function fetchJson(url, ms) {
    return fetch(url, { cache: 'no-store', signal: timeoutSignal(ms), credentials: 'omit' }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status)
      return res.json()
    })
  }

  function probeDirect() {
    var index = 0
    function next() {
      if (index >= PROVIDERS.length) return Promise.reject(new Error('no provider answered'))
      var provider = PROVIDERS[index++]
      var started = Date.now()
      return fetchJson(provider.url, PROVIDER_TIMEOUT).then(function (json) {
        var data = provider.norm(json)
        if (!data) return next()
        data.ok = true
        data.direct = true
        data.latencyMs = Date.now() - started
        data.ts = Date.now()
        return data
      }).catch(function () { return next() })
    }
    return next()
  }

  function probeHost() {
    return fetchJson(BASE + '/status', HOST_TIMEOUT).then(function (json) {
      if (!json || json.ok !== true) throw new Error('host probe failed')
      json.direct = false
      return json
    })
  }

  var regionNames = null
  function zhCountry(code) {
    var cc = String(code || '').toUpperCase()
    if (!cc || cc.length !== 2) return ''
    try {
      if (!regionNames && typeof Intl !== 'undefined' && Intl.DisplayNames) regionNames = new Intl.DisplayNames(['zh-CN'], { type: 'region' })
      if (regionNames) return regionNames.of(cc) || ''
    } catch (err) {}
    return ''
  }

  function flagOf(code) {
    var cc = String(code || '').toUpperCase()
    if (!/^[A-Z]{2}$/.test(cc)) return '🌐'
    try {
      return String.fromCodePoint(0x1f1e6 + cc.charCodeAt(0) - 65, 0x1f1e6 + cc.charCodeAt(1) - 65)
    } catch (err) {
      return '🌐'
    }
  }

  function uniqParts(list) {
    var seen = {}
    var out = []
    for (var i = 0; i < list.length; i++) {
      var item = list[i]
      if (!item) continue
      var key = String(item).toLowerCase()
      if (seen[key]) continue
      seen[key] = 1
      out.push(item)
    }
    return out
  }

  function placeText(data) {
    var country = zhCountry(data.countryCode) || data.country
    var place = data.city || data.region
    return uniqParts([country, place]).join(' · ') || data.region || data.countryCode || '未知位置'
  }

  function timeText(ts) {
    try {
      return new Date(ts || Date.now()).toLocaleTimeString('zh-CN', { hour12: false })
    } catch (err) {
      return ''
    }
  }

  function clamp(value, min, max) {
    if (max < min) return min
    return Math.max(min, Math.min(max, value))
  }

  function ready(fn) {
    if (document.body) return fn()
    document.addEventListener('DOMContentLoaded', fn, { once: true })
  }

  ready(function () {
    if (document.getElementById(HOST_ID)) return

    var host = document.createElement('div')
    host.id = HOST_ID
    host.setAttribute('data-dsh-vpn-exit', '')
    document.body.appendChild(host)
    var shadow = host.attachShadow({ mode: 'open' })

    var style = document.createElement('style')
    style.id = STYLE_ID
    style.textContent = [
      ':host{all:initial}',
      '.wrap{position:fixed;right:18px;bottom:150px;z-index:2147483600;font:12px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",system-ui,sans-serif;color:#e9eef6}',
      '.pill{display:inline-flex;align-items:center;gap:7px;padding:6px 11px;border-radius:999px;cursor:grab;user-select:none;',
      'background:rgba(16,21,30,.88);border:1px solid rgba(255,255,255,.14);box-shadow:0 6px 20px rgba(0,0,0,.35);',
      'backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);transition:border-color .15s,background .15s;white-space:nowrap;max-width:min(360px,70vw)}',
      '.pill:hover{border-color:rgba(120,190,255,.45);background:rgba(20,27,38,.94)}',
      '.pill:active{cursor:grabbing}',
      '.dot{width:8px;height:8px;border-radius:50%;background:#7b8794;flex:none;box-shadow:0 0 0 3px rgba(123,135,148,.15)}',
      '.dot.ok{background:#3ddc84;box-shadow:0 0 0 3px rgba(61,220,132,.16)}',
      '.dot.loading{background:#ffb020;box-shadow:0 0 0 3px rgba(255,176,32,.16);animation:vpnPulse 1s ease-in-out infinite}',
      '.dot.error{background:#ff5d5d;box-shadow:0 0 0 3px rgba(255,93,93,.16)}',
      '@keyframes vpnPulse{0%,100%{opacity:.45}50%{opacity:1}}',
      '.flag{font-size:13px;line-height:1;flex:none}',
      '.geo{overflow:hidden;text-overflow:ellipsis;font-weight:600;letter-spacing:.2px}',
      '.ip{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;opacity:.62;flex:none}',
      '.panel{position:absolute;right:0;bottom:calc(100% + 9px);width:292px;box-sizing:border-box;padding:12px;border-radius:12px;',
      'background:rgba(13,17,24,.97);border:1px solid rgba(255,255,255,.13);box-shadow:0 18px 40px rgba(0,0,0,.5);',
      'opacity:0;transform:translateY(6px);pointer-events:none;transition:opacity .16s,transform .16s}',
      '.wrap.open .panel{opacity:1;transform:translateY(0);pointer-events:auto}',
      '.panel-head{display:flex;align-items:baseline;justify-content:space-between;margin-bottom:9px}',
      '.panel-title{font-weight:700;font-size:12px;letter-spacing:.4px}',
      '.panel-time{opacity:.45;font-size:10px}',
      '.row{display:flex;gap:10px;padding:3px 0;align-items:baseline}',
      '.k{flex:none;width:48px;opacity:.5;font-size:10px}',
      '.v{flex:1;min-width:0;overflow-wrap:anywhere;font-size:11px}',
      '.v.mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace}',
      '.row.hostrow{display:none;border-top:1px dashed rgba(255,255,255,.12);margin-top:5px;padding-top:6px}',
      '.row.hostrow.show{display:flex}',
      '.actions{display:flex;gap:6px;margin-top:11px}',
      '.btn{flex:1;appearance:none;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#dfe7f2;',
      'border-radius:8px;padding:5px 0;font:inherit;font-size:11px;cursor:pointer;transition:background .15s,border-color .15s}',
      '.btn:hover{background:rgba(120,190,255,.16);border-color:rgba(120,190,255,.4)}',
      '.btn:active{background:rgba(120,190,255,.24)}',
      '.hint{font-size:10px;opacity:.4;margin-top:8px;line-height:1.4}'
    ].join('')

    var wrap = document.createElement('div')
    wrap.className = 'wrap'
    wrap.innerHTML = [
      '<div class="pill" role="status" aria-live="polite" title="VPN 出口 · 点击查看详情，拖动可移动">',
      '  <span class="dot"></span><span class="flag">🌐</span><span class="geo">探测出口…</span><span class="ip"></span>',
      '</div>',
      '<div class="panel" role="dialog" aria-label="VPN 出口详情">',
      '  <div class="panel-head"><span class="panel-title">VPN 出口</span><span class="panel-time"></span></div>',
      '  <div class="row"><span class="k">出口 IP</span><span class="v mono ipv">—</span></div>',
      '  <div class="row"><span class="k">位置</span><span class="v loc">—</span></div>',
      '  <div class="row"><span class="k">网络</span><span class="v org">—</span></div>',
      '  <div class="row"><span class="k">来源</span><span class="v src">—</span></div>',
      '  <div class="row hostrow"><span class="k">本机出口</span><span class="v hostv">—</span></div>',
      '  <div class="actions"><button class="btn refresh" type="button">刷新</button><button class="btn copy" type="button">复制 IP</button><button class="btn reset" type="button">归位</button></div>',
      '  <div class="hint">页面直连探测反映浏览器真实出口；「本机出口」来自 DSH 宿主进程，两者不一致通常意味着浏览器代理与系统 VPN 走了不同链路。</div>',
      '</div>'
    ].join('')

    shadow.appendChild(style)
    shadow.appendChild(wrap)

    var pill = wrap.querySelector('.pill')
    var dot = wrap.querySelector('.dot')
    var flagEl = wrap.querySelector('.flag')
    var geoEl = wrap.querySelector('.geo')
    var ipEl = wrap.querySelector('.ip')
    var panel = wrap.querySelector('.panel')
    var timeEl = wrap.querySelector('.panel-time')
    var ipvEl = wrap.querySelector('.ipv')
    var locEl = wrap.querySelector('.loc')
    var orgEl = wrap.querySelector('.org')
    var srcEl = wrap.querySelector('.src')
    var hostRow = wrap.querySelector('.hostrow')
    var hostvEl = wrap.querySelector('.hostv')

    var busy = false
    var data = null
    var hostData = null
    var lastRefresh = 0
    var panelOpen = false

    function paintDot(kind) {
      dot.className = 'dot' + (kind ? ' ' + kind : '')
    }

    function renderHost() {
      var show = !!(hostData && hostData.ip && (!data || hostData.ip !== data.ip))
      hostRow.className = 'row hostrow' + (show ? ' show' : '')
      if (show) hostvEl.textContent = hostData.ip + (hostData.countryCode ? ' · ' + (zhCountry(hostData.countryCode) || hostData.countryCode) : '')
    }

    function applyData(next) {
      data = next
      try {
        localStorage.setItem(LS_LAST, JSON.stringify({ at: Date.now(), value: next }))
      } catch (err) {}
      paintDot('ok')
      flagEl.textContent = flagOf(next.countryCode)
      geoEl.textContent = placeText(next)
      ipEl.textContent = next.ip || ''
      ipvEl.textContent = next.ip || '—'
      locEl.textContent = uniqParts([zhCountry(next.countryCode) || next.country, next.region, next.city]).join(' · ') || '—'
      orgEl.textContent = [next.org || '—', next.asn ? 'AS' + String(next.asn).replace(/^AS/i, '') : ''].filter(function (x) { return !!x }).join(' · ')
      srcEl.textContent = (next.direct === false ? 'DSH 宿主' : (next.source || '直连')) + (next.latencyMs ? ' · ' + next.latencyMs + 'ms' : '')
      timeEl.textContent = timeText(next.ts || Date.now())
      renderHost()
    }

    function applyError() {
      paintDot('error')
      geoEl.textContent = '出口未知 · 点我重试'
      ipEl.textContent = ''
      if (!data) {
        ipvEl.textContent = '—'
        locEl.textContent = '—'
        orgEl.textContent = '—'
        srcEl.textContent = '探测失败'
      }
      renderHost()
    }

    function refresh() {
      if (busy) return
      busy = true
      lastRefresh = Date.now()
      if (!data) paintDot('loading')
      var direct = probeDirect().catch(function () { return null })
      var viaHost = probeHost().catch(function () { return null })
      Promise.all([direct, viaHost]).then(function (results) {
        busy = false
        var d = results[0]
        var h = results[1]
        hostData = h
        if (d) applyData(d)
        else if (h) applyData(h)
        else applyError()
      }).catch(function () {
        busy = false
        applyError()
      })
    }

    function setPos(left, top) {
      wrap.style.left = left + 'px'
      wrap.style.top = top + 'px'
      wrap.style.right = 'auto'
      wrap.style.bottom = 'auto'
    }

    function savedPos() {
      try {
        var stored = JSON.parse(localStorage.getItem(LS_POS) || 'null')
        if (stored && isFinite(stored.left) && isFinite(stored.top)) return stored
      } catch (err) {}
      return null
    }

    function clampSaved() {
      var stored = savedPos()
      if (!stored) return
      var rect = wrap.getBoundingClientRect()
      var left = clamp(stored.left, 4, Math.max(4, window.innerWidth - rect.width - 4))
      var top = clamp(stored.top, 4, Math.max(4, window.innerHeight - rect.height - 4))
      setPos(left, top)
    }

    function resetPos() {
      try { localStorage.removeItem(LS_POS) } catch (err) {}
      wrap.style.left = ''
      wrap.style.top = ''
      wrap.style.right = '18px'
      wrap.style.bottom = '150px'
    }

    function togglePanel(open) {
      panelOpen = typeof open === 'boolean' ? open : !panelOpen
      wrap.className = 'wrap' + (panelOpen ? ' open' : '')
    }

    var drag = null
    var moved = false

    pill.addEventListener('pointerdown', function (ev) {
      if (ev.button !== 0) return
      var rect = wrap.getBoundingClientRect()
      drag = { x: ev.clientX, y: ev.clientY, left: rect.left, top: rect.top }
      moved = false
      try { pill.setPointerCapture(ev.pointerId) } catch (err) {}
    })

    pill.addEventListener('pointermove', function (ev) {
      if (!drag) return
      var dx = ev.clientX - drag.x
      var dy = ev.clientY - drag.y
      if (!moved && Math.abs(dx) + Math.abs(dy) > 5) moved = true
      if (!moved) return
      var rect = wrap.getBoundingClientRect()
      setPos(
        clamp(drag.left + dx, 4, Math.max(4, window.innerWidth - rect.width - 4)),
        clamp(drag.top + dy, 4, Math.max(4, window.innerHeight - rect.height - 4))
      )
    })

    function endDrag(ev) {
      if (!drag) return
      var wasMoved = moved
      drag = null
      moved = false
      try { pill.releasePointerCapture(ev.pointerId) } catch (err) {}
      if (wasMoved) {
        var rect = wrap.getBoundingClientRect()
        try { localStorage.setItem(LS_POS, JSON.stringify({ left: rect.left, top: rect.top })) } catch (err) {}
      } else {
        togglePanel()
      }
    }

    pill.addEventListener('pointerup', endDrag)
    pill.addEventListener('pointercancel', endDrag)

    shadow.addEventListener('pointerdown', function (ev) {
      var path = typeof ev.composedPath === 'function' ? ev.composedPath() : []
      var inside = false
      for (var i = 0; i < path.length; i++) if (path[i] === wrap || path[i] === pill) { inside = true; break }
      var insidePanel = false
      for (var j = 0; j < path.length; j++) if (path[j] === panel) { insidePanel = true; break }
      if (!inside && !insidePanel) togglePanel(false)
    })

    shadow.querySelector('.refresh').addEventListener('click', function () { if (!busy) refresh() })
    shadow.querySelector('.copy').addEventListener('click', function () {
      var text = (data && data.ip) || ''
      if (!text) return
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text)
        else {
          var ta = document.createElement('textarea')
          ta.value = text
          document.body.appendChild(ta)
          ta.select()
          document.execCommand('copy')
          document.body.removeChild(ta)
        }
      } catch (err) {}
    })
    shadow.querySelector('.reset').addEventListener('click', function () { resetPos() })

    window.addEventListener('resize', clampSaved)
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && Date.now() - lastRefresh > 60000) refresh()
    })
    window.addEventListener('online', function () { refresh() })
    window.addEventListener('offline', function () { applyError() })

    try {
      var cached = JSON.parse(localStorage.getItem(LS_LAST) || 'null')
      if (cached && cached.value && cached.value.ok) applyData(cached.value)
    } catch (err) {}

    clampSaved()
    paintDot('loading')
    refresh()
    setInterval(function () { if (document.visibilityState === 'visible') refresh() }, REFRESH_MS)
  })
})()