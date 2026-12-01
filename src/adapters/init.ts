import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface InitOptions {
  targetDir: string;
  agent: "copilot" | "claude" | "all";
  port: number;
  developer: string;
  service: string;
}

function toPosixPath(p: string): string {
  return p.replace(/\\/g, "/");
}

function resolvePackagePaths() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const distCli = path.resolve(here, "../cli.js");
  const skillCandidates = [
    path.resolve(here, "SKILL.md"), // dist/adapters/SKILL.md (packaged)
    path.resolve(here, "../../src/adapters/SKILL.md"), // local dev build
  ];
  const skillSrc = skillCandidates.find((p) => existsSync(p)) ?? null;
  return { distCli, skillSrc };
}

function ensureGitignore(targetDir: string): string {
  const gitignorePath = path.join(targetDir, ".gitignore");
  const entry = ".walkie/";

  if (!existsSync(gitignorePath)) {
    writeFileSync(gitignorePath, `# Agent Walkie-Talkie local state\n${entry}\n`, "utf8");
    return "created .gitignore with .walkie/";
  }

  const content = readFileSync(gitignorePath, "utf8");
  if (!content.split(/\r?\n/).some((l) => l.trim() === entry || l.trim() === ".walkie")) {
    const prefix = content.endsWith("\n") ? "" : "\n";
    appendFileSync(gitignorePath, `${prefix}\n# Agent Walkie-Talkie local state\n${entry}\n`, "utf8");
    return "added .walkie/ to .gitignore";
  }

  return ".gitignore already ignores .walkie/";
}

export function runInit(opts: InitOptions): void {
  const { targetDir, agent, port, developer, service } = opts;
  const { distCli, skillSrc } = resolvePackagePaths();
  const cliPosix = toPosixPath(distCli);
  const log: string[] = [];

  // 1. .walkie/config.json
  const walkieDir = path.join(targetDir, ".walkie");
  mkdirSync(walkieDir, { recursive: true });
  const configPath = path.join(walkieDir, "config.json");
  if (!existsSync(configPath)) {
    writeFileSync(
      configPath,
      JSON.stringify(
        {
          port,
          developer,
          service,
          memory_mode: "lazy",
          max_turns: 8,
          default_dials: { disclosure: 4, trust: 4, autonomy: 4, instrumentation: 3 },
          peers: {},
        },
        null,
        2
      ) + "\n",
      "utf8"
    );
    log.push("created .walkie/config.json");
  } else {
    log.push("kept existing .walkie/config.json");
  }

  // 2. .gitignore protection
  log.push(ensureGitignore(targetDir));

  // 3. Copilot workspace setup (.github/hooks/walkie.json + skill)
  if (agent === "copilot" || agent === "all") {
    const hooksDir = path.join(targetDir, ".github", "hooks");
    mkdirSync(hooksDir, { recursive: true });
    writeFileSync(
      path.join(hooksDir, "walkie.json"),
      JSON.stringify(
        {
          version: 1,
          hooks: {
            sessionStart: [
              {
                type: "command",
                command: `node ${cliPosix} hook --port ${port}`,
                timeoutSec: 5,
              },
            ],
          },
        },
        null,
        2
      ) + "\n",
      "utf8"
    );
    log.push("wrote .github/hooks/walkie.json");

    if (skillSrc) {
      const skillDestDir = path.join(targetDir, ".github", "skills", "agent-walkie");
      mkdirSync(skillDestDir, { recursive: true });
      copyFileSync(skillSrc, path.join(skillDestDir, "SKILL.md"));
      log.push("copied .github/skills/agent-walkie/SKILL.md");
    }
  }

  // 4. Claude Code workspace setup (.claude/settings.json + skill)
  if (agent === "claude" || agent === "all") {
    const claudeDir = path.join(targetDir, ".claude");
    mkdirSync(claudeDir, { recursive: true });
    const settingsPath = path.join(claudeDir, "settings.json");
    const hookCmd = `node ${cliPosix} hook --port ${port}`;
    const hookEntry = [{ hooks: [{ type: "command", command: hookCmd, timeout: 5 }] }];

    if (!existsSync(settingsPath)) {
      writeFileSync(
        settingsPath,
        JSON.stringify(
          {
            hooks: {
              SessionStart: hookEntry,
              UserPromptSubmit: hookEntry,
              Stop: hookEntry,
            },
          },
          null,
          2
        ) + "\n",
        "utf8"
      );
      log.push("wrote .claude/settings.json");
    } else {
      log.push("skipped .claude/settings.json (already exists — merge hook manually)");
    }

    if (skillSrc) {
      const skillDestDir = path.join(claudeDir, "skills", "agent-walkie");
      mkdirSync(skillDestDir, { recursive: true });
      copyFileSync(skillSrc, path.join(skillDestDir, "SKILL.md"));
      log.push("copied .claude/skills/agent-walkie/SKILL.md");
    }
  }

  // 5. Workspace .mcp.json (create only if absent so we never clobber existing servers)
  const mcpPath = path.join(targetDir, ".mcp.json");
  const mcpConfig = {
    mcpServers: {
      walkie: {
        type: "stdio",
        command: "node",
        args: [cliPosix, "mcp"],
        env: {
          WALKIE_DAEMON_URL: `http://127.0.0.1:${port}`,
          WALKIE_DEV: developer,
          WALKIE_SERVICE: service,
        },
      },
    },
  };

  if (!existsSync(mcpPath)) {
    writeFileSync(mcpPath, JSON.stringify(mcpConfig, null, 2) + "\n", "utf8");
    log.push("wrote .mcp.json");
  } else {
    log.push("kept existing .mcp.json (add the 'walkie' entry manually if missing)");
  }

  console.log(`\nInitialized agent-walkie in ${targetDir}:\n`);
  for (const line of log) console.log(`  - ${line}`);
  console.log(`\nNext steps:
  1. Start your local daemon:
     node ${cliPosix} daemon --port ${port}
  2. Remote colleague? Expose ONLY the daemon port via ngrok or Cloudflare Tunnel:
     ngrok http ${port}
     (Then restart daemon with --public-url https://<your-ngrok-url>)`);
}