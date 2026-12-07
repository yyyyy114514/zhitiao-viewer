<div align="center">

<br />

<h1>纸条阅览器 · zhitiao-viewer</h1>

<p>
  <strong>登录自有「作文纸条」付费会员账号，提供多端沉浸阅览、客户端长图生成与全格式下载导出服务</strong>
</p>

<p>
  <img src="https://img.shields.io/badge/Version-1.0.2-C3241E?style=flat-square" alt="Version 1.0.2" />
  <img src="https://img.shields.io/badge/Node.js-%E2%89%A522.5%20(%E9%9B%B6%E5%A4%96%E9%83%A8%E4%BE%9D%E8%B5%96)-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 22.5 Zero-Dep" />
  <img src="https://img.shields.io/badge/React-19%20%2B%20Tailwind%20v4-1D7FA8?style=flat-square&logo=react&logoColor=white" alt="React 19" />
  <img src="https://img.shields.io/badge/Archive-SQLite%20FTS5-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite FTS5" />
  <img src="https://img.shields.io/badge/Cloudflare%20Tunnel-Ready-F38020?style=flat-square&logo=cloudflare&logoColor=white" alt="Cloudflare Tunnel Ready" />
  <img src="https://img.shields.io/badge/License-MIT-8A6118?style=flat-square" alt="MIT License" />
</p>

<p>
  <a href="#界面预览">界面预览</a> •
  <a href="#核心特性">核心特性</a> •
  <a href="#系统架构">系统架构</a> •
  <a href="#快速开始">快速开始</a> •
  <a href="#后台管理与安全隔离">后台与安全</a> •
  <a href="#cloudflare-tunnel-公网部署优化">公网加速</a> •
  <a href="#免责声明">免责声明</a>
</p>

</div>

---

> [!IMPORTANT]
> **必须使用已开通「作文纸条 VIP 付费会员」的自有账号登录！**
>
> 本项目仅作为你个人自有账号的 Web 阅览与本地归档客户端，**不提供任何破解、绕过付费或免费解锁会员内容的功能**。作文纸条的绝大部分高分范文、名师「注」旁批解析、范文月刊、精选合集与真题深度解析均属于付费会员专享内容——未开通 VIP 付费会员的账号无法拉取完整付费正文与解析。

---

## 界面预览

### 桌面端双栏工作台与大屏讲义生成（PC）

<table>
  <tr>
    <td width="50%" align="center">
      <a href="./docs/screenshots/pc-home-notes.png"><img src="./docs/screenshots/pc-home-notes.png" alt="桌面端首页日新与范文名师旁批双栏对照" width="100%" /></a>
      <br /><sub><b>首页「日新」+ 范文「注」名师旁批双栏阅读</b></sub>
    </td>
    <td width="50%" align="center">
      <a href="./docs/screenshots/pc-discover-theme.png"><img src="./docs/screenshots/pc-discover-theme.png" alt="桌面端发现频道瀑布流与羊皮纸护眼主题" width="100%" /></a>
      <br /><sub><b>发现 8 大频道瀑布流 + 温润羊皮纸阅读主题</b></sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <a href="./docs/screenshots/pc-library-monthly.png"><img src="./docs/screenshots/pc-library-monthly.png" alt="桌面端文库范文月刊书架与全学段筛选" width="100%" /></a>
      <br /><sub><b>文库「范文月刊」全学段拟物书架 + 双栏精读</b></sub>
    </td>
    <td width="50%" align="center">
      <a href="./docs/screenshots/pc-image-export.png"><img src="./docs/screenshots/pc-image-export.png" alt="纯客户端教室大屏 1080P 三栏讲义长图生成器" width="100%" /></a>
      <br /><sub><b>纯客户端「教室大屏 1080P」三栏讲义长图生成器</b></sub>
    </td>
  </tr>
</table>

### 手机端竖屏阅读与掌上导出（Mobile）

<table>
  <tr>
    <td width="25%" align="center">
      <a href="./docs/screenshots/mobile-home.png"><img src="./docs/screenshots/mobile-home.png" alt="手机端首页日新与每日一句" width="100%" /></a>
      <br /><sub><b>首页「日新」与金句卡</b></sub>
    </td>
    <td width="25%" align="center">
      <a href="./docs/screenshots/mobile-reader-notes.png"><img src="./docs/screenshots/mobile-reader-notes.png" alt="手机端范文名师旁批弹窗" width="100%" /></a>
      <br /><sub><b>范文「注」名师旁批弹窗</b></sub>
    </td>
    <td width="25%" align="center">
      <a href="./docs/screenshots/mobile-reader-toc.png"><img src="./docs/screenshots/mobile-reader-toc.png" alt="手机端底部文章章节大纲抽屉" width="100%" /></a>
      <br /><sub><b>移动端文章章节大纲抽屉</b></sub>
    </td>
    <td width="25%" align="center">
      <a href="./docs/screenshots/mobile-basket-drawer.png"><img src="./docs/screenshots/mobile-basket-drawer.png" alt="手机端悬浮下载篮本地极速打包" width="100%" /></a>
      <br /><sub><b>悬浮下载篮本地多格式打包</b></sub>
    </td>
  </tr>
</table>

<details>
<summary>各功能模块交互亮点总览</summary>

| 模块 | 核心交互与展示亮点 |
| --- | --- |
| **首页 · 日新** | 每日主题长文、金句摘抄与历史日历任意日期回溯，支持无封面素材自动生成金句排版卡片 |
| **发现 · 8 大频道** | 精选 / 范文 / 真题 / 技法 / 时评 / 人物 / 金句 / 练笔无限滚动瀑布流，按学段自动加权 |
| **文库 · 合集与月刊** | 精选合集书架、小学/初中/高中/全学段范文月刊、阶段学习计划与速记闪卡，支持整本客户端打包 |
| **沉浸阅读器** | 纸张主题、11 款离线云端字体、范文「注」名师旁批交互、移动端底部大纲抽屉、原声 MP3/TTS 听书 |
| **下载篮与导出** | 可拖拽吸边悬浮球、100% 客户端本地生成多格式（PDF / MD / HTML / TXT / MP3 / 教室大屏长图） |
| **隐蔽管理控制台** | 一次性启动票据免密接入、AES-256-GCM 账号库、暴露面预设、访客口令/邀请码门禁、全库归档备份 |

</details>

---

## 核心特性

### 1. 精致多端阅读体验
- **自适应双端布局**：手机竖屏阅读与桌面/平板横屏双栏工作台，支持拖动分隔条调节分栏宽度、收起右侧分栏进入单栏宽屏，以及平滑的边栏滑入/滑出动画。
- **无限滚动信息流**：首页「日新」支持历史日历回溯任意日期并衔接往期日新流；发现页覆盖 8 大频道无限滚动，无封面素材自动生成金句卡片与期刊封面。
- **多学段联动**：在「设置」中随时切换小学、初中、高中或全学段，联动范文题库、精选合集、范文月刊与学习计划。
- **文内引用链接原生跳转**：支持文章内关联引文卡片、真题按钮、专题/月刊与正文内链直接在本站打开，并提供 `← 返回上篇` 阅读返回栈。
- **范文「注」名师旁批交互**：网页端还原范文「注」高亮与点评弹窗，支持显示/隐藏开关、上一处/下一处定位跳转与全文旁批对照；下载导出与打印时自动过滤批注标记。
- **11 款免版权云端中文字体**：内置系统默认、霞鹜文楷、思源宋体、思源黑体、得意黑、站酷小薇体、马善政楷书、龙藏体、钟齐志莽行书、站酷快乐体、站酷庆科黄油体，全部字库分片完整下载缓存至浏览器 `CacheStorage` 后再启用。

### 2. 全格式客户端离线导出与图片生成
- **纯客户端长图与大屏讲义生成器**：完全在浏览器 Canvas 本地排版渲染，默认「教室大屏 1080P」三栏定高分屏模式，内置 **教室大屏 1080P / 大屏翻页课件 / 4K 超清大屏 / 定高横卷长屏 / PC 宽屏双栏 / 手机竖屏长图** 6 档预设；支持 **480–3840 px 自由宽度、1–4 栏、分栏折行限高、多屏独立卡片分割、4 款纸张主题、11 款字体、JPG / PNG 格式** 实时预览与输出，手机端支持长按保存与系统分享存入相册。
- **多格式单篇导出**：支持 Markdown、纯文本、1:1 原排版离线 HTML、离线内嵌配图 HTML、打印 / 另存 PDF 及金句海报生成。
- **批量打包 ZIP**：支持将任意文章加入悬浮「下载篮」，或对整本合集、整期月刊、本地归档库一键异步打包下载 ZIP。

### 3. 零依赖网关、隐私保护与公网加速
- **单端口零依赖后端**：服务端纯 Node.js 原生模块实现，内置 SQLite 归档全文检索、纯 JS 无依赖 ZIP 打包与 AES-256-GCM 凭证加密存储，无需安装第三方后端依赖。
- **安全与访问控制**：
  - 动态管理后台路径与响应敏感字段清洗。
  - 支持 `self_full`、`shared_readonly`、`offline_vault` 三档功能开放预设，以及口令码与邀请码访客门禁。
  - 内置全局自适应串行节流与熔断保护。
- **Cloudflare Tunnel 专项加速**：Zero-RTT 首屏数据内联水合、SWR 毫秒级缓存、WebP 缩略图压缩、图片媒体代理热 LRU 与 `ETag/304` 协商缓存，以及管理后台、海报与图片导出按需懒加载分包。

---

## 系统架构

```mermaid
flowchart LR
    U["访客浏览器 / 手机端"] -->|"HTTPS / CF Tunnel"| GW["Node.js 零依赖网关 (api/server.js :8787)"]
    U -.->|"纯客户端 Canvas 排版<br/>CacheStorage 云端字体"| U
    GW -->|"Zero-RTT 内联水合 + 静态资源"| SPA["React 19 + Tailwind v4 SPA"]
    GW -->|"SWR 缓存 / FTS5 离线库"| DB[("SQLite 归档库<br/>archive.sqlite")]
    GW -->|"AES-256-GCM 解密"| VAULT[("加密凭证库<br/>secrets.enc.json")]
    GW -->|"串行节流 + 深度脱敏清洗"| ZT["作文纸条上游服务 (自有付费账号)"]
```

---

## 快速开始

### 方式一：免安装独立运行版（推荐，直接打开即用）

前往本仓库的 **[GitHub Releases](https://github.com/yyyyy114514/zhitiao-viewer/releases/latest)** 下载对应版本：
- **Windows 单文件独立版（`zhitiao-viewer-v1.0.2-win-x64.exe`）**：基于 Node.js 原生单文件可执行封装 + Windows 原生 LZMS 压缩（~25.5 MB），内置服务端与已编译前端，**无需安装 Node.js / npm，也无需解压**。放到任意文件夹后直接双击运行，即自动启动本地服务、打开浏览器并在同目录生成 `data/` 数据目录（首次启动通过本机一次性引导票据自动进入管理后台并在窗口与 `data/ADMIN_BOOTSTRAP.txt` 输出初始凭据，修改密码后自动删除引导文件；无界面/自托管部署可加 `--no-open` 参数）。
- **全平台免编译轻量包（`zhitiao-viewer-v1.0.2-prebuilt.zip`）**：适合已安装 Node.js `>= 22.5` 的 Windows / macOS / Linux 用户，解压即运行 `node api/server.js --open`（或执行 `./start.sh`），无需编译前端。

### 方式二：从源码自行构建

#### 环境要求
- **Node.js `>= 22.5`**（强制依赖 Node 内置 `node:sqlite`，推荐使用 Node 22.5+ / 24+）
- **一个已开通「作文纸条 VIP 付费会员」的自有账号**

### 1. 克隆仓库并构建前端

```bash
git clone https://github.com/yyyyy114514/zhitiao-viewer.git
cd zhitiao-viewer

# 安装前端依赖并打包静态资源到 api/public/
npm --prefix web install
npm --prefix web run build
```

### 2. 启动网关服务

```bash
cd api
node server.js
```

首次启动时，服务端会自动初始化本地 SQLite 数据库与加密存储，并在控制台及 `api/data/ADMIN_BOOTSTRAP.txt` 中输出随机管理后台路径与初始管理员密码：

```text
纸条文库网关已启动: http://127.0.0.1:8787
  管理后台入口: http://127.0.0.1:8787/_zt_admin_xxxxxxxx
```

### 3. 登录你的纸条付费账号

1. 打开控制台提示的管理后台地址，使用初始管理员密码登录，登录后可在后台修改管理员密码与后台路径。
2. 进入后台 **「纸条账号管理」**，任选一种方式登录你的**付费会员账号**：
   - **手机号 + 密码登录**
   - **手机号 + 短信验证码登录**
   - **手动填入 Token 与 UID**
3. 验证账号状态为 VIP 有效后，访问 `http://127.0.0.1:8787/` 即可开始阅览与导出。

---

## 后台管理与安全隔离

| 配置项 | 说明 |
| --- | --- |
| **功能开放预设** | `self_full` 自用全开 / `shared_readonly` 对外只读 / `offline_vault` 纯离线本地归档 |
| **访客门禁** | 支持 `open` 公开、`passcode` 统一口令、`invite` 多邀请码门禁（单码独立浏览计费开关与可购帖数上限、短金句免费、有效时长支持「激活模式」首次进站开始计时、多邀请码合并临期优先分配、书房「我购买的」及剩余天数自查） |
| **本机邀请码 API** | 仅限 `127.0.0.1` 直连免鉴权调用 `GET/POST/PUT/PATCH/DELETE http://127.0.0.1:8787/api/local/invites[/:code]`（JSON Body 或 Query 均支持 `hours`/`days`/`activateOnFirstUse`/`metered`/`postQuota`/`addQuota`/`enabled`/`note`），经 Tunnel 或公网自动 `403` 拦截 |
| **后台访问策略** | 支持 `localhost_only` 仅本机直连与 `public_stealth` 自定义路径公网访问 |
| **定时清缓存** | 支持配置自动清理周期、缓存保留天数与磁盘占用上限 |
| **全库归档与导出** | 支持导入本地归档、后台预热入库以及全库 ZIP 导出 |

---

## Cloudflare Tunnel 公网部署优化

本项目为单端口 `8787` 设计，直接将 Cloudflare Tunnel 指向 `http://127.0.0.1:8787` 即可使用：

```bash
cloudflared tunnel --url http://127.0.0.1:8787
```

- **图片防裂图**：自动将 `http://` 纸条 CDN 图片升级为 `https://`，并在直连失败时回退至本站 `/api/v1/media-proxy`；如公网环境直连图床较慢，可在前台「设置」中开启全代理模式。
- **首屏提速**：HTML 内联首屏引导数据与日新缓存，管理后台、金句海报与图片导出均采用懒加载独立分包。
- **隐私安全**：公网分享时建议在后台启用 `shared_readonly` 预设与 `passcode` 或 `invite` 门禁，并将后台访问模式设为 `localhost_only`；若通过本机 `cloudflared` 接入并希望按访客真实公网 IP 独立限流/封禁，启动网关时可显式设置环境变量 `ZT_TRUST_CF_HEADERS=1`（默认关闭以防止本机伪造 `CF-Ray`/`CF-Connecting-IP`）。

---

## 目录结构

```text
zhitiao-viewer/
├── api/                     # 零依赖 Node.js 网关与 SQLite 归档服务端
│   ├── server.js            # 主服务、SWR 缓存、Zero-RTT 水合、媒体代理、管理后台 API
│   ├── lib/                 # 协议客户端、加密存储、响应清洗、SQLite 存储、纯 JS ZIP
│   ├── config.example.json  # 示例配置模板
│   └── selftest.js          # 自动化接口与安全自测脚本
├── web/                     # React 19 + TypeScript + Tailwind CSS v4 前端源码
│   └── src/
│       ├── pages/           # 首页 / 发现 / 文库 / 搜索 / 书房 / 管理后台
│       ├── components/      # 阅读器、图片导出弹窗、金句海报、设置弹窗、吸边悬浮球
│       └── lib/             # 客户端图片排版引擎、云端字体缓存、无限滚动与多格式导出
├── scripts/                 # 自动化发布与打包脚本（Node SEA + Win32 LZMS 启动器）
│   ├── build-release.js     # 单文件 .exe 与跨平台 --prebuilt-only 打包及防泄露校验
│   ├── win-launcher.c       # Win32 Unicode 原生 LZMS 解压启动器
│   └── lzms-pack.c          # 构建期 Windows Cabinet.dll LZMS 压缩器
├── docs/screenshots/        # README 桌面端（PC）与手机端（Mobile）界面预览图
├── release/                 # 发布产物输出目录（.exe、-prebuilt.zip、SHA256SUMS.txt）
├── README.md
└── LICENSE
```

---

## 自动化自测

服务启动后可运行内置自测脚本验证接口、防脱敏泄露、Zero-RTT 水合与导出功能：

```bash
node api/selftest.js
```

---

## 免责声明

1. **本项目仅供个人学习、研究与使用个人自有「作文纸条」付费会员账号进行跨设备阅览和资料整理，严禁用于任何商业用途、公开二次分发付费内容或大规模恶意爬取。**
2. 本项目与「作文纸条」官方无任何隶属或合作关系，所有文章、范文、解析与图片的知识产权归原作者及原平台所有。
3. 使用本项目产生的一切风险与责任由部署者自行承担；若原平台接口协议调整导致部分功能失效，请以官方 App 为准。

---

## 致谢与社区认可

感谢 **[LINUX DO](https://linux.do)** 开放、纯粹的技术交流氛围与 AI 实践分享：

> **学ai，上L站！-- [linux.do](https://linux.do)**
