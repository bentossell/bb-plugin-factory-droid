import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { homedir } from "node:os";

export const AGENT_ID = "factory-droid";
export const PROVIDER_ID = `acp-${AGENT_ID}`;
// The builtin bb plugin that owns ACP providers and the "customAgents" setting.
export const ACP_PLUGIN_ID = "provider-acp";
export const CUSTOM_AGENTS_SETTING = "customAgents";
// The ACP dialect host.ts registers to read Droid's per-model reasoning levels.
export const DIALECT_ID = "factory-droid";

export interface CustomAgent extends Record<string, unknown> {
  id?: unknown;
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveDroidBinary(
  env: NodeJS.ProcessEnv,
  home = homedir(),
  platform = process.platform,
): string | null {
  const names = platform === "win32" ? ["droid.exe", "droid.cmd", "droid"] : ["droid"];
  const searchDirectories = (env.PATH ?? "").split(delimiter).filter(Boolean);
  searchDirectories.push(join(home, ".local", "bin"), join(home, ".factory", "bin"));
  if (platform === "darwin") {
    searchDirectories.push("/opt/homebrew/bin", "/usr/local/bin");
  }
  for (const directory of [...new Set(searchDirectories)]) {
    for (const name of names) {
      const candidate = join(directory, name);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

export function assertDroidExecutable(droidBinary: string): void {
  if (!isExecutable(droidBinary)) throw new Error(`Droid CLI is not executable: ${droidBinary}`);
}

// bb permission modes map to droid exec autonomy tiers:
// - "accept-edits"/"auto" keep workspace sandboxing -> --auto medium
// - "full" bypasses approvals -> --auto high (droid keeps its hard safety checks)
// - read-only contexts send no flags because droid exec defaults to read-only.
//   There is deliberately no "readonly" key: bb's permissionCli schema requires
//   at least one flag per listed mode.
export const PERMISSION_CLI = {
  workspaceWrite: ["--auto", "medium"],
  full: ["--auto", "high"],
};

// Droid's reasoning levels across its models. Each model's own subset comes
// from Droid over ACP (lib/reasoning.ts); this ladder is only bb's fallback
// for a model Droid did not describe.
export const REASONING_LEVELS = ["none", "low", "medium", "high", "xhigh", "max"] as const;

// The provider this plugin registers with bb. Its bridge is the ACP bridge
// re-exported by host.ts, which also registers the Droid dialect named here.
export function providerDeclaration(droidBinary: string) {
  return {
    id: PROVIDER_ID,
    displayName: "Factory Droid",
    family: "acp",
    icon: "Bot",
    strings: {
      signInHint: "Run `droid` on the machine to sign in.",
      expiredHint: "Your Factory Droid session expired. Run `droid`, then reload.",
      installUrl: "https://docs.factory.ai/droid-cli/quickstart",
    },
    experimental_visibility: "always" as const,
    experimental_bridgeOptions: {
      acpDialect: DIALECT_ID,
      acpLaunchSpec: {
        displayName: "Factory Droid",
        command: droidBinary,
        args: ["exec", "--output-format", "acp"],
        env: {},
        permissionCli: PERMISSION_CLI,
      },
    },
    models: { scope: "host" as const },
    maintenance: { health: true, usage: false, installation: false },
    capabilities: {
      supportsServiceTier: false,
      supportsNativeUserQuestion: false,
      supportsManualCompaction: false,
      supportsThreadArchive: false,
      supportsThreadRename: false,
      fork: "none" as const,
      permissionModes: ["accept-edits", "full"] as ("accept-edits" | "full")[],
      reasoningLevels: [...REASONING_LEVELS],
    },
    composerActions: [],
  };
}

// Parses provider-acp's "customAgents" setting. An empty setting is an empty
// list; anything that is not a JSON array is the user's own edit and must not
// be overwritten, so it is an error.
export function parseCustomAgentsSetting(value: unknown): CustomAgent[] {
  if (value === undefined || value === null) return [];
  if (typeof value !== "string") {
    throw new Error(`${ACP_PLUGIN_ID} setting "${CUSTOM_AGENTS_SETTING}" is not a string`);
  }
  if (value.trim().length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throw new Error(
      `${ACP_PLUGIN_ID} setting "${CUSTOM_AGENTS_SETTING}" is not valid JSON; fix it in bb settings first: ${String(error)}`,
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`${ACP_PLUGIN_ID} setting "${CUSTOM_AGENTS_SETTING}" must be a JSON array`);
  }
  return parsed as CustomAgent[];
}

export function serializeCustomAgentsSetting(agents: CustomAgent[]): string {
  return agents.length === 0 ? "" : JSON.stringify(agents, null, 2);
}

export function findManagedAgent(agents: CustomAgent[]): CustomAgent | undefined {
  return agents.find((agent) => agent?.id === AGENT_ID);
}

// Releases 0.2.0 and 0.2.1 registered Droid through provider-acp's customAgents
// setting. This plugin now registers the provider itself, so that entry is
// removed; every other agent in the setting is kept.
export function removeManagedAgent(agents: CustomAgent[]): { agents: CustomAgent[]; changed: boolean } {
  const remaining = agents.filter((agent) => agent?.id !== AGENT_ID);
  return { agents: remaining, changed: remaining.length !== agents.length };
}

function readConfig(configPath: string): Record<string, unknown> {
  if (!existsSync(configPath)) return {};
  const parsed: unknown = JSON.parse(readFileSync(configPath, "utf8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${configPath} must contain a JSON object; refusing to overwrite it`);
  }
  return parsed as Record<string, unknown>;
}

function writeAtomic(path: string, content: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.factory-droid-${process.pid}.tmp`;
  try {
    writeFileSync(temporary, content, "utf8");
    if (mode !== undefined) chmodSync(temporary, mode);
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function hasLegacyEntry(configPath: string): boolean {
  try {
    const config = readConfig(configPath);
    return Array.isArray(config.customAcpAgents) && findManagedAgent(config.customAcpAgents as CustomAgent[]) !== undefined;
  } catch {
    return false;
  }
}

// Releases before 0.2.1 wrote the agent into the deprecated customAcpAgents
// array in config.json. bb's config validator rejects that shape now, so the
// entry is removed. Other agents in the array are kept.
export function removeLegacyEntry(configPath: string): boolean {
  const config = readConfig(configPath);
  if (!Array.isArray(config.customAcpAgents)) return false;
  const agents = config.customAcpAgents as CustomAgent[];
  const remaining = agents.filter((agent) => agent?.id !== AGENT_ID);
  if (remaining.length === agents.length) return false;
  if (remaining.length === 0) {
    delete config.customAcpAgents;
  } else {
    config.customAcpAgents = remaining;
  }
  writeAtomic(configPath, `${JSON.stringify(config, null, "\t")}\n`);
  return true;
}
