<div align="center">
  <img src="docs/banner.png" alt="百度网盘工具箱" width="100%">
  <br/>
  <h1>百度网盘工具箱 · Baidu Pan Toolkit</h1>
  <p><b>一个大一统 Skill + 零依赖全盘 CLI + 增强型 MCP 网关 + 可控五步大盘整理流水线。</b><br/>
  100% 覆盖并全面超越官方 <code>bdpan</code> CLI（突破 <code>/apps/bdpan/</code> 沙箱直管全盘 <code>/</code>，无需再装外部 CLI 或第二个 Skill），自带 4 模式一键 OAuth 授权与安全回收站。</p>

  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-3DA639?style=flat-square"></a>
  <img alt="Version" src="https://img.shields.io/badge/version-v3.0.0-2563EB?style=flat-square">
  <img alt="Node" src="https://img.shields.io/badge/Node-%E2%89%A518-339933?style=flat-square&logo=node.js&logoColor=white">
  <img alt="deps" src="https://img.shields.io/badge/dependencies-0-4F46E5?style=flat-square">
  <img alt="MCP" src="https://img.shields.io/badge/Enhanced_MCP-26_tools-0EA5E9?style=flat-square">
  <img alt="safety" src="https://img.shields.io/badge/%E6%95%B4%E7%90%86%E4%B8%8D%E5%88%A0-%E5%9B%9E%E6%94%B6%E7%AB%99%E7%8B%AC%E7%AB%8B%E5%8F%AF%E6%8E%A7-10B981?style=flat-square">
  <a href="../../pulls"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-FB7185?style=flat-square"></a>
</div>

> **来源与致谢**：本项目基于原作者 [@kakayanjiahua-star](https://github.com/kakayanjiahua-star) 开源的 [baidu-pan-organizer](https://github.com/kakayanjiahua-star/baidu-pan-organizer)（MIT License）演进改版而来，衷心感谢原作者奠定的流水线架构、转接桥实现与实测踩坑总结！现以 **`baidu-pan-toolkit` (`v3.0.0`)** 独立持续维护，已演进为覆盖「日常全盘文件读写 + 增强型 MCP 网关 + 4 模式一键 OAuth + 大盘五步整理流水线」的大一统工具箱。
>
> English documentation: [README.en.md](README.en.md)

---

## 这是什么：为什么一个工具箱就能彻底取代官方 `bdpan` + 远程 MCP？

百度网盘官方把能力拆成了两套割裂的工具：
- **官方远程 SSE MCP（22 工具）**：不支持 stdio；移除了 `file_move` / `file_copy` / `file_rename`；而且其中的 `file_upload` / `file_download` / `file_sharelink_download` **只是文本提示词壳子**，会诱导 AI 让你去装另一个闭源 CLI。
- **官方 `bdpan` CLI / `baidu-drive` Skill**：闭源二进制，所有文件操作被锁死在 **`/apps/bdpan/`** 沙箱内，动不了你网盘里的存量文件，且暂不支持 Windows 原生。

**`baidu-pan-toolkit v3.0.0` 把所有能力合而为一，零 npm 依赖、全平台（macOS / Linux / Windows 原生）、单 Token 直管全盘 `/`：**

| 维度 | 官方 `bdpan` CLI | `baidu-pan-toolkit` v3.0.0（大一统） |
|---|---|---|
| **操作范围** | 仅 `/apps/bdpan/` 沙箱 | **全盘根目录 `/`**（存量 + 日常一网打尽） |
| **本地上传 / 下载 / 分享直下** | 依赖闭源 Go 二进制，无 Windows 原生 | **零依赖 Node 原生实现**（≤4MB 单步、>4MB 4MB 切片 + 秒传、`.part` 原子写 + `Range` 断点续传、支持目录与全盘分享转存直下） |
| **检索与文档正文阅读** | 仅限沙箱内 | **全盘 `/`**：关键词、语义、**文档正文关键词**、**图片 OCR 搜字**、卡证/音视频向量搜；PDF/Word/PPT/Excel 异步解析（`--wait` 一步拿正文 + 自动拉取超 2 万字链）+ **TXT/MD/代码同步直读** |
| **移动 / 复制 / 重命名 / 建目录** | 仅限沙箱内 | **全盘 `xpan/filemanager`** 同步执行（`async=0`、`ondup=fail`、硬保护 `/` 与 `/apps`），同时注入进 MCP 网关与 CLI |
| **AI 客户端接入（MCP）** | 无原生 MCP | **增强型 MCP 网关（`src/bridge.mjs`）**：透明保留 19 个官方云端工具 + 本地原生接管/补齐 7 个全盘工具（共 **26 个真可用工具**，绝不暴露删除接口；支持 `--passthrough` 纯净模式） |
| **Agent 记忆备份与恢复** | 仅 4 款 Claw + 仅 `/apps/bdpan/` | `pan memory` 兼容 Claw **且支持任意本地工作区目录** + 任意云端路径 + 恢复前自动本地快照防丢 |
| **大盘深度治理（独有）** | ❌ 无 | **五步可控流水线**（十万级全盘断点续扫 → `fs_id` 去重 → 网盘地图 → 配置归类 → 干跑/同步搬家 → `fs_id` 权威核对）+ **独立安全回收站 `trash.mjs`** |

---

## 快速开始（3 分钟上手）

```bash
git clone https://github.com/NicolasV15/baidu-pan-toolkit.git
cd baidu-pan-toolkit
node --version   # 需要 Node >= 18，零依赖，不用 npm install
```

### ① 4 模式一键 OAuth 授权（无需手拼链接或手改 `.env`）

```bash
# 方式 A（推荐，个人用户零门槛）：
# 自动从官方 baidu-netdisk/mcp 拉取最新有效体验 client_id → 自动打开浏览器
# 点「授权」后在地址栏按 ⌘L → ⌘C（Win: Ctrl+L → Ctrl+C），终端自动从剪贴板捕获、验真并写入 .env（0600）
node src/pan.mjs auth login

# 方式 B（已有 Token / 回调链接直接填入）：
node src/pan.mjs auth set-token "<access_token或完整回调URL>"

# 方式 C（自建应用零复制点链即得）：本地 127.0.0.1 回调服务器（有/无 client_secret 均可）
node src/pan.mjs auth login --mode callback --client-id <AppKey> [--client-secret <SecretKey>]

# 方式 D（企业应用扫码零复制 + 永久自动续期）：Device Code 扫码自动轮询并保存 refresh_token
node src/pan.mjs auth login --mode device --client-id <AppKey> --client-secret <SecretKey>

# 一键体检（账号 / VIP / 容量 / Token 剩余有效期 / 自动续期状态）
node src/pan.mjs auth status
```

> **提示**：如果你在 macOS 上开启了 Surge / Charles 等 HTTPS MITM 代理导致 Node 报 `SELF_SIGNED_CERT_IN_CHAIN`，在命令前加上 `NODE_OPTIONS=--use-system-ca`（Node 22+）或将 `*.baidu.com` 排除 MITM 即可。

### ② 接进你的 AI 客户端（一个插件 / 一个 Skill 全部搞定）

| 客户端 | 怎么接 |
|---|---|
| **Antigravity** | **方式 A（推荐，MCP + 大一统 Skill 一起装）**：在仓库根目录执行 `agy plugin install .`（或复制到 `~/.gemini/config/plugins/baidu-pan/`），启用即可<br/>**方式 B（仅手动配 MCP）**：把 [`configs/antigravity.mcp.json`](configs/antigravity.mcp.json) 并进 `~/.gemini/config/mcp_config.json` |
| **Cursor / Cline** | 把 [`configs/cursor.mcp.json`](configs/cursor.mcp.json) 并进 `mcp.json`，把 [`SKILL.md`](SKILL.md) 放入技能目录 |
| **Claude Desktop** | 把 [`configs/claude_desktop_config.json`](configs/claude_desktop_config.json) 并进 `claude_desktop_config.json` |
| **DSH / DeepSeek Harness** | 把 [`configs/dsh.cordis.patch.yml`](configs/dsh.cordis.patch.yml) 贴进 `cordis.patch.yml`，把 [`SKILL.md`](SKILL.md) 放进 `$DSH_HOME/skills/` |

自检增强型 MCP 网关（展示 19 个官方云端工具 + 7 个本地原生全盘工具 = **26 个工具**）：

```bash
node src/bridge.mjs --selftest                # 增强全盘网关模式（默认）
node src/bridge.mjs --selftest --passthrough  # 纯净透传官方原始 22 工具
```

---

## 日常全盘 CLI 速查（`src/pan.mjs`，全部支持 `--json`）

```bash
# 账户与容量
node src/pan.mjs whoami
node src/pan.mjs quota --check-file ./large.zip     # 顺便对比本地文件与剩余空间
node src/pan.mjs vip                                # 获取官方移动端与电脑端会员收银台链接

# 浏览与全能搜索（全盘 /）
node src/pan.mjs ls /                               # 列表含网盘直达 [点击查看] 链接
node src/pan.mjs search "合同"                       # 文件名关键词搜
node src/pan.mjs search "去年海边日落照片" --semantic # 语义搜索
node src/pan.mjs search "发票" --ocr                 # 图片 OCR 搜字（还支持 --card / --video / --audio）
node src/pan.mjs search-content "碳达峰" --dir /     # 全盘文档正文关键词 & 向量搜

# 文档正文读取（全盘 /）
node src/pan.mjs read-text /笔记/README.md           # TXT / MD / 代码同步直读
node src/pan.mjs get-content /资料/报告.pdf --page-start 1 --page-end 3 --wait  # PDF/Office 一步解析拿正文

# 原生全盘传输（零 bdpan 依赖，支持目录与断点续传）
node src/pan.mjs upload ./report.pdf /工作文档/report.pdf
node src/pan.mjs upload ./project-dir /备份/project-dir
node src/pan.mjs download /工作文档/report.pdf ~/Downloads/report.pdf
node src/pan.mjs download "https://pan.baidu.com/s/1xxxx?pwd=abcd" ~/Downloads/share-out -t /分享转存/资料

# 分享、浏览分享目录与全盘转存
node src/pan.mjs share /工作文档/report.pdf --period 7 --pwd 8888
node src/pan.mjs share-ls "https://pan.baidu.com/s/1xxxx" -p abcd
node src/pan.mjs transfer "https://pan.baidu.com/s/1xxxx" /资料归档/新收 -p abcd --wait

# 文件管理（同步 async=0 + ondup=fail + 硬保护 / 与 /apps）
node src/pan.mjs mkdir /1-工作项目/2026/Q4
node src/pan.mjs mv /旧目录/a.pdf /1-工作项目/2026/Q4
node src/pan.mjs cp /模板/合同.docx /1-工作项目/2026/Q4 --newname 新合同.docx
node src/pan.mjs rename /1-工作项目/2026/Q4/a.pdf 终稿.pdf
node src/pan.mjs trash --path /临时目录/废稿          # 干跑预览；确认后加 --go 移入可恢复回收站

# Agent 记忆 / 工作区云端备份与防丢恢复
node src/pan.mjs memory backup --dir ~/.openclaw/workspace
node src/pan.mjs memory list   --dir ~/.openclaw/workspace
node src/pan.mjs memory restore 2026-12-26 --dir ~/.openclaw/workspace --go
```

---

## 大盘深度治理：五步可控流水线（+ 可选安全回收站）

<img src="docs/workflow.png" alt="五步工作流" width="100%">

```bash
node src/scan.mjs                                              # 1. 全盘扫描（断点续扫 + 限流退避）
node src/dedup.mjs && node src/check-fsid.mjs                  #    按 fs_id 去重 + 一致性自检
node src/structure.mjs && node src/analyze.mjs                 # 2. 生成 scan-out/网盘地图.md
cp configs/classify.config.example.json classify.config.json   # 3. 编写你自己的分类规则
node src/plan.mjs                                              #    生成 scan-out/归类方案.md（你先审核！）
node src/apply.mjs                                             # 4. 干跑预览
node src/apply.mjs --go --sync --batch 3 --gap 4000            #    同步移动 + 全程留痕 apply-log.jsonl
node src/verify.mjs                                            # 5. 按 fs_id 权威核对：到位 / 没动 / 落别处

# 6. 可选：将确认无误的空目录或重复副本移入百度网盘回收站（可恢复）
node src/trash.mjs --list scan-out/待删清单.txt                 # 干跑
node src/trash.mjs --list scan-out/待删清单.txt --go            # 真执行
```

### 增强型 MCP 网关工作原理与 26 工具清单

<img src="docs/architecture.png" alt="工作原理" width="100%">

| 分类 | 工具名 | 实现方式 |
|---|---|---|
| **目录与检索（7）** | `file_list`、`file_doc_list`、`file_image_list`、`file_video_list`、`file_meta`、`file_keyword_search`、`file_semantics_search`（含正文/OCR/卡证/音视频向量） | 官方远端 SSE 透传 |
| **文档正文读写（3）** | `file_content_create`、`file_content_get`（PDF/Office 异步解析）+ **`file_read_text`**（TXT/MD/代码同步直读） | 远端透传 + **本地原生补齐** |
| **传输（5）** | **`file_upload`**、**`file_download`**、**`file_sharelink_download`** + `file_upload_by_content`、`file_upload_by_url` | **本地原生全盘接管**（告别 bdpan 壳子）+ 远端透传 |
| **文件管理（4）** | `make_dir` + **`file_move`**、**`file_copy`**、**`file_rename`** | 远端透传 + **本地原生补齐**（同步/`ondup=fail`） |
| **分享与转存（5）** | `file_sharelink_set`、`file_sharelink_list`、`file_sharelink_verify`、`file_sharelink_transfer`、`file_sharelink_taskquery` | 官方远端 SSE 透传 |
| **账户与配额（2）** | `get_quota`、`user_info` | 官方远端 SSE 透传 |

> **安全铁律**：MCP 网关绝不暴露任何删除工具；回收站清理仅能通过独立脚本 `src/trash.mjs`（默认干跑 + 人工确认 `--go` + 硬保护 `/` 与 `/apps`）。

---

## 安全与边界

| 项 | 做法 |
|---|---|
| **整理时会删文件吗** | **不会**。`apply.mjs` 与 MCP 网关绝不调用删除接口 |
| **`trash.mjs` 安全吗** | 独立脚本、默认干跑、必须人工确认后加 `--go`；仅移入网盘回收站（可恢复），硬拦截 `/` 和 `/apps` |
| **撞名/覆盖保护** | 移动/复制/重命名/上传默认 `ondup=fail`，下载默认拒覆本地同名文件，显式 `--overwrite` 才覆盖 |
| **凭据与隐私保护** | `baidu-pan-mcp.env` 自动设为 `0600` 权限且在 `.gitignore` 中；[隐私闸门](.githooks/pre-commit) 拦截 `BAIDU_PAN_TOKEN`、`BAIDU_PAN_REFRESH_TOKEN`、`BAIDU_PAN_CLIENT_SECRET` 及运行产物 |
| **大盘实测踩坑清单** | 41 万文件 / 9.7 TB 实战 + OAuth + MCP 避坑指南详见 [`docs/pitfalls.md`](docs/pitfalls.md) |

---

## 仓库结构

```
baidu-pan-toolkit/
├── src/
│   ├── pan.mjs            # 大一统全盘 CLI（100% 覆盖并超越 bdpan）
│   ├── auth.mjs           # 4 模式合一 OAuth 授权与状态体检 CLI
│   ├── bridge.mjs         # 增强型 MCP 网关（19 官方云端 + 7 本地原生全盘工具）
│   ├── lib/
│   │   ├── auth-store.mjs # 统一 .env 读写(0600) / OAuth 自动续期 / 回端链接生成
│   │   ├── openapi.mjs    # 开放平台 REST 全家桶与路径安全护栏
│   │   ├── mcp-client.mjs # 轻量共享远程 SSE 客户端
│   │   ├── transfer.mjs   # 原生全盘上传(单步/4MB切片/秒传)、断点续传下载与纯文本直读
│   │   └── memory.mjs     # 通用 Agent 记忆/工作区备份与防丢恢复引擎
│   ├── scan.mjs           # 全盘扫描（断点续扫 + 限流退避）
│   ├── dedup.mjs          # 清单去重（按 fs_id）
│   ├── check-fsid.mjs     # 数据自检（同一 ID 是否对应多路径）
│   ├── structure.mjs      # 目录结构（一级 → 二级）
│   ├── analyze.mjs        # 网盘地图（类型 / 大文件 / 重复）
│   ├── plan.mjs           # 配置驱动的整理方案
│   ├── apply.mjs          # 迁移执行器（同步移动 / 干跑 / 留痕）
│   ├── verify.mjs         # 按文件 ID 权威核对
│   └── trash.mjs          # 独立安全回收站执行器（干跑 / 保护 /apps / 可恢复）
├── configs/               # 各客户端 MCP 配置示例 + classify.config.example.json
├── docs/                  # 架构图、流程图与实测踩坑清单
├── plugin.json            # Antigravity 插件清单（MCP + 大一统 Skill 一体化）
├── mcp_config.json        # Antigravity 插件内置 MCP 配置
├── skills/                # Antigravity 插件内置 Skill 目录
└── SKILL.md               # 大一统 Agent 操作手册
```

---

## 更新日志

### v3.0.0
- **大一统全盘 CLI (`src/pan.mjs`)**：100% 覆盖并全面超越官方 `bdpan` CLI（无需额外安装闭源 `bdpan` 或第二个 Skill），突破 `/apps/bdpan/` 沙箱，全盘支持 `upload`/`download`/`sharelink-download`/`read-text`/`get-content --wait`/`search --semantic --ocr`/`search-content`/`share`/`share-ls`/`transfer`/`mkdir`/`mv`/`cp`/`rename`/`quota`/`vip`/`memory backup & restore`。
- **增强型 MCP 网关 (`src/bridge.mjs`)**：默认本地原生接管官方 3 个诱导装 `bdpan` 的壳子工具（`file_upload`/`file_download`/`file_sharelink_download`），并补齐官方下线的 `file_move`/`file_copy`/`file_rename`/`file_read_text`，合计提供 **26 个真可用全盘工具**（`--passthrough` 可切回纯净模式）。
- **4 模式合一 OAuth 授权 (`src/auth.mjs`)**：支持官方体验动态拉取最新 `client_id` + 剪贴板自动捕获、本地 `127.0.0.1` 回调零复制授权、企业应用 Device Code 扫码零复制 + `refresh_token` 自动续期，以及直接输入 Token/URL 验真落盘。
- **统一零依赖内核 (`src/lib/*`)**：重构 `scan`/`apply`/`verify`/`trash` 共享同一套 `.env`（`0600` 权限）与自动续期逻辑；加固 `.githooks/pre-commit` 拦截 `refresh_token` 与 `client_secret`。

### v2.0.0
- 适配最新官方 22 工具 MCP；`apply.mjs` 切换直调开放平台 `xpan/filemanager`；新增独立安全回收站 `src/trash.mjs`；完整支持 Antigravity 插件体系；演进更名为 `baidu-pan-toolkit` 独立维护。

## 许可证

[MIT](LICENSE) · 与百度官方无隶属关系；使用开放平台接口请遵守其服务条款。
