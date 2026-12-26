<div align="center">
  <img src="docs/banner.png" alt="Baidu Pan Toolkit" width="100%">
  <h1>Baidu Pan Toolkit · 百度网盘工具箱</h1>
  <p><b>One unified Skill + zero-dependency full-disk CLI + enhanced 26-tool MCP gateway + controllable 5-step organizing pipeline.</b><br/>
  100% feature-parity with and surpassing the official <code>bdpan</code> CLI — works across your entire root <code>/</code> (not locked inside <code>/apps/bdpan/</code>), runs natively on macOS / Linux / Windows, with 4-mode OAuth login and an opt-in recoverable recycle-bin tool.</p>

  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-3DA639?style=flat-square"></a>
  <img alt="Version" src="https://img.shields.io/badge/version-v3.0.0-2563EB?style=flat-square">
  <img alt="Node" src="https://img.shields.io/badge/Node-%E2%89%A518-339933?style=flat-square&logo=node.js&logoColor=white">
  <img alt="deps" src="https://img.shields.io/badge/dependencies-0-4F46E5?style=flat-square">
  <img alt="MCP" src="https://img.shields.io/badge/Enhanced_MCP-26_tools-0EA5E9?style=flat-square">
  <img alt="safety" src="https://img.shields.io/badge/organize-never_deletes-10B981?style=flat-square">
</div>

> **Origin & Acknowledgements**: Evolved from [@kakayanjiahua-star/baidu-pan-organizer](https://github.com/kakayanjiahua-star/baidu-pan-organizer) (MIT License). Independently maintained as **`baidu-pan-toolkit` (`v3.0.0`)**.
>
> 中文完整文档见 [README.md](README.md).

## Why v3.0.0

Official Baidu Netdisk tools are split across two limited offerings:
- **Official remote SSE MCP (22 tools)**: SSE-only, dropped `file_move`/`file_copy`/`file_rename`, and turned `file_upload`/`file_download`/`file_sharelink_download` into text prompt stubs asking the agent to install an external closed-source CLI.
- **Official `bdpan` CLI**: Closed-source binary sandboxed strictly to `/apps/bdpan/` (cannot manage existing files) and lacks native Windows support.

**`baidu-pan-toolkit v3.0.0` unifies everything in zero-dependency Node.js (>= 18) across your entire disk `/`:**
- **Enhanced MCP Gateway (`src/bridge.mjs`)**: Passes through all 19 real cloud tools (directory/media listing, keyword/semantic/content/OCR search, PDF/Office content parsing, sharelinks, quota) AND natively implements 7 full-disk local tools (`file_upload`, `file_download`, `file_sharelink_download`, `file_move`, `file_copy`, `file_rename`, `file_read_text`) — **26 working tools** (pass `--passthrough` for raw mode). Never exposes delete in MCP.
- **Unified Full-Disk CLI (`src/pan.mjs`)**: `auth`, `whoami`, `quota`, `vip`, `ls`, `meta`, `search` (keyword/semantic/OCR/card/video/audio), `search-content`, `get-content --wait` (sync text + async PDF/Office), `read-text`, `upload` (<=4MB single / >4MB 4MB-sliced + rapid upload + folders), `download` (`.part` atomic + `Range` resume + sharelink download), `share`, `share-ls`, `transfer`, `mkdir`, `mv`, `cp`, `rename`, `trash`, and `memory` (universal workspace backup & safe restore).
- **4-Mode OAuth Login (`src/auth.mjs`)**: Official trial dynamic `client_id` + automatic clipboard capture (`login`), direct token/URL entry (`set-token`), local `127.0.0.1` callback server (`--mode callback`), and Device Code QR/link auto-polling with `refresh_token` auto-renewal (`--mode device`).
- **Controllable 5-Step Organizing Pipeline**: `scan` → `dedup` & `check-fsid` → `structure` & `analyze` → `plan` (human review) → `apply` (dry-run / sync move / reversible log) → `verify` (authoritative `filemetas` check) + opt-in `trash.mjs`.

## Quick start

```bash
git clone https://github.com/NicolasV15/baidu-pan-toolkit.git
cd baidu-pan-toolkit            # Node >= 18, zero npm dependencies

# 1. One-step OAuth login (auto-fetches latest trial client_id, opens browser, auto-captures from clipboard)
node src/pan.mjs auth login
node src/pan.mjs auth status
node src/bridge.mjs --selftest  # verifies enhanced 26-tool MCP gateway

# 2. Everyday full-disk operations
node src/pan.mjs ls /
node src/pan.mjs upload ./report.pdf /Work/report.pdf
node src/pan.mjs download /Work/report.pdf ~/Downloads/report.pdf
node src/pan.mjs get-content /Work/report.pdf --page-start 1 --page-end 3 --wait
node src/pan.mjs search-content "quarterly review" --dir /

# 3. Large-disk organizing pipeline
node src/scan.mjs
node src/dedup.mjs && node src/check-fsid.mjs
node src/structure.mjs && node src/analyze.mjs
cp configs/classify.config.example.json classify.config.json
node src/plan.mjs
node src/apply.mjs                                       # dry run
node src/apply.mjs --go --sync --batch 3 --gap 4000      # execute
node src/verify.mjs                                      # verify by fs_id
```

## Safety

`apply.mjs` and the MCP gateway never delete files · `ondup=fail` by default · downloads refuse overwriting existing local files unless `--overwrite` · `trash.mjs` is isolated, dry-run by default, moves to the recoverable recycle bin only, and hard-blocks `/` and `/apps` · `baidu-pan-mcp.env` is written with `0600` permissions, git-ignored, and guarded by `.githooks/pre-commit`.

## License

[MIT](LICENSE) · Not affiliated with Baidu; use of the open platform API is subject to its terms.
