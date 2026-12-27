<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-en-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/hero-en-light.svg">
  <img alt="Baidu Pan Toolkit v3.0.2: unified full-disk CLI, 28-tool enhanced MCP gateway (26 ops + 2 auth), 4-mode OAuth login, and controllable 5-step organizing pipeline" src="docs/assets/hero-en-light.svg" width="1200" height="400">
</picture>

<br/>

<h1>Baidu Pan Toolkit</h1>

<p>
  <strong>One Unified Skill · Zero-Dependency Full-Disk CLI · 28-Tool Enhanced MCP Gateway (26 Ops + 2 Auth) · 5-Step Organizing Pipeline</strong><br/>
  Break out of the official <code>/apps/bdpan/</code> sandbox to manage your entire root <code>/</code> natively across macOS, Linux, and Windows.
</p>

<p>
  <a href="https://github.com/NicolasV15/baidu-pan-toolkit/releases"><img alt="Version v3.0.2" src="https://img.shields.io/badge/version-v3.0.2-2563EB?style=flat-square"></a>
  <img alt="Node 18+" src="https://img.shields.io/badge/Node-%E2%89%A518-059669?style=flat-square&logo=node.js&logoColor=white">
  <img alt="Zero dependencies" src="https://img.shields.io/badge/dependencies-0-4F46E5?style=flat-square">
  <img alt="Enhanced MCP 28 tools" src="https://img.shields.io/badge/MCP_Gateway-28_tools-0284C7?style=flat-square">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-10B981?style=flat-square"></a>
</p>

<p>
  <a href="README.md">中文</a> · <strong>English</strong>
  &nbsp;|&nbsp;
  <a href="#quick-start">Quick Start</a> ·
  <a href="#2-ai-client-setup-multi-client-ready">AI Clients</a> ·
  <a href="#full-disk-cli">CLI</a> ·
  <a href="#enhanced-mcp-gateway-architecture">MCP Architecture</a> ·
  <a href="#large-disk-governance-5-step-pipeline">5-Step Pipeline</a> ·
  <a href="#safety--guardrails">Safety</a>
</p>

</div>

---

## Why `baidu-pan-toolkit`

Official Baidu Netdisk tooling is split between a closed-source CLI locked to `/apps/bdpan/` (no native Windows support) and a remote SSE-only MCP server (no stdio, dropped `file_move` / `file_copy` / `file_rename`, and turned upload/download into text stubs prompting CLI installation). **`baidu-pan-toolkit v3.0.2`** unifies everything into one zero-dependency Node.js core managing your entire root `/` with a single token.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/comparison-en-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/comparison-en-light.svg">
  <img alt="Comparison between official sandboxed bdpan CLI plus remote SSE MCP stubs and baidu-pan-toolkit v3.0.2 unified full-disk control" src="docs/assets/comparison-en-light.svg" width="1200" height="500">
</picture>

<details>
<summary><strong>Expand feature comparison table (accessible text equivalent)</strong></summary>

| Dimension | Official `bdpan` CLI / Remote MCP | `baidu-pan-toolkit` v3.0.2 |
|---|---|---|
| **Scope** | `/apps/bdpan/` sandbox only | **Entire root `/`** (legacy directories + daily files) |
| **Native Transfer & Sharelinks** | Closed-source Go binary (no native Windows); MCP uses prompt stubs | **Zero-dep Node native**: ≤4MB single / >4MB 4MB-sliced + rapid upload, `.part` atomic write + `Range` resume, folders & sharelink direct download |
| **Search & Content Reading** | CLI locked to sandbox; no sync text reader | **Full-disk `/`** keyword / semantic / **doc full-text** / **image OCR** / media search; async PDF/Office parsing (`--wait`) + **sync TXT/MD/code read** |
| **Move / Copy / Rename** | Removed from official remote MCP | **Full-disk `xpan/filemanager`** sync ops (`async=0`, `ondup=fail`, hard-protects `/` & `/apps`) in both MCP & CLI |
| **AI Client Integration (MCP)** | Remote SSE-only; missing local full-disk tools | **Enhanced stdio MCP gateway (28 tools: 26 ops + 2 auth)**: 19 official cloud + 7 local file + 2 OAuth hot-reload tools, zero delete tools; `--passthrough` raw mode available |
| **Agent Memory Backup** | 4 Claw variants only, locked to `/apps/bdpan/` | `pan memory` supports Claw **and any local workspace folder** + any cloud path + automatic local snapshot before restore |
| **Large-Disk Governance** | None | **Controllable 5-step pipeline** (`scan` → `dedup` → `analyze` → human `plan` → sync `apply` → `fs_id` `verify`) + **isolated `trash.mjs`** |

</details>

---

## Quick Start

Requires **Node.js >= 18** with zero npm dependencies (`npm install` is not needed):

```bash
git clone https://github.com/NicolasV15/baidu-pan-toolkit.git
cd baidu-pan-toolkit
node --version
```

### 1. One-Step OAuth Login

Recommended zero-friction flow: fetches the latest official trial `client_id`, opens your browser, and automatically captures the callback URL from your clipboard once you authorize and copy the address bar (`⌘L` → `⌘C` on macOS, `Ctrl+L` → `Ctrl+C` on Windows), saving verified credentials to `baidu-pan-mcp.env` with `0600` permissions:

```bash
node src/pan.mjs auth login    # Recommended: dynamic official client_id + clipboard capture
node src/pan.mjs auth status   # Check account, VIP tier, quota & token expiration
```

<details>
<summary><strong>View all 3 additional OAuth modes (direct token / localhost callback / Device Code auto-refresh)</strong></summary>

```bash
# Mode B: Paste an existing access_token or full callback URL directly
node src/pan.mjs auth set-token "<access_token_or_callback_url>"

# Mode C: Custom app local 127.0.0.1 callback server (zero copy-paste; client_secret optional)
# Register http://127.0.0.1:18923/callback as redirect URI in your Baidu Open Platform app (customizable via --port)
node src/pan.mjs auth login --mode callback --client-id <AppKey> [--client-secret <SecretKey>]

# Mode D: Enterprise Device Code QR/link polling + automatic refresh_token renewal
node src/pan.mjs auth login --mode device --client-id <AppKey> --client-secret <SecretKey>
```

</details>

> [!TIP]
> If an HTTPS MITM proxy (such as Surge or Charles on macOS) causes Node to throw `SELF_SIGNED_CERT_IN_CHAIN`, prefix commands with `NODE_OPTIONS=--use-system-ca` (Node 22+) or bypass `*.baidu.com` in your proxy rules.

### 2. AI Client Setup (Multi-Client Ready)

**Option A: One-command auto-setup (recommended, dry-run by default)**

```bash
node src/setup.mjs                                    # Detect installed AI tools & preview plan
node src/setup.mjs --go                               # Configure detected tools + global `baidu-pan` CLI + shared Skill
node src/setup.mjs --target codex,skills,bin --go     # Or target specific tools (--uninstall supported)
```

**Option B: Native per-client installation**

| Client | Setup |
|---|---|
| **Antigravity** | Run `agy plugin install .` in the repo root (**zero-config enablement — no manual token prompt**; authorize via `auth_login` in chat or `baidu-pan auth login` with hot-reload) |
| **OpenAI Codex CLI** | `codex mcp add baidu-pan -- node /ABS/PATH/src/bridge.mjs` (or see [`configs/codex.config.toml`](configs/codex.config.toml)) + link skill to `~/.agents/skills/baidu-pan-organizer` |
| **Claude Code** | Native plugin marketplace: `/plugin marketplace add https://github.com/NicolasV15/baidu-pan-toolkit` → `claude plugin install baidu-pan@baidu-pan-toolkit`; or `claude mcp add -s user baidu-pan -- node /ABS/PATH/src/bridge.mjs` |
| **Gemini CLI** | Native extension (MCP + Skill): `gemini extensions install https://github.com/NicolasV15/baidu-pan-toolkit` |
| **Cursor / Claude Desktop** | Merge [`configs/mcp.example.json`](configs/mcp.example.json) into `~/.cursor/mcp.json` / `claude_desktop_config.json` + link skill to `~/.agents/skills/` |
| **Other (DSH, etc.)** | Expand the disclosure below |

> [!NOTE]
> **Zero-Config Shared Credentials**: [`mcp_config.json`](mcp_config.json), [`.mcp.json`](.mcp.json), [`gemini-extension.json`](gemini-extension.json), and Codex configs require no manual token env vars. Credentials default to `~/.config/baidu-pan-toolkit/baidu-pan-mcp.env` (`0600`, while remaining 100% backward-compatible with local `baidu-pan-mcp.env`) — **sign in once via any client or `baidu-pan auth login`, and every AI tool shares the live session** (including enterprise `refresh_token` auto-renewal).

<details>
<summary><strong>DSH / DeepSeek Harness configuration</strong></summary>

Merge [`configs/dsh.cordis.patch.yml`](configs/dsh.cordis.patch.yml) into `cordis.patch.yml` and place [`SKILL.md`](SKILL.md) in `$DSH_HOME/skills/`.

</details>

### 3. Verify the Enhanced MCP Gateway

```bash
node src/bridge.mjs --selftest                # Enhanced mode: 19 cloud SSE + 7 local file + 2 auth = 28 tools
node src/bridge.mjs --selftest --passthrough  # Upstream 22-tool passthrough (still keeps make_dir path-encoding guard)
```

---

## Full-Disk CLI

`src/pan.mjs` reaches full feature parity with and surpasses the official `bdpan` CLI across root `/`. Every subcommand except `trash` (delegated to `src/trash.mjs`) supports `--json` output. Most frequent daily commands:

```bash
node src/pan.mjs ls /                                                          # List root directory with direct cloud links
node src/pan.mjs search "invoice"                                              # Full-disk search (also --semantic / --ocr)
node src/pan.mjs search-content "quarterly review" --dir /                     # Full-disk document content & vector search
node src/pan.mjs read-text /Notes/README.md                                    # Sync read for TXT / MD / code files
node src/pan.mjs get-content /Docs/report.pdf --page-start 1 --page-end 3 --wait  # Parse PDF / Office & wait for full text
node src/pan.mjs upload ./report.pdf /Work/report.pdf                          # Sliced + rapid upload (supports folders)
node src/pan.mjs download /Work/report.pdf ~/Downloads/report.pdf              # Resumable download (also sharelink URLs)
node src/pan.mjs mv /Inbox/a.pdf /Work/2026/Q4                                 # Sync move (async=0, ondup=fail)
```

<details>
<summary><strong>Expand complete CLI cheatsheet (Account / Search / Transfer / Share / File Ops / Agent Memory)</strong></summary>

```bash
# Account, quota & VIP
node src/pan.mjs whoami
node src/pan.mjs quota --check-file ./large.zip     # Compare local file size against remaining quota
node src/pan.mjs vip                                # Official mobile & desktop VIP checkout URLs

# Browse & search across root /
node src/pan.mjs ls / --order time --desc
node src/pan.mjs meta /Work/report.pdf
node src/pan.mjs search "sunset beach photo" --semantic
node src/pan.mjs search "receipt" --ocr              # Supports --ocr / --card / --video / --audio
node src/pan.mjs search-content "quarterly review" --dir /

# Transfer & sharelink download (transfers via remote SSE into -t first, retaining a cloud copy, then downloads locally)
node src/pan.mjs upload ./project-dir /Backups/project-dir
node src/pan.mjs download "https://pan.baidu.com/s/1xxxx?pwd=abcd" ~/Downloads/share-out -t /Shares/Incoming

# Share, inspect share folders & transfer to root /
node src/pan.mjs share /Work/report.pdf --period 7 --pwd 8888
node src/pan.mjs share-ls "https://pan.baidu.com/s/1xxxx" -p abcd
node src/pan.mjs transfer "https://pan.baidu.com/s/1xxxx" /Archive/Incoming -p abcd --wait

# File management & opt-in recycle bin
node src/pan.mjs mkdir /Work/2026/Q4
node src/pan.mjs cp /Templates/contract.docx /Work/2026/Q4 --newname signed.docx
node src/pan.mjs rename /Work/2026/Q4/a.pdf final.pdf
node src/pan.mjs trash --path /Temp/drafts           # Dry-run by default; add --go to move to recycle bin

# Universal Agent memory / workspace cloud backup & safe restore
node src/pan.mjs memory backup --dir ~/.openclaw/workspace
node src/pan.mjs memory list   --dir ~/.openclaw/workspace
node src/pan.mjs memory restore 2026-12-26 --dir ~/.openclaw/workspace --go
```

</details>

---

## Enhanced MCP Gateway Architecture

`src/bridge.mjs` and `src/pan.mjs` share the same zero-dependency core (`src/lib/*`): proxying all 19 real official cloud tools over stdio ⇄ SSE, natively handling 7 full-disk file tools over Baidu OpenAPI REST (replacing the 3 prompt stubs and restoring move/copy/rename plus sync text reading; exception: `file_sharelink_download` first transfers via remote SSE into your cloud, retaining a copy, before downloading locally), and providing 2 always-on zero-config OAuth tools (`auth_status`, `auth_login`) — **28 working tools (26 ops + 2 auth)** in total.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-en-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/architecture-en-light.svg">
  <img alt="Enhanced MCP gateway and dual-channel architecture routing 19 official remote SSE tools and 9 local native tools (7 full-disk file + 2 OAuth)" src="docs/assets/architecture-en-light.svg" width="1200" height="540">
</picture>

> [!IMPORTANT]
> **Zero-Delete MCP Invariant**: The MCP gateway never exposes or invokes any delete tool (enforced across both `tools/list` and `tools/call`). Recycle-bin cleanup is isolated exclusively to `src/trash.mjs` (dry-run by default, requires `--go`, and hard-blocks `/` and `/apps`).

<details>
<summary><strong>Expand complete 28-tool MCP matrix (26 ops + 2 auth)</strong></summary>

| Category | Tools | Execution Channel |
|---|---|---|
| **Zero-Config Auth (2)** | **`auth_status`**, **`auth_login`** (prefer local `baidu-pan auth login` + `auth_status` hot-reload; chat fallback optional) | **Local always-on** |
| **Browse & Search (7)** | `file_list`, `file_doc_list`, `file_image_list`, `file_video_list`, `file_meta`, `file_keyword_search`, `file_semantics_search` (content / OCR / card / media) | Official remote SSE passthrough |
| **Document Content (3)** | `file_content_create`, `file_content_get` (async PDF/Office) + **`file_read_text`** (sync TXT/MD/code) | Remote passthrough + **Local native** |
| **Full-Disk Transfer (5)** | **`file_upload`**, **`file_download`**, **`file_sharelink_download`** (transfers via remote SSE into cloud first, retaining a copy, then downloads locally) + `file_upload_by_content`, `file_upload_by_url` | **Local native (SSE+local for sharelink)** + Remote passthrough |
| **File Management (4)** | `make_dir` + **`file_move`**, **`file_copy`**, **`file_rename`** | Remote passthrough + **Local native** (sync / `ondup=fail`) |
| **Share & Transfer (5)** | `file_sharelink_set`, `file_sharelink_list`, `file_sharelink_verify`, `file_sharelink_transfer`, `file_sharelink_taskquery` | Official remote SSE passthrough |
| **Account & Quota (2)** | `get_quota`, `user_info` | Official remote SSE passthrough |

</details>

---

## Large-Disk Governance: 5-Step Pipeline

Battle-tested on **413,000+ entries / 9.7 TB**: every stage is an independent, resumable script that enforces human review before execution and authoritative `fs_id` verification afterward.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pipeline-en-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/pipeline-en-light.svg">
  <img alt="Controllable 5-step organizing pipeline: scan and dedup, disk map, human plan approval, dry-run and sync apply, fs_id verification, plus isolated opt-in trash.mjs" src="docs/assets/pipeline-en-light.svg" width="1200" height="470">
</picture>

```bash
# 1. Resumable full-disk scan + fs_id deduplication & consistency check
node src/scan.mjs && node src/dedup.mjs && node src/check-fsid.mjs

# 2. Generate top-level folder tree and full disk map (explicitly using the deduplicated manifest)
node src/structure.mjs && node src/analyze.mjs --in scan-out/文件清单.去重.jsonl

# 3. Initialize classification rules (without overwriting an existing file) and generate the plan
[ -f classify.config.json ] || cp configs/classify.config.example.json classify.config.json
node src/plan.mjs

# 4a. Dry-run preview — review scan-out/归类方案.md and full CSV (scan-out/迁移清单.csv) before executing
# Note: apply.mjs and verify.mjs exclusively consume plan.moves; unresolved `?` items are skipped
node src/apply.mjs
```

After reviewing and approving the plan and full move CSV, run the actual move and verification separately:

```bash
# 4b. Batched synchronous move with full audit log (apply-log.jsonl)
node src/apply.mjs --go --sync --batch 3 --gap 4000

# 5. Authoritative verification by fs_id: placed / unmoved / drifted
node src/verify.mjs
```

> [!WARNING]
> **Optional Step 06 (Isolated Safe Recycle Bin)**: Only for verified empty folders or confirmed duplicates. Dry-run by default; add `--go` to move items to Baidu Pan's recoverable recycle bin:
> ```bash
> node src/trash.mjs --list scan-out/trash-list.txt       # Dry-run preview
> node src/trash.mjs --list scan-out/trash-list.txt --go  # Move to recoverable recycle bin
> ```

---

## Safety & Guardrails

| Safeguard | Mechanism |
|---|---|
| **Never Deletes in Core Flow** | `apply.mjs` and `bridge.mjs` expose zero delete APIs — organizing moves paths only without touching file bytes |
| **Isolated Recoverable Trash** | `trash.mjs` is decoupled from the pipeline, dry-run by default, requires `--go`, moves to recoverable recycle bin only, and hard-blocks `/` and `/apps` |
| **Collision & Rollback Safety** | Move/copy/rename/upload default to `ondup=fail`; downloads refuse overwriting local files unless `--overwrite`; `apply.mjs` batch migrations log every move to `apply-log.jsonl` (everyday `pan mv` does not write a migration log) |
| **Credential & Privacy Gate** | `baidu-pan-mcp.env` is written with `0600` permissions and git-ignored; run `git config core.hooksPath .githooks` once after cloning to activate [`.githooks/pre-commit`](.githooks/pre-commit) |
| **Field-Tested Pitfalls** | Real-world API quirks from 413k entries / 9.7 TB, OAuth, and MCP protocol limits are documented in [`docs/pitfalls.md`](docs/pitfalls.md) |

<details>
<summary><strong>Expand repository structure</strong></summary>

```text
baidu-pan-toolkit/
├── src/
│   ├── pan.mjs            # Unified full-disk CLI (surpasses official bdpan)
│   ├── auth.mjs           # 4-mode OAuth login & health-check CLI
│   ├── bridge.mjs         # Enhanced MCP gateway (19 cloud SSE + 7 local native tools)
│   ├── lib/
│   │   ├── auth-store.mjs # Shared 0600 .env store / OAuth auto-refresh / cloud links
│   │   ├── format.mjs     # Shared version, VIP/bytes/time formatters & strict bool flags
│   │   ├── openapi.mjs    # Baidu OpenAPI REST wrapper, shared mv/cp/rn & path guardrails
│   │   ├── mcp-client.mjs # Shared SSE frame parser, error assertions & remote client
│   │   ├── transfer.mjs   # Native sliced rapid upload, source-bound resume & text reader
│   │   └── memory.mjs     # Universal workspace backup & snapshot-guarded restore
│   ├── scan.mjs           # Resumable full-disk scanner with backoff
│   ├── dedup.mjs          # Manifest deduplication by fs_id
│   ├── check-fsid.mjs     # Multi-path fs_id consistency audit
│   ├── structure.mjs      # Top-2 level folder overview
│   ├── analyze.mjs        # Disk map (file types / largest files / MD5 duplicates)
│   ├── plan.mjs           # Rule-driven classification planner
│   ├── apply.mjs          # Move executor (dry-run / batched sync / JSONL log)
│   ├── verify.mjs         # Authoritative post-move verification by fs_id
│   └── trash.mjs          # Isolated recoverable recycle-bin tool
├── configs/               # Unified MCP template (mcp.example.json), DSH patch & rules example
├── docs/
│   ├── assets/            # 16 bilingual light/dark adaptive pure vector SVGs
│   └── pitfalls.md        # Field-tested API & large-disk pitfalls guide
├── plugin.json            # Antigravity plugin manifest (MCP + unified Skill)
├── mcp_config.json        # Bundled Antigravity MCP config
├── skills/                # Bundled Antigravity Skill
└── SKILL.md               # Unified Agent operating guide
```

</details>

---

## Acknowledgements & License

- **Origin**: Evolved from [@kakayanjiahua-star/baidu-pan-organizer](https://github.com/kakayanjiahua-star/baidu-pan-organizer) (MIT License), with sincere thanks to the original author for pioneering the organizing pipeline, stdio-SSE bridge, and field-tested pitfalls documentation. Independently maintained as `baidu-pan-toolkit`; see [GitHub Releases](https://github.com/NicolasV15/baidu-pan-toolkit/releases) for version history.
- **License**: [MIT License](LICENSE) · Not affiliated with Baidu; use of the Baidu Netdisk Open Platform API is subject to its terms of service.
