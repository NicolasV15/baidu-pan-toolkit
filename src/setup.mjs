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
import { VERSION, isDirectEntry } from "./lib/format.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const BRIDGE_SCRIPT = path.join(REPO_ROOT, "src", "bridge.mjs");
const PAN_SCRIPT = path.join(REPO_ROOT, "src", "pan.mjs");
const SKILL_SRC = path.join(REPO_ROOT, "skills", "baidu-pan-organizer");

const ALL_TARGETS = ["bin", "skills", "codex", "claude-code", "cursor", "claude-desktop", "gemini-cli", "antigravity"];

function homeDir() {
  return process.env.HOME || os.homedir();
}

function resolveCommand(cmd) {
  const probe = process.platform === "win32" ? "where" : "which";
  const r = spawnSync(probe, [cmd], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 });
  if (r.status !== 0 || !r.stdout) return null;
  const first = r.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean);
  return first || null;
}

function commandExists(cmd) {
  return Boolean(resolveCommand(cmd));
}

/** 统一跨平台执行外部 CLI（支持 Windows .cmd/.bat 包装器、限时与非交互 stdin 关闭） */
function runCli(cmd, args, { timeout = 20_000 } = {}) {
  let execPath = cmd;
  let useShell = false;
  if (process.platform === "win32") {
    const resolved = resolveCommand(cmd);
    if (!resolved) {
      return { ok: false, status: null, stdout: "", stderr: "", error: `未找到命令：${cmd}` };
    }
    execPath = resolved;
    useShell = /\.(cmd|bat)$/i.test(resolved);
  }
  const r = spawnSync(execPath, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
    shell: useShell,
  });
  const errMsg = r.error
    ? r.error.code === "ETIMEDOUT"
      ? `命令执行超时（>${Math.round(timeout / 1000)}s，可能需要交互确认）`
      : r.error.message
    : null;
  return {
    ok: !r.error && r.status === 0,
    status: r.status,
    stdout: (r.stdout || "").trim(),
    stderr: (r.stderr || "").trim(),
    error: errMsg,
  };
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

function getFileModeOrDefault(filePath, fallbackMode = 0o600) {
  try {
    return fs.statSync(filePath).mode & 0o777;
  } catch {
    return fallbackMode;
  }
}

function writeAtomicPreservingMode(filePath, content, fallbackMode = 0o600) {
  const mode = getFileModeOrDefault(filePath, fallbackMode);
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, content, { encoding: "utf8", mode });
  try {
    fs.chmodSync(tmp, mode);
  } catch {}
  fs.renameSync(tmp, filePath);
  try {
    fs.chmodSync(filePath, mode);
  } catch {}
}

function backupIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const mode = getFileModeOrDefault(filePath, 0o600);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const bak = `${filePath}.bak.${stamp}.${process.pid}`;
  fs.copyFileSync(filePath, bak);
  try {
    fs.chmodSync(bak, mode);
  } catch {}
  return bak;
}

function restoreBackup(backupPath, targetPath) {
  if (!backupPath || !fs.existsSync(backupPath)) return false;
  try {
    const mode = getFileModeOrDefault(backupPath, 0o600);
    fs.copyFileSync(backupPath, targetPath);
    try {
      fs.chmodSync(targetPath, mode);
    } catch {}
    return true;
  } catch {
    return false;
  }
}

/** 创建软链（--force 替换时先暂存旧目标，建链失败自动回滚） */
function ensureSymlink(target, linkPath, { force = false, isDir = false } = {}) {
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  let stashPath = null;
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
    } else if (!force) {
      return { status: "skipped", reason: `目标路径已存在且非软链：${linkPath}（加 --force 覆盖）`, linkPath };
    }
    stashPath = `${linkPath}.old.${process.pid}.${Date.now()}`;
    fs.renameSync(linkPath, stashPath);
  } catch (err) {
    if (err && err.code !== "ENOENT") throw err;
  }

  try {
    fs.symlinkSync(target, linkPath, isDir && process.platform === "win32" ? "junction" : undefined);
  } catch (err) {
    if (stashPath && fs.existsSync(stashPath)) {
      try {
        fs.renameSync(stashPath, linkPath);
      } catch {}
    }
    throw err;
  }

  if (stashPath) {
    try {
      fs.rmSync(stashPath, { recursive: true, force: true });
    } catch {}
  }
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

export function isManagedMcpEntry(entry) {
  if (!entry || typeof entry !== "object") return false;
  const cmd = String(entry.command || "");
  const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
  if (/(?:^|[\\/])baidu-pan-mcp(?:\.cmd|\.exe)?$/i.test(cmd)) return true;
  return args.some((a) => a.includes("baidu-pan-toolkit") || /(?:^|[\\/])src[\\/]bridge\.mjs$/i.test(a));
}

export function mergeMcpJson(filePath, serverName, entry, { force = false } = {}) {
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
  if (Object.hasOwn(obj.mcpServers, serverName)) {
    const same = JSON.stringify(obj.mcpServers[serverName]) === JSON.stringify(entry);
    if (same) return { status: "unchanged", filePath };
    if (!force) {
      return {
        status: "skipped",
        reason: `已存在不同配置的同名服务 mcpServers["${serverName}"]（加 --force 可覆盖）`,
        filePath,
      };
    }
  }
  const backup = backupIfExists(filePath);
  obj.mcpServers[serverName] = entry;
  writeAtomicPreservingMode(filePath, JSON.stringify(obj, null, 2) + "\n", 0o600);
  return { status: "updated", filePath, backup };
}

export function removeFromMcpJson(filePath, serverName, { force = false } = {}) {
  if (!fs.existsSync(filePath)) return { status: "absent", filePath };
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return { status: "absent", filePath };
  const obj = JSON.parse(raw);
  if (!obj?.mcpServers || !Object.hasOwn(obj.mcpServers, serverName)) {
    return { status: "absent", filePath };
  }
  if (!force && !isManagedMcpEntry(obj.mcpServers[serverName])) {
    return {
      status: "skipped",
      reason: `现有 mcpServers["${serverName}"] 非 baidu-pan-toolkit 托管条目，已跳过（加 --force 强制移除）`,
      filePath,
    };
  }
  const backup = backupIfExists(filePath);
  delete obj.mcpServers[serverName];
  writeAtomicPreservingMode(filePath, JSON.stringify(obj, null, 2) + "\n", 0o600);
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
    fs.existsSync(codexConfig) && /^\s*\[mcp_servers\.(?:baidu-pan|"baidu-pan"|'baidu-pan')\]/m.test(fs.readFileSync(codexConfig, "utf8"));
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

export function parseArgs(argv) {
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
    else if (a === "--target" || a === "--targets" || a.startsWith("--target=") || a.startsWith("--targets=")) {
      const raw = a.includes("=") ? a.slice(a.indexOf("=") + 1) : argv[++i];
      if (raw === undefined || String(raw).trim() === "" || String(raw).startsWith("-")) {
        throw new Error(`参数 ${a.split("=")[0]} 不能为空（支持：${ALL_TARGETS.join(", ")}）`);
      }
      const list = String(raw)
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (list.length === 0) {
        throw new Error(`参数 ${a.split("=")[0]} 未包含有效目标（支持：${ALL_TARGETS.join(", ")}）`);
      }
      o.targets = list;
    } else if (a === "-h" || a === "--help") {
      o.help = true;
    } else {
      throw new Error(`未知参数：${a}（加 --help 查看用法）`);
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
  if (explicitTargets !== null) {
    if (explicitTargets.length === 0) {
      throw new Error(`--target 不能为空（支持：${ALL_TARGETS.join(", ")}）`);
    }
    for (const t of explicitTargets) {
      if (!ALL_TARGETS.includes(t)) {
        throw new Error(`未知目标：${t}（支持：${ALL_TARGETS.join(", ")}）`);
      }
    }
    return explicitTargets;
  }
  return ALL_TARGETS.filter((t) => env.targets[t]?.detected);
}

export function applyCodexTomlFallback(configPath, { uninstall = false, force = false } = {}) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const existing = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
  const blockRe = /\n?# >>> baidu-pan-toolkit >>>[\s\S]*?# <<< baidu-pan-toolkit <<<\n?/g;
  const hasManagedBlock = blockRe.test(existing);
  blockRe.lastIndex = 0;

  if (uninstall) {
    if (!hasManagedBlock) {
      return { status: "skipped", reason: "未找到托管配置段，请用 codex mcp remove baidu-pan", filePath: configPath };
    }
    const backup = backupIfExists(configPath);
    const next = existing.replace(blockRe, "\n").replace(/\n{3,}/g, "\n\n");
    writeAtomicPreservingMode(configPath, next, 0o600);
    return { status: "removed", filePath: configPath, backup };
  }

  // 检测非托管同名表：即便传入 --force 也绝不重复追加破坏 TOML 合法性
  const withoutManaged = existing.replace(blockRe, "\n");
  const unmanagedTableRe = /^\s*\[mcp_servers\.(?:baidu-pan|"baidu-pan"|'baidu-pan')\]/m;
  if (unmanagedTableRe.test(withoutManaged)) {
    return {
      status: "failed",
      reason: "检测到非托管的 [mcp_servers.baidu-pan] 表，为防重复追加破坏 TOML 语法已中止，请手动编辑或使用 codex mcp 命令",
      filePath: configPath,
    };
  }

  if (hasManagedBlock && !force) {
    return { status: "unchanged", filePath: configPath };
  }
  const backup = backupIfExists(configPath);
  const cleaned = withoutManaged.trimEnd();
  const block = [
    "# >>> baidu-pan-toolkit >>>",
    "[mcp_servers.baidu-pan]",
    'command = "node"',
    `args = [${JSON.stringify(BRIDGE_SCRIPT)}]`,
    "# <<< baidu-pan-toolkit <<<",
    "",
  ].join("\n");
  writeAtomicPreservingMode(configPath, (cleaned ? cleaned + "\n\n" : "") + block, 0o600);
  return { status: "updated", filePath: configPath, backup };
}

function hasAnyFailure(node) {
  if (!node || typeof node !== "object") return false;
  if (node.error) return true;
  if (node.status === "failed") return true;
  for (const v of Object.values(node)) {
    if (v && typeof v === "object" && hasAnyFailure(v)) return true;
  }
  return false;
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
              const r = runCli("codex", ["mcp", "remove", "baidu-pan"]);
              return { status: r.ok ? "removed" : "failed", stdout: r.stdout, stderr: r.stderr, ...(r.error ? { error: r.error } : {}) };
            }
            if (!opts.force) {
              const existing = runCli("codex", ["mcp", "get", "baidu-pan"], { timeout: 8_000 });
              if ((existing.ok && existing.stdout.includes(BRIDGE_SCRIPT)) || cfg.configured) {
                return { status: "unchanged", hint: "Codex 已注册 baidu-pan（如需覆盖请加 --force）" };
              }
            }
            const backup = opts.force ? backupIfExists(cfg.config_path) : null;
            if (opts.force) {
              runCli("codex", ["mcp", "remove", "baidu-pan"]);
            }
            const r = runCli("codex", ["mcp", "add", "baidu-pan", "--", "node", BRIDGE_SCRIPT]);
            if (!r.ok && backup) {
              const restored = restoreBackup(backup, cfg.config_path);
              return {
                status: "failed",
                stdout: r.stdout,
                stderr: r.stderr,
                error: r.error || "codex mcp add 失败",
                restored_from_backup: restored,
                backup,
              };
            }
            return { status: r.ok ? "configured" : "failed", stdout: r.stdout, stderr: r.stderr, ...(r.error ? { error: r.error } : {}) };
          }
          return applyCodexTomlFallback(cfg.config_path, { uninstall: opts.uninstall, force: opts.force });
        },
      });
    } else if (t === "claude-code") {
      const cfg = env.targets["claude-code"];
      const skillLink = path.join(cfg.dir, "skills", "baidu-pan-organizer");
      const claudeJsonPath = path.join(h, ".claude.json");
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
            const r = runCli("claude", ["mcp", "remove", "baidu-pan", "-s", "user"]);
            return { status: r.ok ? "removed" : "failed", skill: skillRes, stderr: r.stderr, ...(r.error ? { error: r.error } : {}) };
          }
          // 幂等检测：非 --force 且已存在指向本仓库的注册项时直接跳过
          if (!opts.force) {
            const existing = runCli("claude", ["mcp", "get", "baidu-pan"], { timeout: 8_000 });
            if (existing.ok && existing.stdout.includes(BRIDGE_SCRIPT)) {
              return { status: "unchanged", skill: skillRes, hint: "Claude Code 已注册 baidu-pan（如需覆盖请加 --force）" };
            }
          }
          const backup = opts.force ? backupIfExists(claudeJsonPath) : null;
          if (opts.force) runCli("claude", ["mcp", "remove", "baidu-pan", "-s", "user"]);
          const r = runCli("claude", ["mcp", "add", "-s", "user", "baidu-pan", "--", "node", BRIDGE_SCRIPT]);
          if (!r.ok && backup) {
            const restored = restoreBackup(backup, claudeJsonPath);
            return {
              status: "failed",
              skill: skillRes,
              stderr: r.stderr,
              error: r.error || "claude mcp add 失败",
              restored_from_backup: restored,
              backup,
            };
          }
          return { status: r.ok ? "configured" : "failed", skill: skillRes, stderr: r.stderr, ...(r.error ? { error: r.error } : {}) };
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
            ? removeFromMcpJson(cfgPath, "baidu-pan", { force: opts.force })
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
            ? removeFromMcpJson(cfgPath, "baidu-pan", { force: opts.force })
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
          const extDir = path.join(h, ".gemini", "extensions", "baidu-pan-toolkit");
          if (!opts.force) {
            if (fs.existsSync(extDir)) {
              return { status: "unchanged", path: extDir, hint: "Gemini CLI 已安装扩展 baidu-pan-toolkit（如需更新请运行 gemini extensions update baidu-pan-toolkit）" };
            }
            const listRes = runCli("gemini", ["extensions", "list"], { timeout: 10_000 });
            if (listRes.ok && listRes.stdout.includes("baidu-pan-toolkit")) {
              return { status: "unchanged", hint: "Gemini CLI 已安装扩展 baidu-pan-toolkit（如需重装请加 --force）" };
            }
          }
          const r = runCli("gemini", ["extensions", "install", REPO_ROOT], { timeout: 20_000 });
          if (!r.ok) {
            if (!opts.force && /already installed/i.test(`${r.stdout}\n${r.stderr}`)) {
              return { status: "unchanged", hint: "Gemini CLI 已安装扩展 baidu-pan-toolkit" };
            }
            const needsTrust = /not trusted|trust the files|超时/i.test(`${r.stdout}\n${r.stderr}\n${r.error || ""}`);
            return {
              status: "failed",
              stdout: r.stdout,
              stderr: r.stderr,
              ...(r.error ? { error: r.error } : {}),
              ...(needsTrust
                ? { hint: `Gemini CLI 需要交互确认信任目录，请在终端手动执行并输入 y：gemini extensions install ${REPO_ROOT}` }
                : {}),
            };
          }
          return { status: "configured", stdout: r.stdout, stderr: r.stderr };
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

  const failed = results.some((r) => hasAnyFailure(r));
  const out = { dry_run: false, mode: opts.uninstall ? "uninstall" : "install", ok: !failed, results };
  if (opts.json) {
    process.stdout.write(JSON.stringify({ code: failed ? 1 : 0, data: out }, null, 2) + "\n");
  } else {
    console.log(
      failed
        ? `⚠️ 跨客户端${opts.uninstall ? "卸载" : "装配"}部分或全部失败：`
        : `✅ 跨客户端${opts.uninstall ? "卸载" : "装配"}完成：`
    );
    for (const r of results) {
      if (hasAnyFailure(r)) console.log(`  ❌ [${r.target}] ${r.error || JSON.stringify(r.result)}`);
      else console.log(`  ✅ [${r.target}] ${JSON.stringify(r.result)}`);
    }
  }
  if (failed) process.exitCode = 1;
  return out;
}

if (isDirectEntry(import.meta.url)) {
  try {
    runSetup(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`[setup] 错误：${err.message}\n`);
    process.exit(1);
  }
}
