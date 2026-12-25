<div align="center">
  <img src="docs/banner.png" alt="百度网盘工具箱" width="100%">
  <br/>
  <h1>百度网盘工具箱 · Baidu Pan Toolkit</h1>
  <p><b>把乱成一团的百度网盘，交给 AI 按可控流水线理干净。</b><br/>
  官方只给远程 SSE，一半客户端用不了；新版 MCP 移除了移动接口 —— 这里有零依赖转接桥、完整五步整理流水线、独立安全回收站工具与实战踩坑清单。</p>

  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-3DA639?style=flat-square"></a>
  <img alt="Version" src="https://img.shields.io/badge/version-v2.0.0-2563EB?style=flat-square">
  <img alt="Node" src="https://img.shields.io/badge/Node-%E2%89%A518-339933?style=flat-square&logo=node.js&logoColor=white">
  <img alt="deps" src="https://img.shields.io/badge/dependencies-0-4F46E5?style=flat-square">
  <img alt="MCP" src="https://img.shields.io/badge/Baidu_MCP-22_tools-0EA5E9?style=flat-square">
  <img alt="safety" src="https://img.shields.io/badge/%E6%95%B4%E7%90%86%E4%B8%8D%E5%88%A0-%E5%9B%9E%E6%94%B6%E7%AB%99%E7%8B%AC%E7%AB%8B%E5%8F%AF%E6%8E%A7-10B981?style=flat-square">
  <a href="../../pulls"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-FB7185?style=flat-square"></a>
</div>

> **来源与致谢**：本项目基于原作者 [@kakayanjiahua-star](https://github.com/kakayanjiahua-star) 开源的 [baidu-pan-organizer](https://github.com/kakayanjiahua-star/baidu-pan-organizer)（MIT License）演进改版而来，衷心感谢原作者奠定的流水线架构、转接桥实现与实测踩坑总结！由于原仓库长期未更新且百度官方 MCP 接口已升级，本仓库以 **`baidu-pan-toolkit` (`v2.0.0`)** 独立持续维护，全面适配最新官方 22 工具 MCP、开放平台 `xpan/filemanager` 移动/回收站能力与 Antigravity 插件体系。
>
> English documentation: [README.en.md](README.en.md)

---

## 这是什么

百度网盘官方已发布最新 **22 工具版 MCP Server**（列目录、文档/图片/视频列表、关键词/语义搜索、上传下载、在线文档读写、分享转存、配额查询等），但仍有三个核心卡点：

| 卡点 | 现状 | 本项目的做法 |
|---|---|---|
| 官方只有 **远程 SSE** 入口 | DSH / Cursor / Claude Desktop / 部分客户端只认 `stdio` | **转接桥**：`src/bridge.mjs` 做 `stdio ⇄ SSE` 双向翻译，零依赖 |
| 新版 MCP 移除了移动/重命名/删除 | 官方 22 个工具里不再包含 `file_move` / `file_copy` / `file_rename` / `delete` | **开放平台直连**：`apply.mjs` 走 `xpan/filemanager&opera=move` 同步移动；可选的 `trash.mjs` 走 `opera=delete` 移入回收站 |
| 网盘大了没法直接让 AI 瞎搬 | 几十万文件看不到全貌，搬错或误删风险高 | **先扫描出地图 → 出方案你点头 → 干跑 → 逐条留痕执行 → 按文件 ID 核对** |

它不是一个"点一下自动整理"的黑盒，而是**一条可控的流水线**：扫描 → 地图 → 方案 → 执行 → 核对（+ 可选独立回收站清理）。

## 五步工作流（+ 可选回收站清理）

<img src="docs/workflow.png" alt="五步工作流" width="100%">

| 步骤 | 脚本 | 做什么 | 你参与吗 |
|---|---|---|---|
| 1 扫描 | `src/scan.mjs` | 递归拉全盘清单（断点续扫、限流退避） | 不用 |
| 2 出地图 | `src/dedup.mjs` `src/check-fsid.mjs` `src/structure.mjs` `src/analyze.mjs` | 按 `fs_id` 去重、数据自检、目录结构、类型/大文件/重复分析 | 看结果 |
| 3 出方案 | `src/plan.mjs` | 按你的 `classify.config.json` 生成分类与迁移清单 | **你点头才继续** |
| 4 执行 | `src/apply.mjs` | 先干跑，再直调 `xpan/filemanager` 逐条同步移动，全程留痕 | 决定何时开跑 |
| 5 核对 | `src/verify.mjs` | 按文件 ID（`filemetas`）查真实路径，判定到位 / 没动 / 落别处 | 看报告 |
| 6 回收站（可选） | `src/trash.mjs` | 独立脚本，默认干跑，将你确认的空目录/重复副本移入网盘回收站（可恢复） | **必须逐条确认后 `--go`** |

## 工作原理：为什么要一个"桥"

<img src="docs/architecture.png" alt="工作原理" width="100%">

### 最新官方 MCP 22 个工具清单（实测 `protocolVersion=2025-03-26`）

通过 `node src/bridge.mjs --selftest` 可实时拉取官方最新工具清单，当前共 **22 个工具**：

| 分类 | 工具名 |
|---|---|
| **目录与检索（7）** | `file_list`、`file_doc_list`、`file_image_list`、`file_video_list`、`file_meta`、`file_keyword_search`、`file_semantics_search` |
| **上传、下载与内容（6）** | `file_upload`、`file_upload_by_content`、`file_upload_by_url`、`file_download`、`file_content_create`、`file_content_get` |
| **分享与转存（6）** | `file_sharelink_set`、`file_sharelink_list`、`file_sharelink_verify`、`file_sharelink_transfer`、`file_sharelink_taskquery`、`file_sharelink_download` |
| **建目录与账户（3）** | `make_dir`、`get_quota`、`user_info` |

> 注意：旧版文档中提到的 `file_move` / `file_copy` / `file_rename` 已在官方新版 MCP 中下线，本项目的 `src/apply.mjs` 已全面切换为直调开放平台 `xpan/file?method=filemanager&opera=move`。

## 快速开始

```bash
git clone https://github.com/NicolasV15/baidu-pan-toolkit.git
cd baidu-pan-toolkit
node --version   # 需要 Node ≥ 18，零依赖，不用 npm install
```

**① 拿 Access Token**（官方授权，一次约 30 天有效）

浏览器打开官方授权链接 → 登录 → 点「授权」→ 页面会跳到一个打不开的地址（正常），把地址栏里 `access_token=` 后面那串复制出来：

```
https://openapi.baidu.com/oauth/2.0/authorize?response_type=token&client_id=<你的client_id>&redirect_uri=oob&scope=basic,netdisk
```

> 个人"限时体验"密钥由官方不定期更换，长期使用建议申请企业开发者（token 可自动续期）。
> 把 token 写进项目根目录的 `baidu-pan-mcp.env`（已在 `.gitignore` 里，**不会被提交**）：
> ```
> BAIDU_PAN_TOKEN=你的_access_token
> ```

**② 接进你的 AI 客户端**

| 客户端 | 怎么接 |
|---|---|
| **Antigravity** | **方式 A（推荐，MCP + Skill 一起装）**：在仓库根目录执行 `agy plugin install .`（或复制到 `~/.gemini/config/plugins/baidu-pan/`），在 Antigravity 插件页填入 `BAIDU_PAN_TOKEN` 并启用即可<br/>**方式 B（仅手动配 MCP）**：把 [`configs/antigravity.mcp.json`](configs/antigravity.mcp.json) 的内容并进 `~/.gemini/config/mcp_config.json` |
| **DSH / DeepSeek Harness** | 把 [`configs/dsh.cordis.patch.yml`](configs/dsh.cordis.patch.yml) 的内容贴进 `cordis.patch.yml`（热挂载即生效） |
| **Cursor / Cline** | 把 [`configs/cursor.mcp.json`](configs/cursor.mcp.json) 的内容并进 `mcp.json` |
| **Claude Desktop** | 把 [`configs/claude_desktop_config.json`](configs/claude_desktop_config.json) 并进 `claude_desktop_config.json` |

桥的三种用法（都不需要装依赖）：

```bash
node src/bridge.mjs --selftest          # 自检：连一次百度，打印最新 22 个工具清单
node src/bridge.mjs                     # 作为 MCP 服务（stdio），给客户端调用
node src/bridge.mjs --token "xxx"       # 也可以直接传 token
```

**③ 先扫描，再整理**

```bash
node src/scan.mjs                                              # 全盘扫描（大页 + 限流退避 + 断点续扫）
node src/dedup.mjs && node src/check-fsid.mjs                  # 按 fs_id 去重 + 一致性自检
node src/structure.mjs && node src/analyze.mjs                 # → scan-out/网盘地图.md
cp configs/classify.config.example.json classify.config.json   # 改成你自己的分类规则
node src/plan.mjs                                              # → scan-out/归类方案.md（先看这份！）
node src/apply.mjs                                             # 干跑：只打印要做什么
node src/apply.mjs --go --sync --batch 3 --gap 4000            # 真执行（同步移动 + 留痕）
node src/verify.mjs                                            # 按文件 ID 权威核对：到位 / 没动 / 落别处

# 可选：将确认无误的空目录或重复副本移入百度网盘回收站（可在回收站恢复）
node src/trash.mjs --list scan-out/待删清单.txt                 # 干跑
node src/trash.mjs --list scan-out/待删清单.txt --go            # 真执行
```

## 配置：分类规则长什么样

模板见 [`configs/classify.config.example.json`](configs/classify.config.example.json)：

```jsonc
{
  "keep": ["/apps", "/我的私人目录"],     // 永远不动的目录
  "moves": {                            // 目录 → 目标（整目录搬）
    "/网课-英语": "/1-学习课程/英语",
    "/电影收藏": "/4-影视音乐"
  },
  "childMoves": {                       // 把一个大目录里的子项分别归位
    "/资料合集": {
      "default": "/5-资料归档/其他",
      "map": { "电子资料": "/5-资料归档/电子资料", "设计素材": "/6-素材库/设计" }
    }
  },
  "rules": [                            // 按名字正则匹配
    { "match": "^来自[：:]", "to": "/7-设备直传/{name}" }
  ],
  "defaultTo": "/9-待你确认"            // 拿不准的一律先放这里，绝不猜着搬
}
```

优先级：`keep` → `childMoves` → `moves` → `rules` → `defaultTo`。**任何没匹配上的目录都会被列出来，不会静默消失。**

## 实测踩坑清单（这份最值钱）

这些都是在一台 **41 万文件 / 9.7 TB** 的真实网盘以及最新 22 工具 MCP 迁移过程中踩出来的：

| 坑 | 现象 | 正确做法 |
|---|---|---|
| 官方 `/mcp` 端点不存在 | `POST /mcp` → 404，只有 `/sse` 活的 | 桥必须走 SSE |
| 本地 stdio 版不是全套 | 官方 stdio 版只提供"上传"一个工具 | 想要完整 22 个工具只能走远程 SSE + 桥 |
| 官方新版 MCP 移除了 `file_move` | 调用 `file_move` 报 `tool not found` | `apply.mjs` 已改为直调 `xpan/file?method=filemanager&opera=move` |
| 分类接口选错会 31064 | `xpan/file?method=listall` → `file is not authorized` | 用 `xpan/multimedia?method=listall&path=/&recursion=1` |
| 翻页会重复抓 | 59.9 万条里有 **18.6 万条是重复记录** | 按 `fs_id` 去重后再统计（并验证同一 ID 不会对应多个路径） |
| 建目录会生成空壳 | `mkdir rtype=1` 反复建同名目录 → 生成 `名字_时间戳` 空目录 | 用 `rtype=0` 并容忍"已存在" |
| `newname` 是文件名不是文件夹 | 误把文件夹名填进 `newname` 导致文件被改名 | `dest` 是目标文件夹，`newname` 是**新文件名**，二者别混 |
| 异步移动无法跟踪 | `async=1` 常常不返回 `info`，日志里看着"失败"其实成功了 | 一律 `async=0` 逐条同步，或记录 `taskid` 轮询 |
| 目录列表有缓存 | 用它核对会误判"没搬" | 核对用 `multimedia?method=filemetas&fsids=[...]` 按 ID 查真实 `path` |
| curl 的方括号 | URL 里的 `fsids=[1,2]` 被 curl 当通配符，返回空 | 加 `-g` |
| 个人密钥会变 + 限流紧 | `errno 31034 hit frequency limit`；密钥不定期更换 | 页间隔 ≥ 45s、逐条重试；长期用企业开发者 token |
| 平台禁止移动某些目录 | 个别目录返回 `errno 445 文件夹禁止移动` | 记下来交给人工，别硬试 |
| MCP 本身没有删除权限 | 官方 22 个工具里**没有 delete** | 日常整理不删文件；如需清理，用独立 `src/trash.mjs` 移入回收站（可恢复） |
| 重复不能只看名字 | 百度对大部分文件返回**脱敏 md5**（含非 16 进制字符） | md5 有效才算"确证重复"，其余标"疑似"待人工抽查 |

完整版见 [`docs/pitfalls.md`](docs/pitfalls.md)。

## 安全与边界

| 项 | 做法 |
|---|---|
| 整理时会删文件吗 | **不会**。`apply.mjs` 只做元数据移动，不调用任何删除接口 |
| `trash.mjs` 安全吗 | 独立脚本、默认干跑、必须人工确认后加 `--go`；调用 `opera=delete` **仅移入网盘回收站（可恢复）**，并硬性拦截 `/` 和 `/apps` |
| 撞名怎么办 | `ondup=fail` —— 宁可报错，**绝不静默改名** |
| 搬错了怎么办 | 每步写 `apply-log.jsonl`（`旧路径 → 新路径`），按它可整批搬回 |
| token 去哪了 | 只在本地 `baidu-pan-mcp.env`（或插件变量），已 `.gitignore`；仓库自带 [隐私闸门](.githooks/pre-commit) 防误提交 |
| 它会自己乱来吗 | 不会：`plan` 只产出清单，`apply` / `trash` 默认**干跑**，要显式加 `--go` 才动 |

## 常见问题

<details>
<summary><b>没有企业开发者账号能用吗？</b></summary>

能。官方开放了"个人限时体验"入口，用 `response_type=token` 拿一个约 30 天有效的 token 即可。缺点是密钥会被官方不定期更换、接口限流更紧。
</details>

<details>
<summary><b>为什么不用现成的百度网盘 CLI / Skill？</b></summary>

官方另有 `bdpan` CLI（bdpan-storage Skill），但它的所有操作被限制在 `/apps/bdpan/` 目录内，**动不了你网盘里的存量文件**；而且 Windows 原生不支持（需要 WSL）。想整理存量，只能用开放平台 API。
</details>

<details>
<summary><b>能整理多大的网盘？</b></summary>

实测 41 万条目 / 9.7 TB：全量扫描约 50 分钟（受官方限流影响），整理 140 次目录移动约 10 分钟。文件越多，扫描越慢，但支持断点续扫，可以分几次跑。
</details>

<details>
<summary><b>会不会把我网盘搞乱？</b></summary>

流程天然防呆：先出方案（Markdown 表）→ 你确认 → 干跑 → 才执行。任何"拿不准"的目录都会进 `/9-待你确认`，不会替你猜。
</details>

## 仓库结构

```
baidu-pan-toolkit/
├── src/
│   ├── bridge.mjs       # stdio ⇄ SSE 转接桥（零依赖，适配 22 工具官方 MCP）
│   ├── scan.mjs         # 全盘扫描（断点续扫 + 限流退避）
│   ├── dedup.mjs        # 清单去重（按 fs_id）
│   ├── structure.mjs    # 目录结构（一级 → 二级）
│   ├── analyze.mjs      # 网盘地图（类型 / 大文件 / 重复）
│   ├── plan.mjs         # 配置驱动的整理方案
│   ├── apply.mjs        # 迁移执行器（xpan/filemanager 同步移动 / 干跑 / 留痕）
│   ├── verify.mjs       # 按文件 ID 权威核对
│   ├── trash.mjs        # 独立安全回收站执行器（干跑 / 保护 /apps / 可恢复）
│   └── check-fsid.mjs   # 数据自检（同一 ID 是否对应多路径）
├── configs/             # 各客户端 MCP 配置示例 + classify.config.example.json
├── docs/                # 架构图、流程图与实测踩坑清单
├── plugin.json          # Antigravity 插件清单（MCP + Skill 一体化安装）
├── mcp_config.json      # Antigravity 插件内置 MCP 配置
├── skills/              # Antigravity 插件内置 Skill 目录
└── SKILL.md             # 给 Agent 的操作手册（放进 skills 目录即可）
```

## 给 Agent 用

把 [`SKILL.md`](SKILL.md) 丢进你的技能目录（DSH：`$DSH_HOME/skills/`；Antigravity 安装插件后会自动加载 `skills/baidu-pan-organizer/SKILL.md`），AI 就会按"先扫描 → 出方案给你审 → 干跑 → 执行 → 核对"的顺序干活，不会上来就搬文件。

## 更新日志

### v2.0.0
- **适配最新官方 22 工具 MCP**：更新转接桥与文档说明，解决官方移除 `file_move` 导致的移动失败问题。
- **`apply.mjs` 全面切换开放平台 `xpan/filemanager`**：直调 `opera=move`，统一 `BAIDU_PAN_TOKEN` 环境变量与 `.env` 查找逻辑，并在 `--verify` 中对中文路径做 URL 编码。
- **新增独立安全回收站工具 `src/trash.mjs`**：与 `apply.mjs` 完全隔离，默认干跑，硬保护 `/` 和 `/apps`，移入网盘回收站（可恢复）并写 `trash-log.jsonl`。
- **完整支持 Antigravity 插件体系**：内置 `plugin.json`、`mcp_config.json`、`skills/` 与 `configs/antigravity.mcp.json`，支持一键 `agy plugin install .`。
- **补齐示例配置与隐私保护**：新增 `configs/classify.config.example.json`，并在 `.githooks/pre-commit` 中增加 `trash-log.jsonl` 拦截。
- **独立发版与更名**：基于 `kakayanjiahua-star/baidu-pan-organizer` 演进更名为 `baidu-pan-toolkit` 独立维护。

## 路线图

- [ ] 手机/相册直传目录的"按年月自动归档"
- [ ] 重复文件报告一键转成 `trash.mjs` 可消费的待确认清单
- [ ] 支持企业开发者 OAuth 授权码模式（token 自动续期）
- [ ] 更多 MCP 客户端接入模板与自动化测试

## 致谢

本项目基于 [@kakayanjiahua-star](https://github.com/kakayanjiahua-star) 创建的 [baidu-pan-organizer](https://github.com/kakayanjiahua-star/baidu-pan-organizer) 修改与扩展而来，特此致谢原作者的开源贡献。

## Star History

<a href="https://star-history.com/#NicolasV15/baidu-pan-toolkit&Date">
  <img src="https://api.star-history.com/svg?repos=NicolasV15/baidu-pan-toolkit&type=Date" alt="Star History" width="600">
</a>

## 许可证

[MIT](LICENSE) · 与百度官方无隶属关系；使用开放平台接口请遵守其服务条款。
