#!/usr/bin/env node
/**
 * 跨客户端一键装配器（零依赖，Node >= 18）
 *
 * 自动检测本机已安装的 AI 工具，默认干跑预览，显式加 --go 才写入外部配置：
 *   - bin            安装全局 CLI 软链 ~/.local/bin/baidu-pan & baidu-pan-mcp
 *   - skills         安装跨端标准 Skill 软链 ~/.agents/skills/baidu-pan-organizer
 *   - codex          通过官方 `codex mcp add`（或备份写 config.toml）接入 OpenAI Codex CLI
 *   - claude-code    通过官方 `claude mcp add -s user` + ~/.claude/skills 接入 Claude Code
 *   - cursor         备份并无损合并 ~/.cursor/mcp.json
 *   - claude-desktop 备份并无损合并 Claude Desktop 的 claude_desktop_config.json
 *   - gemini-cli     通过 `gemini extensions install` 接入 Gemini CLI
 *   - antigravity    只读检测 ~/.gemini/config/plugins/baidu-pan 状态（绝不修改 config.json）
 *
 * 用法：
 *   node src/setup.mjs                                    # 干跑：检测本机工具并打印计划
 *   node src/setup.mjs --go                               # 为检测到的本机工具一键装配
 *   node src/setup.mjs --target codex,skills,bin --go     # 仅装配指定目标
 *   node src/setup.mjs --uninstall --target codex --go    # 干净卸载指定目标（保留 .env 凭据）
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { getGlobalEnvFile, resolveAuth } from "./lib/auth-store.mjs";
import { VERSION } from "./lib/format.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const BRIDGE_SCRIPT = path.join(REPO_ROOT, "src", "bridge.mjs");
const PAN_SCRIPT = path.join(REPO_ROOT, "src", "pan.mjs");
const SKILL_SRC = path.join(REPO_ROOT, "skills", "baidu-pan-organizer");

const ALL_TARGETS = ["bin", "skills", "codex", "claude-code", "cursor", "claude-desktop", "gemini-cli", "antigravity"];

function homeDir() {
  return process.env.HOME || os.homedir();
}

function commandExists(cmd) {
  const probe = process.platform === "win32" ? "where" : "which";
  const r = spawnSync(probe, [cmd], { stdio: "ignore" });
  return r.status === 0;
}

function getClaudeDesktopConfigPath() {
  const h = homeDir();
  if (process.platform === "darwin") {
    return path.join(h, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  }
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || path.join(h, "AppData", "Roaming");
    return path.join(appData, "Claude", "claude_desktop_config.json");
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(h, ".config");
  return path.join(xdg, "Claude", "claude_desktop_config.json");
}

function backupIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const bak = `${filePath}.bak.${stamp}`;
  fs.copyFileSync(filePath, bak);
  return bak;
}

function ensureSymlink(target, linkPath, { force = false, isDir = false } = {}) {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  try {
    const lst = fs.lstatSync(linkPath);
    if (lst.isSymbolicLink()) {
      const cur = fs.readlinkSync(linkPath);
      if (path.resolve(path.dirname(linkPath), cur) === path.resolve(target)) {
        return { status: "unchanged", linkPath, target };
      }
      if (!force) {
        return { status: "skipped", reason: `已存在软链指向 ${cur}（加 --force 可覆盖）`, linkPath };
      }
      fs.unlinkSync(linkPath);
    } else if (!force) {
      return { status: "skipped", reason: `目标路径已存在且非软链：${linkPath}（加 --force 覆盖）`, linkPath };
    } else {
      fs.rmSync(linkPath, { recursive: true, force: true });
    }
  } catch {
    // linkPath 不存在，直接创建
  }
  fs.symlinkSync(target, linkPath, isDir && process.platform === "win32" ? "junction" : undefined);
  return { status: "linked", linkPath, target };
}

function removeManagedSymlink(linkPath, expectedTarget) {
  try {
    const lst = fs.lstatSync(linkPath);
    if (!lst.isSymbolicLink()) {
      return { status: "skipped", reason: `非软链，已跳过不误删：${linkPath}` };
    }
    const cur = path.resolve(path.dirname(linkPath), fs.readlinkSync(linkPath));
    if (expectedTarget && cur !== path.resolve(expectedTarget)) {
      return { status: "skipped", reason: `软链指向其他目录（${cur}），已跳过` };
    }
    fs.unlinkSync(linkPath);
    return { status: "removed", linkPath };
  } catch {
    return { status: "absent", linkPath };
  }
}

function mergeMcpJson(filePath, serverName, entry, { force = false } = {}) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let obj = {};
  if (fs.existsSync(filePath)) {
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (raw) obj = JSON.parse(raw);
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new Error(`配置文件顶层不是 JSON 对象：${filePath}`);
  }
  if (!obj.mcpServers || typeof obj.mcpServers !== "object") obj.mcpServers = {};
  if (obj.mcpServers[serverName] && !force) {
    const same = JSON.stringify(obj.mcpServers[serverName]) === JSON.stringify(entry);
    if (same) return { status: "unchanged", filePath };
  }
  const backup = backupIfExists(filePath);
  obj.mcpServers[serverName] = entry;
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
  return { status: "updated", filePath, backup };
}

function removeFromMcpJson(filePath, serverName) {
  if (!fs.existsSync(filePath)) return { status: "absent", filePath };
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return { status: "absent", filePath };
  const obj = JSON.parse(raw);
  if (!obj?.mcpServers || !Object.hasOwn(obj.mcpServers, serverName)) {
    return { status: "absent", filePath };
  }
  const backup = backupIfExists(filePath);
  delete obj.mcpServers[serverName];
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
  return { status: "removed", filePath, backup };
}

function makeMcpServerEntry() {
  return {
    command: "node",
    args: [BRIDGE_SCRIPT],
  };
}

/** 探测本机所有 AI 客户端安装与已装配状态（严格只读） */
export function detectEnvironment() {
  const h = homeDir();
  const auth = resolveAuth();
  const localBinDir = path.join(h, ".local", "bin");
  const agentsSkillPath = path.join(h, ".agents", "skills", "baidu-pan-organizer");
  const codexDir = path.join(h, ".codex");
  const codexConfig = path.join(codexDir, "config.toml");
  const claudeDir = path.join(h, ".claude");
  const cursorDir = path.join(h, ".cursor");
  const cursorMcp = path.join(cursorDir, "mcp.json");
  const claudeDesktopConfig = getClaudeDesktopConfigPath();
  const geminiSettings = path.join(h, ".gemini", "settings.json");
  const agyPluginDir = path.join(h, ".gemini", "config", "plugins", "baidu-pan");

  const hasCodexCli = commandExists("codex");
  const hasClaudeCli = commandExists("claude");
  const hasGeminiCli = commandExists("gemini");
  const hasCursorCli = commandExists("cursor");
  const hasAgyCli = commandExists("agy");

  const codexConfigured =
    fs.existsSync(codexConfig) && /\[mcp_servers\.baidu-pan\]/.test(fs.readFileSync(codexConfig, "utf8"));
  const cursorConfigured = (() => {
    try {
      const j = JSON.parse(fs.readFileSync(cursorMcp, "utf8"));
      return Boolean(j?.mcpServers?.["baidu-pan"]);
    } catch {
      return false;
    }
  })();
  const claudeDesktopConfigured = (() => {
    try {
      const j = JSON.parse(fs.readFileSync(claudeDesktopConfig, "utf8"));
      return Boolean(j?.mcpServers?.["baidu-pan"]);
    } catch {
      return false;
    }
  })();

  return {
    repo_root: REPO_ROOT,
    auth: {
      configured: Boolean(auth.token),
      env_file: auth.envFile,
      global_env_file: getGlobalEnvFile(),
      auto_refresh: auth.canAutoRefresh,
    },
    targets: {
      bin: {
        detected: true,
        installed: fs.existsSync(path.join(localBinDir, "baidu-pan")),
        in_path: commandExists("baidu-pan"),
        dir: localBinDir,
      },
      skills: {
        detected: true,
        installed: fs.existsSync(agentsSkillPath),
        path: agentsSkillPath,
      },
      codex: {
        detected: hasCodexCli || fs.existsSync(codexDir),
        cli: hasCodexCli,
        configured: codexConfigured,
        config_path: codexConfig,
      },
      "claude-code": {
        detected: hasClaudeCli || fs.existsSync(claudeDir),
        cli: hasClaudeCli,
        skill_installed: fs.existsSync(path.join(claudeDir, "skills", "baidu-pan-organizer")),
        dir: claudeDir,
      },
      cursor: {
        detected: hasCursorCli || fs.existsSync(cursorDir),
        configured: cursorConfigured,
        config_path: cursorMcp,
      },
      "claude-desktop": {
        detected: fs.existsSync(path.dirname(claudeDesktopConfig)),
        configured: claudeDesktopConfigured,
        config_path: claudeDesktopConfig,
      },
      "gemini-cli": {
        detected: hasGeminiCli || fs.existsSync(geminiSettings),
        cli: hasGeminiCli,
        settings_path: geminiSettings,
      },
      antigravity: {
        detected: hasAgyCli || fs.existsSync(path.join(h, ".gemini", "config", "plugins")),
        installed: fs.existsSync(agyPluginDir),
        plugin_dir: agyPluginDir,
      },
    },
  };
}

function parseArgs(argv) {
  const o = {
    go: false,
    uninstall: false,
    force: false,
    json: false,
    targets: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--go") o.go = true;
    else if (a === "--uninstall") o.uninstall = true;
    else if (a === "--force") o.force = true;
    else if (a === "--json") o.json = true;
    else if (a === "--target" || a === "--targets") {
      o.targets = String(argv[++i] || "")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
    } else if (a === "-h" || a === "--help") {
      o.help = true;
    }
  }
  return o;
}

function printHelp() {
  console.log(
    [
      `baidu-pan-toolkit v${VERSION} — 跨客户端一键装配器（默认干跑）`,
      "",
      "用法：node src/setup.mjs [--target <列表>] [--go] [--uninstall] [--force] [--json]",
      "",
      "支持的目标（可用逗号组合）：",
      "  bin             在 ~/.local/bin/ 创建全局命令 baidu-pan 与 baidu-pan-mcp",
      "  skills          在 ~/.agents/skills/baidu-pan-organizer 安装跨端通用 Skill",
      "  codex           通过 codex mcp add（或 config.toml）注册 OpenAI Codex CLI",
      "  claude-code     通过 claude mcp add + ~/.claude/skills 接入 Claude Code",
      "  cursor          安全备份并合并 ~/.cursor/mcp.json",
      "  claude-desktop  安全备份并合并 claude_desktop_config.json",
      "  gemini-cli      调用 gemini extensions install 接入 Gemini CLI",
      "  antigravity     只读检测插件状态并输出同步指引（绝不修改 config.json）",
      "",
      "示例：",
      "  node src/setup.mjs                              # 检测本机工具并干跑预览",
      "  node src/setup.mjs --go                         # 为检测到的工具一键装配",
      "  node src/setup.mjs --target codex,skills,bin --go",
      "  node src/setup.mjs --uninstall --target codex --go",
    ].join("\n")
  );
}

function resolveSelectedTargets(env, explicitTargets) {
  if (explicitTargets && explicitTargets.length > 0) {
    for (const t of explicitTargets) {
      if (!ALL_TARGETS.includes(t)) {
        throw new Error(`未知目标：${t}（支持：${ALL_TARGETS.join(", ")}）`);
      }
    }
    return explicitTargets;
  }
  return ALL_TARGETS.filter((t) => env.targets[t]?.detected);
}

function applyCodexTomlFallback(configPath, { uninstall = false, force = false } = {}) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const existing = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
  const blockRe = /\n?# >>> baidu-pan-toolkit >>>[\s\S]*?# <<< baidu-pan-toolkit <<<\n?/g;

  if (uninstall) {
    if (!blockRe.test(existing)) return { status: "skipped", reason: "未找到托管配置段，请用 codex mcp remove baidu-pan" };
    const backup = backupIfExists(configPath);
    const next = existing.replace(blockRe, "\n").replace(/\n{3,}/g, "\n\n");
    fs.writeFileSync(configPath, next, "utf8");
    return { status: "removed", filePath: configPath, backup };
  }

  if (/\[mcp_servers\.baidu-pan\]/.test(existing) && !force) {
    return { status: "unchanged", filePath: configPath };
  }
  const backup = backupIfExists(configPath);
  const cleaned = existing.replace(blockRe, "\n").trimEnd();
  const block = [
    "# >>> baidu-pan-toolkit >>>",
    "[mcp_servers.baidu-pan]",
    'command = "node"',
    `args = [${JSON.stringify(BRIDGE_SCRIPT)}]`,
    "# <<< baidu-pan-toolkit <<<",
    "",
  ].join("\n");
  fs.writeFileSync(configPath, (cleaned ? cleaned + "\n\n" : "") + block, "utf8");
  return { status: "updated", filePath: configPath, backup };
}

export function runSetup(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    printHelp();
    return;
  }

  const env = detectEnvironment();
  const selected = resolveSelectedTargets(env, opts.targets);
  const h = homeDir();
  const actions = [];

  for (const t of selected) {
    if (t === "bin") {
      if (process.platform === "win32") {
        actions.push({
          target: "bin",
          plan: "Windows 请在仓库根目录执行 `npm link` 注册全局 baidu-pan 命令",
          run: () => ({ status: "manual", hint: "npm link" }),
        });
      } else {
        const binDir = path.join(h, ".local", "bin");
        const panLink = path.join(binDir, "baidu-pan");
        const mcpLink = path.join(binDir, "baidu-pan-mcp");
        actions.push({
          target: "bin",
          plan: opts.uninstall
            ? `移除软链 ${panLink} 与 ${mcpLink}`
            : `创建全局命令软链 ${panLink}、${mcpLink}`,
          run: () => {
            if (opts.uninstall) {
              return {
                pan: removeManagedSymlink(panLink, PAN_SCRIPT),
                mcp: removeManagedSymlink(mcpLink, BRIDGE_SCRIPT),
              };
            }
            try {
              fs.chmodSync(PAN_SCRIPT, 0o755);
              fs.chmodSync(BRIDGE_SCRIPT, 0o755);
            } catch {}
            return {
              pan: ensureSymlink(PAN_SCRIPT, panLink, { force: opts.force }),
              mcp: ensureSymlink(BRIDGE_SCRIPT, mcpLink, { force: opts.force }),
              path_tip: (process.env.PATH || "").split(path.delimiter).includes(binDir)
                ? null
                : `请将 ${binDir} 加入 PATH（例如：export PATH="$HOME/.local/bin:$PATH"）`,
            };
          },
        });
      }
    } else if (t === "skills") {
      const linkPath = path.join(h, ".agents", "skills", "baidu-pan-organizer");
      actions.push({
        target: "skills",
        plan: opts.uninstall ? `移除跨端 Skill 软链 ${linkPath}` : `安装跨端通用 Skill 软链 ${linkPath} -> ${SKILL_SRC}`,
        run: () =>
          opts.uninstall
            ? removeManagedSymlink(linkPath, SKILL_SRC)
            : ensureSymlink(SKILL_SRC, linkPath, { force: opts.force, isDir: true }),
      });
    } else if (t === "codex") {
      const cfg = env.targets.codex;
      actions.push({
        target: "codex",
        plan: opts.uninstall
          ? cfg.cli
            ? "执行 `codex mcp remove baidu-pan`"
            : `从 ${cfg.config_path} 移除托管的 [mcp_servers.baidu-pan]`
          : cfg.cli
            ? `执行 \`codex mcp add baidu-pan -- node ${BRIDGE_SCRIPT}\``
            : `备份并追加 [mcp_servers.baidu-pan] 到 ${cfg.config_path}`,
        run: () => {
          if (cfg.cli) {
            if (opts.uninstall) {
              const r = spawnSync("codex", ["mcp", "remove", "baidu-pan"], { encoding: "utf8" });
              return { status: r.status === 0 ? "removed" : "failed", stdout: r.stdout?.trim(), stderr: r.stderr?.trim() };
            }
            if (opts.force) {
              spawnSync("codex", ["mcp", "remove", "baidu-pan"], { stdio: "ignore" });
            } else if (cfg.configured) {
              return { status: "unchanged", hint: "已注册 baidu-pan（如需覆盖请加 --force）" };
            }
            const r = spawnSync("codex", ["mcp", "add", "baidu-pan", "--", "node", BRIDGE_SCRIPT], { encoding: "utf8" });
            return { status: r.status === 0 ? "configured" : "failed", stdout: r.stdout?.trim(), stderr: r.stderr?.trim() };
          }
          return applyCodexTomlFallback(cfg.config_path, { uninstall: opts.uninstall, force: opts.force });
        },
      });
    } else if (t === "claude-code") {
      const cfg = env.targets["claude-code"];
      const skillLink = path.join(cfg.dir, "skills", "baidu-pan-organizer");
      actions.push({
        target: "claude-code",
        plan: opts.uninstall
          ? `卸载 Claude Code MCP(baidu-pan) 并移除 Skill 软链 ${skillLink}`
          : `${cfg.cli ? "执行 `claude mcp add -s user baidu-pan -- node ...`" : "提示 claude mcp add 命令"} + 软链 Skill 到 ${skillLink}`,
        run: () => {
          const skillRes = opts.uninstall
            ? removeManagedSymlink(skillLink, SKILL_SRC)
            : ensureSymlink(SKILL_SRC, skillLink, { force: opts.force, isDir: true });
          if (!cfg.cli) {
            return {
              status: "partial",
              skill: skillRes,
              hint: `未检测到 claude 命令；请安装后运行：claude mcp add -s user baidu-pan -- node ${BRIDGE_SCRIPT}`,
            };
          }
          if (opts.uninstall) {
            const r = spawnSync("claude", ["mcp", "remove", "baidu-pan", "-s", "user"], { encoding: "utf8" });
            return { status: r.status === 0 ? "removed" : "failed", skill: skillRes, stderr: r.stderr?.trim() };
          }
          if (opts.force) spawnSync("claude", ["mcp", "remove", "baidu-pan", "-s", "user"], { stdio: "ignore" });
          const r = spawnSync("claude", ["mcp", "add", "-s", "user", "baidu-pan", "--", "node", BRIDGE_SCRIPT], { encoding: "utf8" });
          return { status: r.status === 0 ? "configured" : "failed", skill: skillRes, stderr: r.stderr?.trim() };
        },
      });
    } else if (t === "cursor") {
      const cfgPath = env.targets.cursor.config_path;
      actions.push({
        target: "cursor",
        plan: opts.uninstall
          ? `备份并从 ${cfgPath} 移除 mcpServers["baidu-pan"]`
          : `备份并无损合并 mcpServers["baidu-pan"] 到 ${cfgPath}`,
        run: () =>
          opts.uninstall
            ? removeFromMcpJson(cfgPath, "baidu-pan")
            : mergeMcpJson(cfgPath, "baidu-pan", makeMcpServerEntry(), { force: opts.force }),
      });
    } else if (t === "claude-desktop") {
      const cfgPath = env.targets["claude-desktop"].config_path;
      actions.push({
        target: "claude-desktop",
        plan: opts.uninstall
          ? `备份并从 ${cfgPath} 移除 mcpServers["baidu-pan"]`
          : `备份并无损合并 mcpServers["baidu-pan"] 到 ${cfgPath}`,
        run: () =>
          opts.uninstall
            ? removeFromMcpJson(cfgPath, "baidu-pan")
            : mergeMcpJson(cfgPath, "baidu-pan", makeMcpServerEntry(), { force: opts.force }),
      });
    } else if (t === "gemini-cli") {
      const cfg = env.targets["gemini-cli"];
      actions.push({
        target: "gemini-cli",
        plan: opts.uninstall
          ? "提示执行 `gemini extensions uninstall baidu-pan-toolkit`"
          : cfg.cli
            ? `执行 \`gemini extensions install ${REPO_ROOT}\``
            : `未检测到 gemini 命令，请后续执行：gemini extensions install ${REPO_ROOT}`,
        run: () => {
          if (!cfg.cli || opts.uninstall) {
            return {
              status: "manual",
              hint: opts.uninstall
                ? "gemini extensions uninstall baidu-pan-toolkit"
                : `gemini extensions install ${REPO_ROOT}`,
            };
          }
          const r = spawnSync("gemini", ["extensions", "install", REPO_ROOT], { encoding: "utf8" });
          return { status: r.status === 0 ? "configured" : "failed", stdout: r.stdout?.trim(), stderr: r.stderr?.trim() };
        },
      });
    } else if (t === "antigravity") {
      const cfg = env.targets.antigravity;
      actions.push({
        target: "antigravity",
        plan: cfg.installed
          ? `已检测到插件目录 ${cfg.plugin_dir}（只读检测，请用 git pull 或 agy plugin install . 更新）`
          : "请在仓库根目录执行 `agy plugin install .` 安装 Antigravity 插件",
        run: () => ({
          status: "readonly",
          installed: cfg.installed,
          plugin_dir: cfg.plugin_dir,
          hint: cfg.installed
            ? `git -C ${cfg.plugin_dir} pull --ff-only`
            : `agy plugin install ${REPO_ROOT}`,
        }),
      });
    }
  }

  if (!opts.go) {
    const preview = {
      dry_run: true,
      mode: opts.uninstall ? "uninstall" : "install",
      auth: env.auth,
      detected: env.targets,
      planned_actions: actions.map((a) => ({ target: a.target, plan: a.plan })),
      next_step: `确认无误后执行：node src/setup.mjs${opts.uninstall ? " --uninstall" : ""}${opts.targets ? ` --target ${opts.targets.join(",")}` : ""} --go`,
    };
    if (opts.json) {
      process.stdout.write(JSON.stringify({ code: 0, data: preview }, null, 2) + "\n");
    } else {
      console.log(`baidu-pan-toolkit v${VERSION} 跨客户端装配预览（干跑，未修改任何配置）\n`);
      console.log(`共享凭据状态：${env.auth.configured ? `✅ 已配置（${env.auth.env_file}）` : `未登录（登录后将自动保存至 ${env.auth.global_env_file}，全客户端共享）`}\n`);
      console.log("待执行动作：");
      for (const a of actions) console.log(`  - [${a.target}] ${a.plan}`);
      console.log(`\n${preview.next_step}`);
    }
    return preview;
  }

  const results = [];
  for (const a of actions) {
    try {
      results.push({ target: a.target, result: a.run() });
    } catch (err) {
      results.push({ target: a.target, error: err.message });
    }
  }

  const out = { dry_run: false, mode: opts.uninstall ? "uninstall" : "install", results };
  if (opts.json) {
    process.stdout.write(JSON.stringify({ code: 0, data: out }, null, 2) + "\n");
  } else {
    console.log(`✅ 跨客户端${opts.uninstall ? "卸载" : "装配"}完成：`);
    for (const r of results) {
      if (r.error) console.log(`  ❌ [${r.target}] ${r.error}`);
      else console.log(`  ✅ [${r.target}] ${JSON.stringify(r.result)}`);
    }
  }
  return out;
}

const isDirect = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isDirect) {
  try {
    runSetup(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`[setup] 错误：${err.message}\n`);
    process.exit(1);
  }
}
