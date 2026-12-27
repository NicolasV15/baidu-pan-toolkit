<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-zh-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/hero-zh-light.svg">
  <img alt="百度网盘工具箱 Baidu Pan Toolkit v3.0.2：全盘 CLI、28 工具增强型 MCP 网关（26 业务 + 2 授权）、4 模式 OAuth 与五步整理流水线" src="docs/assets/hero-zh-light.svg" width="1200" height="400">
</picture>

<br/>

<h1>百度网盘工具箱 · Baidu Pan Toolkit</h1>

<p>
  <strong>一个大一统 Skill · 零依赖全盘 CLI · 28 工具增强型 MCP 网关（26 业务 + 2 授权） · 五步可控大盘整理流水线</strong><br/>
  突破官方 <code>/apps/bdpan/</code> 沙箱直管全盘根目录 <code>/</code>，全平台零 npm 依赖原生运行。
</p>

<p>
  <a href="https://github.com/NicolasV15/baidu-pan-toolkit/releases"><img alt="Version v3.0.2" src="https://img.shields.io/badge/version-v3.0.2-2563EB?style=flat-square"></a>
  <img alt="Node 18+" src="https://img.shields.io/badge/Node-%E2%89%A518-059669?style=flat-square&logo=node.js&logoColor=white">
  <img alt="Zero dependencies" src="https://img.shields.io/badge/dependencies-0-4F46E5?style=flat-square">
  <img alt="Enhanced MCP 28 tools" src="https://img.shields.io/badge/MCP_Gateway-28_tools-0284C7?style=flat-square">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-10B981?style=flat-square"></a>
</p>

<p>
  <strong>中文</strong> · <a href="README.en.md">English</a>
  &nbsp;|&nbsp;
  <a href="#快速开始">快速开始</a> ·
  <a href="#ai-客户端接入">客户端接入</a> ·
  <a href="#日常全盘-cli">全盘 CLI</a> ·
  <a href="#增强型-mcp-网关架构">MCP 架构</a> ·
  <a href="#大盘深度治理五步可控流水线">五步治理</a> ·
  <a href="#安全与边界">安全边界</a>
</p>

</div>

---

## 为什么选择 `baidu-pan-toolkit`

百度网盘官方能力分散在闭源沙箱 CLI（仅限 `/apps/bdpan/`、缺 Windows 原生支持）与远程 SSE MCP（不支持 stdio、移除了移动/复制/重命名，且上传/下载退化为诱导装 CLI 的提示词壳子）之间。`baidu-pan-toolkit v3.0.2` 用一套零依赖 Node.js 内核将全部能力合而为一，单 Token 直管全盘根目录 `/`。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/comparison-zh-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/comparison-zh-light.svg">
  <img alt="官方双套割裂方案（bdpan 沙箱与远程 SSE MCP 壳子）与 baidu-pan-toolkit v3.0.2 全盘大一统能力对比" src="docs/assets/comparison-zh-light.svg" width="1200" height="500">
</picture>

<details>
<summary><strong>展开逐项能力对比表（无障碍纯文本版）</strong></summary>

| 维度 | 官方 `bdpan` CLI / 远程 MCP | `baidu-pan-toolkit` v3.0.2 |
|---|---|---|
| **操作范围** | 仅 `/apps/bdpan/` 沙箱 | **全盘根目录 `/`**（存量目录与日常文件统一直管） |
| **本地传输与分享直下** | 闭源 Go 二进制，无 Windows 原生；MCP 仅提示词壳子 | **零依赖 Node 原生实现**：≤4MB 单步 / >4MB 4MB 切片 + 秒传、`.part` 原子写 + `Range` 断点续传、支持目录与全盘分享直下 |
| **检索与文档正文阅读** | CLI 受限沙箱；无纯文本同步直读 | **全盘 `/`** 关键词 / 语义 / **文档正文** / **图片 OCR** / 卡证音视频搜；PDF/Office 异步解析（`--wait` 自动拉取长文链）+ **TXT/MD/代码同步直读** |
| **移动 / 复制 / 重命名** | 官方远程 MCP 已移除 | **全盘 `xpan/filemanager`** 同步执行（`async=0`、`ondup=fail`、硬保护 `/` 与 `/apps`），同时注入 MCP 与 CLI |
| **AI 客户端接入（MCP）** | 仅远端 SSE，缺本地全盘工具 | **增强型 stdio MCP 网关（28 工具：26 业务 + 2 授权）**：19 官方云端 + 7 本地文件 + 2 零配置热重载授权工具，零删除接口；支持 `--passthrough` 纯净模式 |
| **Agent 记忆备份恢复** | 仅 4 款 Claw 且限 `/apps/bdpan/` | `pan memory` 兼容 Claw 且**支持任意本地工作区目录**与任意云端路径，恢复前自动本地快照防丢 |
| **大盘深度治理（独有）** | 无 | **五步可控流水线**（断点续扫 → `fs_id` 去重 → 网盘地图 → 人工审方案 → 同步留痕搬家 → `fs_id` 权威核对）+ **独立安全回收站 `trash.mjs`** |

</details>

---

## 快速开始

仅需 **Node.js >= 18**，零外部依赖，无需 `npm install`：

```bash
git clone https://github.com/NicolasV15/baidu-pan-toolkit.git
cd baidu-pan-toolkit
node --version
```

### 1. 一键 OAuth 授权

个人用户零门槛推荐直接运行交互登录：自动从官方拉取最新体验 `client_id` 并打开浏览器，点击「授权」后复制地址栏链接（macOS `⌘L` → `⌘C`，Windows `Ctrl+L` → `Ctrl+C`），终端会自动从剪贴板捕获、验真并写入 `0600` 权限的 `baidu-pan-mcp.env`：

```bash
node src/pan.mjs auth login    # 推荐：动态官方 client_id + 剪贴板自动捕获
node src/pan.mjs auth status   # 一键体检：账号 / VIP / 容量 / Token 有效期
```

<details>
<summary><strong>查看其余 3 种 OAuth 授权模式（直接填 Token / 本地回调 / 企业扫码自动续期）</strong></summary>

```bash
# 方式 B：已有 access_token 或完整回调 URL 直接验真落盘
node src/pan.mjs auth set-token "<access_token或完整回调URL>"

# 方式 C：自建应用本地 127.0.0.1 回调服务器（零复制，有/无 client_secret 均可）
# 需先在百度开放平台应用回调地址中登记 http://127.0.0.1:18923/callback（端口可用 --port 自定义）
node src/pan.mjs auth login --mode callback --client-id <AppKey> [--client-secret <SecretKey>]

# 方式 D：企业应用 Device Code 扫码自动轮询 + refresh_token 自动续期
node src/pan.mjs auth login --mode device --client-id <AppKey> --client-secret <SecretKey>
```

</details>

> [!TIP]
> 若你在 macOS 上开启了 Surge / Charles 等 HTTPS MITM 代理导致 Node 报 `SELF_SIGNED_CERT_IN_CHAIN`，可在命令前加 `NODE_OPTIONS=--use-system-ca`（Node 22+），或将 `*.baidu.com` 排除 MITM。

### 2. AI 客户端接入（一库通吃，支持一键装配）

<a id="ai-客户端接入"></a>

**方式一：跨客户端一键自动装配（推荐，默认干跑预览）**

```bash
node src/setup.mjs                                    # 检测本机已安装的 AI 工具并预览装配计划
node src/setup.mjs --go                               # 一键装配（含全局命令 baidu-pan + 跨端 Skill + MCP）
node src/setup.mjs --target codex,skills,bin --go     # 或仅装配指定工具（支持 --uninstall 卸载）
```

**方式二：按客户端原生接入**

| 客户端 | 接入方式 |
|---|---|
| **Antigravity** | 仓库根目录执行 `agy plugin install .`（**零配置安装即启用，无需在插件页手填 Token**；启用后直接在对话里让 AI 调 `auth_login` 或终端执行 `baidu-pan auth login` 即热生效） |
| **OpenAI Codex CLI** | `codex mcp add baidu-pan -- node /ABS/PATH/src/bridge.mjs`（或参考 [`configs/codex.config.toml`](configs/codex.config.toml)），并将 Skill 软链至 `~/.agents/skills/baidu-pan-organizer` |
| **Claude Code** | 原生插件市场：`/plugin marketplace add https://github.com/NicolasV15/baidu-pan-toolkit` → `claude plugin install baidu-pan@baidu-pan-toolkit`；或 `claude mcp add -s user baidu-pan -- node /ABS/PATH/src/bridge.mjs` |
| **Gemini CLI** | 原生扩展一键装完 MCP + Skill：`gemini extensions install https://github.com/NicolasV15/baidu-pan-toolkit` |
| **Cursor / Claude Desktop** | 合并 [`configs/mcp.example.json`](configs/mcp.example.json) 至 `~/.cursor/mcp.json` / `claude_desktop_config.json`，并将 Skill 放入 `~/.agents/skills/` |
| **其他（DSH 等）** | 展开下方折叠区查看配置路径 |

> [!NOTE]
> **零配置 + 全客户端共享凭据**：[`mcp_config.json`](mcp_config.json)、[`.mcp.json`](.mcp.json)、[`gemini-extension.json`](gemini-extension.json) 与 Codex 模板均无需手动配置 Token 环境变量。凭据默认落盘于 `~/.config/baidu-pan-toolkit/baidu-pan-mcp.env`（`0600` 权限，同时向后兼容本地 `baidu-pan-mcp.env`）——**任意客户端登录一次，全部 AI 工具与终端 `baidu-pan` 自动共享并热生效**，完整支持企业应用 `refresh_token` 自动续期。

<details>
<summary><strong>DSH / DeepSeek Harness 接入配置</strong></summary>

将 [`configs/dsh.cordis.patch.yml`](configs/dsh.cordis.patch.yml) 合并至 `cordis.patch.yml`，并将 [`SKILL.md`](SKILL.md) 放入 `$DSH_HOME/skills/`。

</details>

### 3. 自检增强型 MCP 网关

```bash
node src/bridge.mjs --selftest                # 增强全盘模式：19 官方云端 + 7 本地文件 + 2 授权工具 = 28 工具
node src/bridge.mjs --selftest --passthrough  # 透传官方原始 22 工具（仍保留 make_dir 路径编码防错修正）
```

---

## 日常全盘 CLI

`src/pan.mjs` 完整覆盖并超越官方 `bdpan` CLI，除 `trash`（透传至 `src/trash.mjs`）外其余命令均支持 `--json` 机器输出。以下为最高频日常操作：

```bash
node src/pan.mjs ls /                                                         # 浏览根目录（附网盘直达链接）
node src/pan.mjs search "合同"                                                 # 全盘关键词搜（另支持 --semantic / --ocr）
node src/pan.mjs search-content "碳达峰" --dir /                               # 全盘文档正文与向量检索
node src/pan.mjs read-text /笔记/README.md                                     # TXT / MD / 代码同步直读
node src/pan.mjs get-content /资料/报告.pdf --page-start 1 --page-end 3 --wait  # PDF / Office 一步解析拿正文
node src/pan.mjs upload ./report.pdf /工作文档/report.pdf                       # 原生切片上传（支持目录与秒传）
node src/pan.mjs download /工作文档/report.pdf ~/Downloads/report.pdf           # 原生断点续传下载（亦支持分享链接直下）
node src/pan.mjs mv /旧目录/a.pdf /1-工作项目/2026/Q4                           # 同步移动（async=0 + ondup=fail）
```

<details>
<summary><strong>展开完整全盘 CLI 速查表（账户 / 检索 / 传输 / 分享 / 文件管理 / Agent 记忆备份）</strong></summary>

```bash
# 账户、容量与会员
node src/pan.mjs whoami
node src/pan.mjs quota --check-file ./large.zip     # 对比本地文件大小与剩余空间
node src/pan.mjs vip                                # 获取官方移动端与电脑端会员收银台链接

# 浏览与全能搜索（全盘 /）
node src/pan.mjs ls / --order time --desc
node src/pan.mjs meta /工作文档/report.pdf
node src/pan.mjs search "去年海边日落照片" --semantic
node src/pan.mjs search "发票" --ocr                 # 支持 --ocr / --card / --video / --audio
node src/pan.mjs search-content "碳达峰" --dir /

# 传输与分享直下（分享直下会先经远端 SSE 转存至 -t 目录，云端会保留转存副本，再本地下载）
node src/pan.mjs upload ./project-dir /备份/project-dir
node src/pan.mjs download "https://pan.baidu.com/s/1xxxx?pwd=abcd" ~/Downloads/share-out -t /分享转存/资料

# 分享、浏览分享目录与全盘转存
node src/pan.mjs share /工作文档/report.pdf --period 7 --pwd 8888
node src/pan.mjs share-ls "https://pan.baidu.com/s/1xxxx" -p abcd
node src/pan.mjs transfer "https://pan.baidu.com/s/1xxxx" /资料归档/新收 -p abcd --wait

# 全盘文件管理与独立回收站
node src/pan.mjs mkdir /1-工作项目/2026/Q4
node src/pan.mjs cp /模板/合同.docx /1-工作项目/2026/Q4 --newname 新合同.docx
node src/pan.mjs rename /1-工作项目/2026/Q4/a.pdf 终稿.pdf
node src/pan.mjs trash --path /临时目录/废稿          # 默认干跑预览；确认后加 --go 移入可恢复回收站

# Agent 记忆 / 任意工作区云端备份与防丢恢复
node src/pan.mjs memory backup --dir ~/.openclaw/workspace
node src/pan.mjs memory list   --dir ~/.openclaw/workspace
node src/pan.mjs memory restore 2026-12-26 --dir ~/.openclaw/workspace --go
```

</details>

---

## 增强型 MCP 网关架构

`src/bridge.mjs` 与 `src/pan.mjs` 共用同一套零依赖内核（`src/lib/*`）：一方面以 stdio ⇄ SSE 透明代理全部 19 个真实可用的官方云端工具，另一方面本地原生接管官方 3 个提示词壳子、补齐 4 个全盘文件工具（其中 `file_sharelink_download` 为例外：先经远端 SSE 转存至云端并保留副本，再走本地直下），并内置 2 个零配置授权工具（`auth_status`、`auth_login`），共对外提供 **28 个真可用工具（26 业务 + 2 授权）**。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-zh-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/architecture-zh-light.svg">
  <img alt="增强型 MCP 网关与全盘双通道架构图：AI 客户端经 stdio 与终端 CLI 共用本地零依赖内核，路由 19 个官方远端 SSE 工具与 9 个本地原生工具（7 全盘文件 + 2 授权）" src="docs/assets/architecture-zh-light.svg" width="1200" height="540">
</picture>

> [!IMPORTANT]
> **安全铁律**：MCP 网关绝不暴露任何删除接口（并在列表与调用双层拦截上游删除类工具）；回收站清理仅能通过物理隔离的独立脚本 `src/trash.mjs` 执行（默认干跑、人工确认 `--go`、硬拦截 `/` 与 `/apps`）。

<details>
<summary><strong>展开 28 个增强型 MCP 工具完整清单（26 业务 + 2 授权）</strong></summary>

| 分类 | 工具名 | 路由通道 |
|---|---|---|
| **零配置授权（2）** | **`auth_status`**、**`auth_login`**（推荐本机 `baidu-pan auth login` 后调用 `auth_status` 热加载；无终端时可兜底传参） | **本地常驻原生** |
| **目录与检索（7）** | `file_list`、`file_doc_list`、`file_image_list`、`file_video_list`、`file_meta`、`file_keyword_search`、`file_semantics_search`（含正文/OCR/卡证/音视频向量） | 官方远端 SSE 透传 |
| **文档正文读写（3）** | `file_content_create`、`file_content_get`（PDF/Office 异步解析）+ **`file_read_text`**（TXT/MD/代码同步直读） | 远端透传 + **本地原生补齐** |
| **全盘传输（5）** | **`file_upload`**、**`file_download`**、**`file_sharelink_download`**（先经远端 SSE 转存至云端留副本，再本地直下）+ `file_upload_by_content`、`file_upload_by_url` | **本地原生接管（分享直下为 SSE+本地双通道）** + 远端透传 |
| **文件管理（4）** | `make_dir` + **`file_move`**、**`file_copy`**、**`file_rename`** | 远端透传 + **本地原生补齐**（同步 / `ondup=fail`） |
| **分享与转存（5）** | `file_sharelink_set`、`file_sharelink_list`、`file_sharelink_verify`、`file_sharelink_transfer`、`file_sharelink_taskquery` | 官方远端 SSE 透传 |
| **账户与配额（2）** | `get_quota`、`user_info` | 官方远端 SSE 透传 |

</details>

---

## 大盘深度治理：五步可控流水线

面向十万级文件、TB 级存量网盘的深度整理：每一步均为独立可断点重跑脚本，先出图、再人工审方案、再干跑与同步搬家，最后按 `fs_id` 反查云端真实路径核对。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pipeline-zh-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/pipeline-zh-light.svg">
  <img alt="大盘深度治理五步可控流水线：扫描去重、网盘地图、人工审阅方案、同步留痕搬家、fs_id 权威核对，以及独立隔离的可恢复回收站 trash.mjs" src="docs/assets/pipeline-zh-light.svg" width="1200" height="470">
</picture>

```bash
# 1. 全盘断点续扫 + 按 fs_id 去重与一致性自检
node src/scan.mjs && node src/dedup.mjs && node src/check-fsid.mjs

# 2. 生成目录树与网盘地图（显式读取去重清单，产出 scan-out/网盘地图.md）
node src/structure.mjs && node src/analyze.mjs --in scan-out/文件清单.去重.jsonl

# 3. 首次初始化分类规则（已有配置时不覆盖）并生成方案
[ -f classify.config.json ] || cp configs/classify.config.example.json classify.config.json
node src/plan.mjs

# 4a. 先干跑预览，并人工完整审核 scan-out/归类方案.md 与 scan-out/迁移清单.csv
# 说明：apply.mjs / verify.mjs 严格只消费 plan.moves，配置中标 `?` 的待确认项不会被移动
node src/apply.mjs
```

确认方案与完整迁移清单无误后，再单独执行实搬与权威核对：

```bash
# 4b. 同步批量移动（全程写入 apply-log.jsonl）
node src/apply.mjs --go --sync --batch 3 --gap 4000

# 5. 按 fs_id 权威核对云端真实位置：到位 / 没动 / 落别处
node src/verify.mjs
```

> [!WARNING]
> **可选步骤 06（独立安全回收站）**：仅用于清理你人工确认无误的空目录或重复副本。默认干跑，确认后加 `--go` 移入百度网盘可恢复回收站：
> ```bash
> node src/trash.mjs --list scan-out/待删清单.txt       # 干跑预览
> node src/trash.mjs --list scan-out/待删清单.txt --go  # 移入回收站（可恢复）
> ```

---

## 安全与边界

| 保护维度 | 实现机制 |
|---|---|
| **主流程绝不删除** | `apply.mjs` 与 MCP 网关完全不包含删除接口，整理过程只修改路径、不动文件内容 |
| **隔离可恢复回收站** | `trash.mjs` 独立于主流程、默认干跑、必须 `--go` 确认，仅移入可恢复回收站并硬拦截 `/` 与 `/apps` |
| **防覆盖与可回滚** | 移动/复制/重命名/上传默认 `ondup=fail`；下载默认拒覆本地同名文件（显式 `--overwrite` 才覆盖）；`apply.mjs` 批量迁移全程记录 `apply-log.jsonl`（日常 `pan mv` 不写迁移日志） |
| **凭据与隐私闸门** | `baidu-pan-mcp.env` 自动设为 `0600` 并加入 `.gitignore`；首次克隆执行 `git config core.hooksPath .githooks` 启用 [`.githooks/pre-commit`](.githooks/pre-commit) 拦截凭据与运行产物 |
| **41.3 万条目实战踩坑** | 41.3 万条目 / 9.7 TB 实测避坑、OAuth 与 MCP 协议边界详见 [`docs/pitfalls.md`](docs/pitfalls.md) |

<details>
<summary><strong>展开仓库目录结构</strong></summary>

```text
baidu-pan-toolkit/
├── src/
│   ├── pan.mjs            # 大一统全盘 CLI（完整覆盖并超越 bdpan）
│   ├── auth.mjs           # 4 模式合一 OAuth 授权与体检 CLI
│   ├── bridge.mjs         # 增强型 MCP 网关（19 官方云端 + 7 本地原生全盘工具）
│   ├── lib/
│   │   ├── auth-store.mjs # 统一 .env 读写(0600) / OAuth 自动续期 / 直达链接生成
│   │   ├── format.mjs     # 共享版本号、VIP/容量/时间格式化与严格布尔参数解析
│   │   ├── openapi.mjs    # 开放平台 REST 全家桶、共享移动/复制/重命名与路径保护
│   │   ├── mcp-client.mjs # 共享 SSE 分帧解析器、工具错误校验与远端客户端
│   │   ├── transfer.mjs   # 原生切片秒传、来源绑定断点续传下载与纯文本直读
│   │   └── memory.mjs     # 通用 Agent 记忆/工作区云端备份与防丢恢复引擎
│   ├── scan.mjs           # 全盘扫描（断点续扫 + 限流退避）
│   ├── dedup.mjs          # 按 fs_id 去重
│   ├── check-fsid.mjs     # 一致性自检（同 ID 多路径检测）
│   ├── structure.mjs      # 一二级目录结构透视
│   ├── analyze.mjs        # 网盘地图（类型 / 大文件 / MD5 重复）
│   ├── plan.mjs           # 配置驱动归类方案生成
│   ├── apply.mjs          # 迁移执行器（干跑 / 同步批量 / 留痕）
│   ├── verify.mjs         # 按 fs_id 权威核对
│   └── trash.mjs          # 独立安全回收站执行器（干跑 / 保护 /apps / 可恢复）
├── configs/               # 统一 MCP 配置模板 (mcp.example.json) / DSH 补丁 / 分类规则示例
├── docs/
│   ├── assets/            # 16 张中英双语 × 深浅自适应原生矢量 SVG
│   └── pitfalls.md        # 41.3 万条目 / 9.7 TB 实战避坑指南
├── plugin.json            # Antigravity 插件清单（MCP + Skill 一体化）
├── mcp_config.json        # Antigravity 插件内置 MCP 配置
├── skills/                # Antigravity 插件内置 Skill
└── SKILL.md               # 大一统 Agent 操作手册
```

</details>

---

## 致谢与许可

- **项目渊源**：本项目基于 [@kakayanjiahua-star](https://github.com/kakayanjiahua-star) 开源的 [baidu-pan-organizer](https://github.com/kakayanjiahua-star/baidu-pan-organizer)（MIT License）演进发展而来，衷心感谢原作者奠定的流水线思想、转接桥原型与实测经验总结。现以 `baidu-pan-toolkit` 独立持续维护，完整发布记录见 [GitHub Releases](https://github.com/NicolasV15/baidu-pan-toolkit/releases)。
- **开源协议**：[MIT License](LICENSE) · 本项目与百度官方无隶属关系，使用百度网盘开放平台接口请遵守其服务条款。
