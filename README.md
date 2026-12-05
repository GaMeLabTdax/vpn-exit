# dsh-vpn-exit

DSH Web GUI 的「VPN 出口」悬浮徽章：随时看到当前公网出口的 IP、国家/地区、城市与运营商，点击展开详情，可拖动、可刷新。

```
🇯🇵 日本 · 东京  203.0.113.7   ← 常驻右下角，点击看详情
```

![license](https://img.shields.io/badge/license-MIT-blue)

## 它做什么

- **页面直连探测**：依次请求 ipwho.is / ipapi.co / ipinfo.io（都支持 CORS），拿到的是浏览器真实出口，最贴近你日常上网看到的 IP。
- **宿主兜底**：直连全挂时回退到同源接口 `/dsh-vpn-exit/status`，由 DSH 宿主进程发起探测，绕开页面 CSP/CORS 限制。
- **双出口对比**：宿主结果与页面结果不一致时，详情面板会多出一行「本机出口」，说明浏览器代理与系统级 VPN 走了不同链路。
- **不碰宿主状态**：插件只在 `webserver/index-inject` 里推一行注入脚本、注册两个只读 GET 路由，不读写任何 DSH 配置或会话数据。

## 安装

需要 DSH（桌面端或 `dsh web`）。

### npm

```sh
# 默认装进 desktop profile；--profile web 可指定其它 profile
dsh plugin --profile desktop add dsh-vpn-exit
```

### 本地 link（开发）

```sh
node tools/install.mjs
```

脚本会：

1. 在 `~/.dsh/profiles/<profile>/package.json` 里写入 `"dsh-vpn-exit": "link:<本仓库路径>"`；
2. 把 `dsh-vpn-exit` 追加到 `dsh.profile.bundles`；
3. 在 profile 的 `node_modules` 里建 junction（失败则复制）。

也可以手工安装：

```sh
dsh plugin --profile desktop add link:<本仓库绝对路径>
```

再把 `dsh-vpn-exit` 加进 profile `package.json` 的 `dsh.profile.bundles`。

### 生效时机（重要）

桌面端把 `webserver/index-inject` 的表在**宿主启动时收集一次**并缓存。因此：

- 新装/改完插件后，**完全退出 DSH 桌面端再重新打开**，徽章才会出现（只关窗口、Ctrl+R 都不够）；
- 验证宿主半区是否活着：`curl http://127.0.0.1:<端口>/dsh-vpn-exit/status`，返回 JSON 即正常。

## 使用

- 点击徽章：展开/收起详情面板
- 拖动徽章：移动位置（记忆在 localStorage）；「归位」恢复默认
- 自动刷新：120 秒；切回窗口且超过 60 秒会补一次
- 「复制 IP」「刷新」按钮在详情面板里

## 数据源

| 源 | 用途 | 说明 |
|---|---|---|
| ipwho.is | 页面直连首选 | 免费、支持 CORS，含 ASN/运营商 |
| ipapi.co | 页面直连备选 | 免费额度按 IP 限流 |
| ipinfo.io | 页面直连兜底 | 无 token 时字段较少 |
| DSH 宿主 | 同源兜底/对比 | `/dsh-vpn-exit/status` 服务端探测并缓存 30s |

## 卸载

```sh
node tools/uninstall.mjs
```

或手工移除 profile `package.json` 里的依赖与 bundles 条目、删掉 `node_modules/dsh-vpn-exit`，重启 DSH。

## 开发

```sh
node --check lib/index.js assets/widget.js   # 语法检查
node test/host-stub.mjs                      # 宿主半区冒烟（会真的请求一次上游）
```

## License

MIT