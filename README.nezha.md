# 字景 · Glyphscape for Nezha（哪吒探针）

[CF-Server-Monitor 版 glyphscape 主题](https://github.com/Sa3ura/cfsm-theme-glyphscape)移植到 **[哪吒监控 Nezha](https://github.com/nezhahq/nezha)** 的分支。界面与交互保持原样：锦鲤池塘 / 幽灵鬼域双字符场景、点阵地球仪、节点卡片 / 表格双视图、资源实时曲线、双币种成本折算。数据层改为哪吒用户前端的 v1 公开接口（在 Nezha v2.13 实测）。

本仓库的 `nezha` 分支默认就是哪吒构建目标；原 CFSM 主题请使用上游 `main` 分支（或本地 `npm run build:cfsm`，但注意本分支的页面数据层已改为哪吒，CFSM 构建不再可用）。

## 安装

构建产物是 `dist/`（含 `index.html`、`assets/`、`config.js`、`flags/`、`os-icons/`），以及打包好的 `release/nezha/dist.zip`。

### 方式一：动漫后台「前端」一键安装（Nezha v2.13+）

Nezha v2.13 起支持在后台安装 GitHub Release 里的 `dist.zip` 前端模板：

1. 打开后台 **设置 → 前端（Frontends）**，填入仓库地址 `https://github.com/joey-41/cfsm-theme-glyphscape`，选择 tag（如 `nezha-v0.1.0`），点击安装。
2. 在模板列表里把「用户前端（User）」切换为该模板并激活，无需重启。

也可以用 curl 调用后台接口：`POST /api/v1/frontend/install` `{ "repository": "https://github.com/joey-41/cfsm-theme-glyphscape", "tag": "nezha-v0.1.0", "is_admin": false }`，再 `POST /api/v1/frontend/activate` `{ "path": "<返回的 path>", "is_admin": false }`（需要管理员登录态）。

### 方式二：手动挂载到 `user-dist`（与上游 CFSM 主题目录名一致）

Nezha 按 `data/config.yaml` 里的 `user_template` 找用户前端（默认 `user-dist`）；容器工作目录是 `/dashboard`，会优先读本地的 `/dashboard/user-dist`：

```bash
npm ci && npm run build
# 把 dist/ 内容放到宿主机目录，如 ./glyphscape-nezha-dist/
```

```yaml
services:
  nezha-dashboard:
    image: ghcr.io/nezhahq/nezha:v2.13.0
    volumes:
      - ./data:/dashboard/data
      - ./glyphscape-nezha-dist:/dashboard/user-dist:ro   # 目录名与 user_template 一致
```

```bash
docker compose up -d
```

> 升级时**直接覆盖旧文件，但别删上一个版本的 `assets/`**：`index.html` 虽是 `no-store`，浏览器标签页仍可能持有旧 HTML，旧哈希资源一旦缺失会白屏。下次升级再顺手清理过期的旧文件即可。

### 验证

```bash
curl -s https://<你的哪吒域名>/api/v1/setting   # 能看到站点名
# 首页应显示锦鲤场景、节点卡片与实时数据；/server/<id> 可直达节点详情
```

## 数据对接说明

| 页面内容 | 哪吒数据来源 |
| --- | --- |
| 节点列表 / 实时状态 / CPU 内存 硬盘 流量速率 TCP UDP 进程 负载 | WebSocket `/api/v1/ws/server` 全量帧（约 2 秒一帧）；`last_active` 超过 30 秒判离线（与官方前端一致） |
| 节点分组 | `/api/v1/server-group`（一个节点属于多组时取第一个组名） |
| 站点名 / 语言 / TSDB 开关 / 版本 | `/api/v1/setting` |
| 价格 / 计费周期 / 到期日 | 节点**公开备注**里 `billingDataMod` JSON（nezha-dash / Nazhua 约定）：`amount`、`cycle`（月/季/半年/年/两年/三年或 Month…）、`endDate`、`autoRenewal` |
| 详情页「网络延迟」 | 服务监控历史 `/api/v1/server/:id/service?period=1d`（1d/7d/30d；游客仅 1 天）。每个延迟监控对应一条曲线，延迟为 0/缺失视为超时；丢失率按窗口内失败次数占比计算 |
| 详情页「资源」历史曲线 | 哪吒开启 TSDB 时读 `/api/v1/server/:id/metrics`；未开启 TSDB（如 NUC 当前）时由页面打开期间 WebSocket 实时样本累积绘制 |
| 节点国旗 / OS 图标 | 主题自带 `flags/`、`os-icons/`（原 CFSM 静态资源，随构建打包） |

与 CFSM 版的差异（受哪吒公开接口限制）：

- **卡片不显示三网延迟**：哪吒没有内置的三网探针字段；延迟只在详情页按服务监控展示。
- **不显示「本期流量 / 流量配额」进度**：哪吒公开接口没有按计费周期的已用流量（`cycle_transfer_stats` 对应告警规则的周期统计，不是通用账单），因此卡片流量格改为显示「连接 / 进程」，详情页只保留「累计流量」。
- **主题设置没有服务端保存**：哪吒没有主题设置接口，默认值写在 `config.js`；访客自己的偏好（场景、配色、语言、排序、视图等）存在浏览器 `localStorage`，设置面板不显示「保存为全站默认设置」。
- **登录入口**：页头「登录」指向 `/dashboard`。
- 节点分组、路由徽标、流媒体解锁徽标、三网去回程等 CFSM 扩展字段哪吒没有，界面自动隐藏。

## config.js 选项

构建产物根目录的 `config.js` 设置 `window.GlyphscapeConfig`，所有键可选（与配置面板里同名）：

```js
window.GlyphscapeConfig = {
  site_title: "My Lab",      // 覆盖哪吒站点名
  notice: "维护通知…",        // 页头下方公告
  show_summary: true,
  show_globe: true,
  show_groups: true,
  show_toolbar: true,
  show_price: true,
  show_cost: true,
  primary_currency: "CNY",   // "CNY" | "USD"
  live_rates: true,          // 汇率走公开接口，可关
  color_mode: "auto",        // "auto" | "light" | "dark"
  scene: "pond",             // "pond" 锦鲤 | "wraith" 幽灵
  pond: true,                // false 关闭字符场景
  pond_feed: true,
  pond_fish: "auto",         // "auto" | "few" | "many"
  hero_peak: "cpu",          // "cpu" | "mem" | "net"
  footer: "",
}
```

## 本地开发与构建

```bash
npm ci

# 本地调试：把 /api 代理到你的哪吒面板
VITE_DEV_PROXY_TARGET=https://nezha.example.com npm run dev

npm run typecheck
npm test                     # Node 25+ 需加 NODE_OPTIONS=--no-experimental-webstorage
npm run build                # 哪吒目标 → dist/
npm run validate:dist        # 校验 dist/ 结构与接口白名单
npm run package:nezha        # release/nezha/dist.zip（内含 dist/ 前缀，供哪吒前端安装器使用）
```

## 开源与许可

- 上游主题：[Sa3ura/cfsm-theme-glyphscape](https://github.com/Sa3ura/cfsm-theme-glyphscape)（MIT）
- 原设计：[Ethan2258/monitor-theme-Glyphscape](https://github.com/Ethan2258/monitor-theme-Glyphscape)（MIT）
- 锦鲤引擎：[stqfdyr/ascii-pond](https://github.com/stqfdyr/ascii-pond)（MIT）；幽灵引擎：[Ethan2258/ascii-ghost](https://github.com/Ethan2258/ascii-ghost)（MIT）
- 国旗与 OS 图标来自 [huilang-me/CF-Server-Monitor](https://github.com/huilang-me/CF-Server-Monitor) 的 `public/flags`、`public/os-icons`
