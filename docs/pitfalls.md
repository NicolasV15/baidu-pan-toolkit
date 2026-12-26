# 实测踩坑清单

以下全部来自在一台真实网盘（**41.3 万条目 / 9.68 TB**）上跑完整流程时撞出来的问题，含现象、原因、正确做法。

## 一、接入层（MCP / 协议）

### 1. 官方没有 `/mcp`，只有 `/sse`
- **现象**：`POST https://mcp-pan.baidu.com/mcp` → `404`
- **原因**：百度网盘官方 MCP 只提供 SSE 传输
- **做法**：客户端不支持 SSE 时，用 `src/bridge.mjs` 转成 stdio。带假 token 会得到明确的 `errno 2003 auth fail:token fail`，可用它验证链路是否通。

### 2. 官方"本地 stdio 版"不是全套工具
- **现象**：以为本地版能替代远程版
- **原因**：官方本地 stdio 版（Python）只提供**上传**一个工具
- **做法**：要完整 22 个工具（列目录/搜索/上传下载/在线内容/分享转存…）只能走远程 SSE + 桥。

### 3. 认证失败时的自动重试是反模式
- **现象**：token 过期后脚本无限退避重试，日志刷屏
- **做法**：识别认证类错误（`auth fail` / `errno -6 / 110 / 111 / 2003` / `401` / `403`）→ **立即停止并明确报错**，引导运行 `node src/pan.mjs auth login` 重新授权。只有网络抖动才允许退避重试。

### 3.1 官方 22 工具 MCP 的 `file_upload` / `file_download` / `file_sharelink_download` 只是提示词壳子
- **现象**：调用官方远端 MCP 的 `file_upload` 或 `file_download`，并不会真正传文件，而是返回一段 `upload_prompt`/`download_prompt` 文本，要求 Agent 让用户另装闭源 `bdpan` CLI 且限制在 `/apps/bdpan/` 内
- **做法**：`src/bridge.mjs`（v3.0.0+）默认在网关层直接接管替换这 3 个工具，改由零依赖本地全盘引擎 `src/lib/transfer.mjs` 真实执行（支持全盘 `/` 与 Windows 原生），并补齐 `file_move` / `file_copy` / `file_rename` / `file_read_text`。

### 3.2 官方个人体验 `client_id` 的 OAuth 限制
- **现象**：拿官方 `baidu-netdisk/mcp` 公开的个人体验 `client_id` 传 `redirect_uri=http://127.0.0.1:.../callback` 会直接报 `redirect_uri_mismatch`；调 `oauth/2.0/token?grant_type=device_token` 不带 `client_secret` 会报 `invalid_request`
- **做法**：
  - 个人体验模式走 `redirect_uri=oob`：`src/auth.mjs` 自动拉取最新官方体验 `client_id` → 自动打开浏览器 → 后台剪贴板自动捕获，用户复制地址栏即可自动验真写入 `.env`（`0600`）。
  - 企业/自建应用（有 `client_id` + `client_secret` 或登记了本地回调）支持 `--mode device` 扫码零复制轮询 + `refresh_token` 自动续期，以及 `--mode callback` 本地 `127.0.0.1` 回调零复制授权。

### 3.3 macOS 开启 Surge / Charles 等 HTTPS MITM 代理时 Node 报 `SELF_SIGNED_CERT_IN_CHAIN`
- **现象**：`curl` 正常，但 `node` 请求 `pan.baidu.com` 报 `TypeError: fetch failed [cause]: self-signed certificate in certificate chain`
- **原因**：Node 默认使用内置 Mozilla CA 列表，不信任系统钥匙串里安装的代理根证书
- **做法**：Node 22+ 在命令前加 `NODE_OPTIONS=--use-system-ca`，或在代理规则里将 `*.baidu.com` 排除 HTTPS 解密（MITM）。

## 二、数据层（扫描 / 统计）

### 4. `xpan/file?method=listall` 会报 31064
- **现象**：`{"error_code":31064,"error_msg":"file is not authorized"}`
- **做法**：改用 `xpan/multimedia?method=listall&path=/&recursion=1&limit=10000`（注意参数名是 `path`，不是 `dir`）。

### 5. 翻页会重复抓同一条记录
- **现象**：全量扫出 598,878 条，按 `fs_id` 去重后只剩 413,025 条（**18.6 万条是重复记录**）
- **后果**：不去重的话，"重复文件"统计虚高一倍（我们一开始算出的"可回收 7.21 TB"里有大量是这种假重复）
- **做法**：`dedup.mjs` 按 `fs_id` 去重；并用 `check-fsid.mjs` 验证"同一 `fs_id` 不对应多个不同路径"（实测为 0），确认去重是安全的。

### 6. 限流很紧
- **现象**：连续请求后 `errno 31034 hit frequency limit`
- **做法**：页间隔 ≥ 45s；单条失败退避重试；把"断点续扫"做进扫描器（记录 `nextStart`），可以被限流打断后继续。

### 7. 百度对多数文件返回脱敏 md5
- **现象**：`md5` 字段出现 `98f9def3bj550eab9e397f71a60ad48e` 这种非 16 进制字符
- **后果**：不能把它当真实 md5 去比对内容
- **做法**：只有匹配 `^[0-9a-f]{32}$` 的才算"确证重复"；其余用"同大小 + 同归一化文件名"标为**疑似**，交人工抽查。实测 47.3 万条里只有 9.35 万条是标准 md5。

## 三、执行层（移动 / 建目录）

### 8. `mkdir rtype=1` 会造出空壳目录
- **现象**：反复对已存在的目录 `create`，百度自动生成 `名字_20260925_192515` 这种副本（我们造出过 10 个）
- **做法**：`rtype=0`（重名直接返回冲突），并把 `-8`（已存在）视为成功。

### 8b. 官方 MCP `make_dir` 的 schema 写着“需要urlencode”，实测传编码会在根目录误建 `/%2F...` 文件夹
- **现象**：按官方 `make_dir` schema 描述（`"创建文件夹的绝对路径，需要urlencode"`）传入 `%2F01-IC...%2F2025` 后，百度网盘在根目录 `/` 下直接建出一个字面量名为 `/%2F01-IC...%2F2025` 的空文件夹。
- **原因**：`file_list` 确实要求 urlencode，但 `make_dir` 服务端内部不会对 `path` 先做解码，而是直接将其作为字面文件夹名并补前导 `/`，导致双重编码 / 字面量目录名。
- **做法**：`make_dir` 必须直接传原始 UTF-8 路径（不要手动 urlencode）；同时 `src/bridge.mjs` 已内置双保险——在 `tools/list` 修正了 `make_dir.path` 的描述，并在 `tools/call(make_dir)` 时自动解码误编码的 `path`。

### 9. 官方 MCP 已移除 `file_move`，移动需直调 `xpan/filemanager`（且 `newname` 是"新文件名"）
- **现象**：新版官方 MCP（22 工具版）移除了 `file_move` / `file_copy` / `file_rename`，调用会报 `tool 'file_move' not found`；另早前想把散文件收进「散文件/」文件夹时，误把文件夹名填进 `newname` 导致 **3 个文件被改名**
- **原因**：`apply.mjs` 移动需直调开放平台 `xpan/file?method=filemanager&opera=move`；`filelist` 里 `dest` 是目标**文件夹**，`newname` 是该文件在目标下的**新名字**
- **做法**：`apply.mjs` 已改为直调 `xpan/file?method=filemanager&opera=move`；传参时 `dest` = 目标目录，`newname` = 原名（或明确想改成的新名）。

### 10. `async=1` 的返回不可信
- **现象**：日志里大批"失败"，实际服务端已受理并在几分钟后完成；没有 `info`、也没有 `taskid` 可跟
- **做法**：一律 `async=0` 逐条同步拿逐项结果；批量放小（1–3 个/批），间隔 4s 以上。

### 11. 目标已有同名空目录会挡住移动
- **现象**：`errno -8`（已存在），但目标目录其实是空的
- **原因**：早前一次失败的移动留下了空占位目录
- **做法**：把空占位**挪走**（挪进待确认目录）再移动；`ondup=overwrite` 对目录无效，别指望它。

### 12. 个别目录平台禁止移动
- **现象**：`errno 445 文件夹禁止移动`
- **做法**：记进"需人工处理"清单，不要在脚本里硬试或改名绕过。

### 13. 官方 MCP 没有删除接口
- **现象**：官方 22 个 MCP 工具里没有 `delete`
- **做法**：日常整理（`apply.mjs`）绝不删除文件，空目录、重复副本、平台禁止移动的目录统一列清单给用户确认。若用户明确需要批量清理，可使用独立的 `src/trash.mjs`（默认干跑、硬保护 `/` 与 `/apps`），调用开放平台 `xpan/file?method=filemanager&opera=delete` 移入百度网盘回收站（可在网盘回收站恢复，非永久清空）。

## 四、核对层（最容易自欺的一层）

### 14. 目录列表有缓存，核对会骗你
- **现象**：用 `listall` 列父目录核对，显示"没搬"，其实早就搬好了
- **做法**：核对一律用 `multimedia?method=filemetas&fsids=[...]` 按 `fs_id` 查真实 `path`；判定"到位 / 还没动 / 落在别处"。

### 15. curl 的方括号
- **现象**：`fsids=[1,2,3]` 的请求返回空
- **原因**：curl 把 `[]` 当通配符
- **做法**：加 `-g`。

### 16. "没报错"不等于成功
- 移动接口可能返回 `errno:0` 但没有逐项 `info`；也可能 `errno:12`（部分失败）而逐项全是 0
- **做法**：判定成功只看**逐项 `info[].errno`**，最终以 `verify.mjs` 的**真实路径**为准。

## 五、工程习惯（避免返工）

- 全流程**只读步骤先跑**：扫描、地图、方案都不动数据，可以把方案反复改到满意再执行。
- 执行前**干跑**；执行中**每批核对**；执行后**权威核对**。
- 一切记录落盘：`迁移清单.json`（计划 + 回滚映射）、`apply-log.jsonl`（每步结果）、`核对报告.json`（权威判定）。
- 永不把 token、真实清单、运行产物提交进仓库（仓库自带 `.githooks/pre-commit` 隐私闸门）。
