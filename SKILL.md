---
name: baidu-pan-organizer
description: 百度网盘全盘大一统技能（v3.0.2，零外部 CLI 依赖，跨客户端通用）—— 适配 Antigravity / OpenAI Codex CLI / Claude Code / Gemini CLI / Cursor / Windsurf。覆盖日常全盘文件读写（上传/下载/分享下载/目录浏览/关键词·语义·正文·OCR 搜索/PDF·Word·PPT·Excel·TXT·MD 正文读取/移动/复制/重命名/建目录/分享与转存/查容量/VIP 入口/Agent 记忆备份恢复）、4 模式一键 OAuth 认证，以及可控五步大盘整理流水线与独立安全回收站。当用户提及「百度网盘 / 网盘 / 云盘 / 上传下载网盘 / 搜网盘文件 / 读网盘文档 / 整理网盘 / 找出重复文件 / 备份恢复记忆 / 网盘登录授权 / 网盘空间」时使用。
---

# 百度网盘大一统工具箱（baidu-pan-toolkit v3.0.2）

**单一入口、全盘 `/` 作用域、零外部 `bdpan` CLI 依赖、原生支持 macOS / Linux / Windows，一处登录全客户端共享凭据。**
内置「增强型 MCP 网关（19 官方云端工具 + 7 本地原生全盘文件工具 + 2 常驻授权工具 `auth_status`/`auth_login`，零配置启用免手填 Token）+ 全局 CLI `baidu-pan` + 可控五步大盘整理流水线 + 独立安全回收站」。

> **跨目录调用原则（适配 Codex / Claude Code / Gemini CLI / Cursor / Antigravity）**：
> 1. **优先调用 MCP 工具**（28 个工具均不依赖当前工作目录 `cwd`，最稳最快）。
> 2. **需要 CLI 或大盘整理流水线时**：优先执行全局命令 `baidu-pan <子命令>`（通过 `node src/setup.mjs --target bin --go` 或 `npm link` 安装）；若 `baidu-pan` 未在 `PATH` 中，回退 `node <TOOLKIT_ROOT>/src/pan.mjs <子命令>`（切勿在无关项目目录硬跑相对路径 `node src/...`）。

---

## 一、铁律（违反即返工）

1. **先方案后动手（大盘整理）**：任何批量移动之前，必须先产出 `归类方案.md`（Markdown 表）给用户看，得到明确同意才能 `--go`。
2. **默认干跑**：`baidu-pan apply`、`baidu-pan trash`、`baidu-pan memory restore`、`baidu-pan setup` 不加 `--go` 只打印计划，永远不要“顺手”加 `--go`。
3. **绝不擅自删除**：MCP 网关与日常整理（`apply`）永不暴露/调用删除接口。如需将用户确认的空目录或重复副本移入百度网盘回收站（可恢复），只能使用独立的 `baidu-pan trash`（即 `src/trash.mjs`），先列出对象并取得用户明确确认后才允许加 `--go`；脚本硬保护 `/` 与 `/apps`。
4. **重名宁可报错**：移动/复制/重命名/上传默认 `ondup=fail`，下载默认不覆盖本机同名文件；**不要**擅自用 `--overwrite` / `newcopy` 掩盖冲突（仅在用户明确确认覆盖目标后才可传 `--overwrite`）。
5. **同步执行 + 权威核对**：批量移动一律 `async=0`，核对以 `baidu-pan verify`（`filemetas` 按 `fs_id` 查真实 `path`）为准；目录列表有缓存，“没报错”不等于成功。
6. **不泄密、不刷内部 ID**：
   - Token / `refresh_token` / `client_secret` 绝不进仓库、绝不在回复中明文回显，只落在本地 `0600` 权限凭据文件（默认 `~/.config/baidu-pan-toolkit/baidu-pan-mcp.env`，向后兼容本地 `baidu-pan-mcp.env`）。
   - 面向用户汇报文件清单时，**默认隐藏原始 `fs_id`**（仅在用户明确索要时提供），优先展示文件名/路径/大小/修改时间，并原样附带 `[点击查看](链接)`（`return_markdown`）。
7. **认证失败即停**：遇到 `token fail / errno -6 / 110 / 111 / 2003 / 401 / 403` 或未登录时，立即停止重试；优先调用 MCP 工具 `auth_login`（不传参获取最新授权链接，拿到用户回调 URL 后再传 `token_or_url` 验真落盘并热连接），或引导用户在终端运行 `baidu-pan auth login`。

---

## 二、能力路由（日常全盘操作 vs 大盘整理流水线）

### 场景 A：日常全盘文件管理、检索、正文阅读、分享与传输
优先使用增强型 MCP 工具，或直接调用全局 CLI `baidu-pan <子命令> --json`：

| 需求 | 增强型 MCP 工具（首选，无 `cwd` 依赖） | 全局 CLI（支持全盘 `/`） |
|---|---|---|
| **登录授权 / 体检** | `auth_status` / `auth_login`（支持对话内点链授权并热连接，免重启） | `baidu-pan auth login\|status\|refresh\|logout` |
| **查看目录 / 分类列表** | `file_list` / `file_doc_list` / `file_image_list` / `file_video_list` / `file_meta` | `baidu-pan ls [目录]`、`meta <路径>` |
| **关键词 / 语义 / OCR / 卡证搜** | `file_keyword_search` / `file_semantics_search` | `baidu-pan search <词> [--semantic] [--ocr] [--card]` |
| **文档正文内容搜索** | `file_semantics_search`（`sources: [11, 7]`） | `baidu-pan search-content <词> [--dir /] [--file-types pdf,docx,...]` |
| **读 TXT / MD / 代码正文** | `file_read_text`（本地原生直读） | `baidu-pan read-text <路径>` 或 `get-content <路径>` |
| **读 PDF / Word / PPT / Excel 正文** | `file_content_create` → `file_content_get` | `baidu-pan get-content <路径...> [--page-start 1 --page-end 3] [--wait]` |
| **上传本地文件/目录** | `file_upload`（≤4MB 单步，>4MB 4MB切片+秒传） | `baidu-pan upload <本地> <网盘路径> [--overwrite]` |
| **下载网盘文件/目录** | `file_download`（`.part` 原子写 + 断点续传） | `baidu-pan download <网盘路径> <本地路径> [--overwrite]` |
| **分享链接转存并下载** | `file_sharelink_download` | `baidu-pan download <分享URL> <本地目录> [-p 提取码] [-t 转存目录]` |
| **建分享 / 浏览分享 / 选转** | `file_sharelink_set` / `verify` / `list` / `transfer` / `taskquery` | `baidu-pan share` / `share-ls` / `transfer` |
| **建目录 / 移动 / 复制 / 重命名** | `make_dir` / `file_move` / `file_copy` / `file_rename` | `baidu-pan mkdir` / `mv` / `cp` / `rename` |
| **查账号 / 查容量 / 会员入口** | `user_info` / `get_quota` | `baidu-pan whoami` / `quota [--check-file <本地>]` / `vip` |
| **Agent 记忆/工作区备份恢复** | — | `baidu-pan memory backup\|list\|restore <ID> [--dir <目录>] [--go]` |
| **跨客户端一键装配** | — | `baidu-pan setup [--target codex,claude-code,cursor,skills,bin] [--go]` |

> **会员入口约束**：用户询问开通/续费会员或空间扩容时，调用 `baidu-pan vip --json`，同时原样给出移动端和电脑端两条官方收银台链接，不得编造价格或权益。

---

### 场景 B：大盘深度整理五步流水线（+ 可选安全回收站）

当用户说「整理网盘 / 网盘太乱 / 扫描全盘 / 找出重复文件 / 网盘快满了」时，走标准五步流水线（所有步骤均可通过 `baidu-pan <子命令>` 或 `node <TOOLKIT_ROOT>/src/<子命令>.mjs` 执行）：

```bash
# 0) 认证与连接体检
baidu-pan auth status
baidu-pan bridge --selftest

# 1) 全盘扫描（可中断，重跑自动续扫）
baidu-pan scan --out-dir scan-out --limit 10000 --delay 45000

# 2) 清洗与地图分析
baidu-pan dedup               # 必须：翻页会重复抓，按 fs_id 去重
baidu-pan check-fsid          # 自检：确认同一 fs_id 不对应多个路径
baidu-pan structure           # 一级 → 二级结构
baidu-pan analyze --in scan-out/文件清单.去重.jsonl  # 网盘地图（类型/大文件/重复/命名问题）

# 3) 配置分类规则（先和用户对一遍！）
baidu-pan plan                # 读 classify.config.json → scan-out/归类方案.md，读给用户审

# 4) 执行（用户明确点头之后）
baidu-pan apply                                      # 干跑
baidu-pan apply --go --sync --batch 3 --gap 4000     # 真执行（同步移动 + 留痕）

# 5) 权威核对
baidu-pan verify              # 按 fs_id 判定：到位 / 还没动 / 落在别处

# 6) 移入回收站（可选，仅在用户逐条确认清单后执行）
baidu-pan trash --list scan-out/待删清单.txt          # 干跑
baidu-pan trash --list scan-out/待删清单.txt --go     # 真执行（移入可恢复回收站）
```

---

## 三、认证与 4 模式一键 OAuth 引导

插件/MCP 安装后**无需手动填写 Token**，网关会在未登录时优雅进入「待授权模式」，且登录一次即写入跨端共享的 `~/.config/baidu-pan-toolkit/baidu-pan-mcp.env`（Antigravity / Codex / Claude Code / Gemini CLI / Cursor 通用）：

- **本机终端授权 + 对话热重载（推荐，令牌不进入聊天记录）**：
  1. 引导用户在本机终端运行 `baidu-pan auth login`（自动剪贴板捕获或企业扫码自动续期，以 `0600` 权限落盘至共享 `.env`）；
  2. 用户完成后回到对话，调用 MCP 工具 `auth_status()` 即可自动热连接远程 SSE 并激活全部 28 个工具（26 业务 + 2 授权），免重启。
- **无终端兜底方案（仅用户无法开终端时可选）**：
  1. 调用 `auth_login()`（不传参）展示官方 OAuth 链接，明确提醒在聊天中粘贴回调 URL 会将令牌留在对话历史；
  2. 仅在用户确认并主动提供回调 URL / Token 时，才调用 `auth_login({ token_or_url: "..." })` 落盘并热生效（**回复中绝不回显明文 Token**）。
- **终端 4 模式授权（支持剪贴板自动捕获、本地回调与企业应用扫码自动续期）**：

```bash
# 方式 1（零门槛默认）：自动拉官方最新体验 client_id → 开浏览器 → 复制地址栏自动从剪贴板捕获验真落盘
baidu-pan auth login

# 方式 2（AI 对话非交互）：只输出最新授权链接给用户点击，用户把回调链接或 Token 给到后写入
baidu-pan auth login --print-url
baidu-pan auth set-token "<用户提供的完整回调URL或access_token>"

# 方式 3（自建/企业应用零复制点链即得）：本地 127.0.0.1 回调服务器（有无 client_secret 均可）
baidu-pan auth login --mode callback --client-id <AppKey> [--client-secret <SecretKey>]

# 方式 4（企业应用扫码零复制 + 永久自动续期）：Device Code 扫码自动轮询 + 保存 refresh_token
baidu-pan auth login --mode device --client-id <AppKey> --client-secret <SecretKey>

# 体检 / 刷新 / 注销
baidu-pan auth status
baidu-pan auth refresh
baidu-pan auth logout
```

---

## 四、向用户汇报的格式

- **第一屏给现状表（大盘整理）**：条目数、总体积、占地最大的目录、最乱的目录、确证重复 vs 疑似重复量。
- **给方案时**：分组表（每组装什么、多少体积）+ 「拿不准清单」+ 需要他拍板的 2–3 件事。
- **执行后**：到位多少 / 没动多少 / 需要人工处理或确认移入回收站的项（空目录、重复副本、平台禁止移动的目录）。
- **日常操作回复**：列出实际落地路径、大小、必要摘要，并附带 `return_markdown`（`[点击查看](链接)`）；不要贴日志、不要贴原始 JSON、默认不打印 `fs_id`。
- **建目录避坑**：调用官方 MCP `make_dir` 时直接传原始 UTF-8 路径，**不要手动 urlencode**（官方 schema 误写“需要 urlencode”，传 `%2F` 会在根目录建出字面量空夹；`bridge.mjs` 也已内置自动解码兜底）。
- **macOS 代理 MITM 提示**：若本机开启 Surge/Charles 等 HTTPS MITM 代理导致 Node 报 `SELF_SIGNED_CERT_IN_CHAIN`，在命令前加 `NODE_OPTIONS=--use-system-ca`（Node 22+）或将 `*.baidu.com` 排除 MITM。
