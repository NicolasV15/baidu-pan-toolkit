<div align="center">
  <img src="docs/banner.png" alt="Baidu Pan Toolkit" width="100%">
  <h1>Baidu Pan Toolkit · 百度网盘工具箱</h1>
  <p><b>Tidy up a messy Baidu Netdisk (百度网盘) with a controllable pipeline.</b><br/>
  Official MCP is SSE-only and dropped <code>file_move</code> in the latest 22-tool release — here is a zero-dependency bridge, a 5-step organizing pipeline, an opt-in safe recycle-bin tool, and the pitfalls we actually hit.</p>

  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-3DA639?style=flat-square"></a>
  <img alt="Version" src="https://img.shields.io/badge/version-v2.0.0-2563EB?style=flat-square">
  <img alt="Node" src="https://img.shields.io/badge/Node-%E2%89%A518-339933?style=flat-square&logo=node.js&logoColor=white">
  <img alt="deps" src="https://img.shields.io/badge/dependencies-0-4F46E5?style=flat-square">
  <img alt="MCP" src="https://img.shields.io/badge/Baidu_MCP-22_tools-0EA5E9?style=flat-square">
  <img alt="safety" src="https://img.shields.io/badge/organize-never_deletes-10B981?style=flat-square">
</div>

> **Origin & Acknowledgements**: This project is evolved from [@kakayanjiahua-star/baidu-pan-organizer](https://github.com/kakayanjiahua-star/baidu-pan-organizer) (MIT License). Huge thanks to the original author for creating the pipeline architecture, SSE bridge, and field-tested pitfall list. As the upstream repository has been inactive while Baidu's official MCP evolved, this repository continues independent maintenance as **`baidu-pan-toolkit` (`v2.0.0`)**.
>
> 中文文档见 [README.md](README.md)（更详细，含完整踩坑清单与 22 工具对照表）

## Why

The latest official Baidu Netdisk MCP server ships **22 tools** (listing, doc/image/video listing, keyword & semantic search, upload/download, content create/get, sharelink operations, `make_dir`, `get_quota`, `user_info`), but:

| Problem | Reality | What this project does |
|---|---|---|
| SSE only | Many clients speak `stdio` only | **Zero-dependency `stdio ⇄ SSE` bridge** (`src/bridge.mjs`) |
| `file_move` removed in newer MCP | The 22-tool MCP dropped `file_move` / `file_copy` / `file_rename` / `delete` | **`apply.mjs`** calls `xpan/file?method=filemanager&opera=move` directly; optional **`trash.mjs`** moves confirmed items to the recoverable recycle bin |
| Huge disks are opaque | Hundreds of thousands of files — no big picture | **Scan → disk map → plan (your approval) → dry run → execute → verify by `fs_id`** |

## How it works

<img src="docs/architecture.png" alt="architecture" width="100%">

## Quick start

```bash
git clone https://github.com/NicolasV15/baidu-pan-toolkit.git
cd baidu-pan-toolkit            # Node >= 18, no npm install needed

echo 'BAIDU_PAN_TOKEN=your_token' > baidu-pan-mcp.env   # see README.md for OAuth token steps
node src/bridge.mjs --selftest                          # verify the bridge + 22 official MCP tools

node src/scan.mjs                                              # 1. scan (resumable)
node src/dedup.mjs && node src/check-fsid.mjs                  #    deduplicate & sanity check
node src/structure.mjs && node src/analyze.mjs                 # 2. disk map
cp configs/classify.config.example.json classify.config.json   # 3. your categories
node src/plan.mjs                                              #    → plan for your review
node src/apply.mjs                                             # 4. dry run
node src/apply.mjs --go --sync --batch 3 --gap 4000            #    execute via xpan/filemanager
node src/verify.mjs                                            # 5. verify by file id

# Optional: move explicitly confirmed empty dirs / duplicates to Baidu Pan recycle bin (recoverable)
node src/trash.mjs --list scan-out/trash-list.txt              # dry run
node src/trash.mjs --list scan-out/trash-list.txt --go         # execute
```

## Highlights from the pitfall list

- Official `/mcp` endpoint is **404**; only `/sse` works.
- The official local stdio build ships **one tool (upload)**, not the full 22-tool set.
- Newer official MCP (22 tools) **removed `file_move` / `file_copy` / `file_rename`** — `apply.mjs` now calls `xpan/file?method=filemanager&opera=move` directly.
- `xpan/file?method=listall` → `31064 not authorized`; use `xpan/multimedia?method=listall&path=/`.
- Pagination **returns duplicates**: 598,878 raw → 413,025 unique by `fs_id`.
- `mkdir rtype=1` silently creates `name_timestamp` junk folders → use `rtype=0`.
- `filemanager` move's `newname` is a **file name**, not a folder — mixing them renames your files.
- `async=1` returns no per-item result: **always `async=0`**.
- Directory listing is **cached**: verify with `filemetas` by `fs_id`, never trust "no error".
- Most files come back with an **obfuscated md5** — only 32-hex md5 counts as a confirmed duplicate.

Full list: [`docs/pitfalls.md`](docs/pitfalls.md) (Chinese).

## Safety

Organizing (`apply.mjs`) never deletes · metadata-only moves · `ondup=fail` (no silent renames) · every step logged to `apply-log.jsonl` (reversible) · dry run by default · opt-in `trash.mjs` is isolated, dry-run by default, moves to the recoverable recycle bin only, and hard-blocks `/` and `/apps` · token stays local and is git-ignored · a pre-commit privacy gate ships with the repo.

## Agent skill & Antigravity plugin

- **Antigravity**: Install this repo directly as a plugin (`agy plugin install .`) to bundle both the MCP bridge (`mcp_config.json`) and the agent skill (`skills/baidu-pan-organizer/SKILL.md`), then set `BAIDU_PAN_TOKEN` on the plugin page. Or merge [`configs/antigravity.mcp.json`](configs/antigravity.mcp.json) into `~/.gemini/config/mcp_config.json`.
- **Other clients**: Drop [`SKILL.md`](SKILL.md) into your skills folder (and merge the corresponding file in `configs/` for Cursor, Claude Desktop, or DSH) so the agent follows *scan → plan → your approval → dry run → execute → verify*.

## Acknowledgements

Based on and evolved from [kakayanjiahua-star/baidu-pan-organizer](https://github.com/kakayanjiahua-star/baidu-pan-organizer). Thank you to the original author for the MIT-licensed foundation.

## License

[MIT](LICENSE) · Not affiliated with Baidu; use of the open platform API is subject to its terms.
