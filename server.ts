// Registers Factory Droid as a bb agent provider. Sessions run on the ACP
// bridge in host.ts, whose Droid dialect gives every model its own reasoning
// levels and default.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  ACP_PLUGIN_ID,
  assertDroidExecutable,
  CUSTOM_AGENTS_SETTING,
  findManagedAgent,
  hasLegacyEntry,
  parseCustomAgentsSetting,
  PROVIDER_ID,
  providerDeclaration,
  removeLegacyEntry,
  removeManagedAgent,
  resolveDroidBinary,
  serializeCustomAgentsSetting,
  type CustomAgent,
} from "./lib/provision.js";

// provider-acp drops its own acp-factory-droid registration only after it
// sees the customAgents setting change, so registering here can briefly fail
// as "already registered" while migrating from 0.2.0 or 0.2.1.
const REGISTRATION_TIMEOUT_MS = 15_000;
const REGISTRATION_RETRY_MS = 500;
const MIGRATION_ATTEMPTS = 6;
const MIGRATION_RETRY_MS = 2_000;
const AGENT_LABEL = "Factory Droid";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export default async function plugin(bb: BbPluginApi) {
  bb.log.info("loaded");

  let registration: { droidBinary: string; dispose(): void } | null = null;
  let lastRegistrationError: string | null = null;
  let disposed = false;

  bb.onDispose(() => {
    disposed = true;
    registration?.dispose();
    registration = null;
  });

  async function configPath(): Promise<string> {
    let dataDir = process.env.BB_DATA_DIR ?? join(homedir(), ".bb");
    try {
      const config = await bb.sdk.system.config();
      if (typeof config.dataDir === "string" && config.dataDir.length > 0) dataDir = config.dataDir;
    } catch (error) {
      bb.log.warn(`Could not read bb data directory from SDK: ${String(error)}`);
    }
    return join(dataDir, "config.json");
  }

  async function readCustomAgents(): Promise<CustomAgent[]> {
    const settings = await bb.sdk.plugins.getSettings({ pluginId: ACP_PLUGIN_ID });
    return parseCustomAgentsSetting(settings.values[CUSTOM_AGENTS_SETTING]);
  }

  async function writeCustomAgents(agents: CustomAgent[]): Promise<void> {
    await bb.sdk.plugins.updateSettings({
      pluginId: ACP_PLUGIN_ID,
      values: { [CUSTOM_AGENTS_SETTING]: serializeCustomAgentsSetting(agents) },
    });
  }

  async function reloadConfig(): Promise<boolean> {
    try {
      const response = await fetch(`${bb.server.loopbackBaseUrl}/api/v1/system/config/reload`, {
        method: "POST",
      });
      return response.ok;
    } catch (error) {
      bb.log.warn(`Could not reload bb config: ${String(error)}`);
      return false;
    }
  }

  // Removes the entries earlier releases wrote: the provider-acp customAgents
  // entry (0.2.0 and 0.2.1) and the config.json customAcpAgents entry (before
  // 0.2.1).
  async function migrate(): Promise<string[]> {
    const messages: string[] = [];
    const removal = removeManagedAgent(await readCustomAgents());
    if (removal.changed) {
      await writeCustomAgents(removal.agents);
      messages.push(`removed the ${AGENT_LABEL} entry from ${ACP_PLUGIN_ID}'s ${CUSTOM_AGENTS_SETTING} setting`);
    }
    const path = await configPath();
    if (hasLegacyEntry(path) && removeLegacyEntry(path)) {
      const reloaded = await reloadConfig();
      messages.push(`removed deprecated customAcpAgents entry from ${path}; config reload ${reloaded ? "ok" : "failed"}`);
    }
    return messages;
  }

  // provider-acp may still be starting when this plugin loads, so its
  // settings can be briefly unavailable.
  async function migrateWithRetry(): Promise<string[]> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await migrate();
      } catch (error) {
        if (attempt === MIGRATION_ATTEMPTS) {
          bb.log.warn(`migration skipped: ${String(error)}`);
          return [];
        }
        await sleep(MIGRATION_RETRY_MS);
      }
    }
  }

  function tryRegister(droidBinary: string): boolean {
    if (registration?.droidBinary === droidBinary) return true;
    registration?.dispose();
    registration = null;
    try {
      const { dispose } = bb.providers.register(providerDeclaration(droidBinary));
      registration = { droidBinary, dispose };
      lastRegistrationError = null;
      return true;
    } catch (error) {
      lastRegistrationError = String(error);
      return false;
    }
  }

  async function registerWithRetry(droidBinary: string): Promise<boolean> {
    const deadline = Date.now() + REGISTRATION_TIMEOUT_MS;
    while (!disposed) {
      if (tryRegister(droidBinary)) return true;
      if (Date.now() >= deadline) return false;
      await sleep(REGISTRATION_RETRY_MS);
    }
    return false;
  }

  async function provision(droidBinary: string): Promise<{ registered: boolean; messages: string[] }> {
    assertDroidExecutable(droidBinary);
    const messages = await migrateWithRetry();
    const registered = await registerWithRetry(droidBinary);
    messages.push(
      registered
        ? `bb provider ${PROVIDER_ID}: registered (${droidBinary})`
        : `bb provider ${PROVIDER_ID}: NOT registered: ${lastRegistrationError ?? "unknown error"}`,
    );
    return { registered, messages };
  }

  // Never blocks plugin load, and registers nothing when droid is not
  // installed. Resolving droid on every start follows a binary that moved
  // (for example after a Homebrew upgrade).
  void (async () => {
    const droidBinary = resolveDroidBinary(process.env);
    if (!droidBinary) {
      bb.log.info("Droid CLI not found; run `bb factory-droid setup` after installing it");
      return;
    }
    try {
      const result = await provision(droidBinary);
      if (result.registered) bb.log.info(result.messages.join("; "));
      else bb.log.warn(result.messages.join("; "));
    } catch (error) {
      bb.log.warn(`could not register ${PROVIDER_ID}: ${String(error)}`);
    }
  })();

  async function statusLines(): Promise<string[]> {
    const droidBinary = resolveDroidBinary(process.env);
    const lines = [`Droid CLI: ${droidBinary ?? "NOT FOUND"}`];
    lines.push(
      registration === null
        ? `bb provider ${PROVIDER_ID}: NOT registered by this plugin${lastRegistrationError ? ` (${lastRegistrationError})` : ""}`
        : `bb provider ${PROVIDER_ID}: registered by this plugin (${registration.droidBinary})`,
    );
    if (registration && droidBinary && registration.droidBinary !== droidBinary) {
      lines.push(`path drift: registered with ${registration.droidBinary}; rerun setup`);
    }
    try {
      if (findManagedAgent(await readCustomAgents())) {
        lines.push(`old ${ACP_PLUGIN_ID} ${CUSTOM_AGENTS_SETTING} entry still present; rerun setup to remove it`);
      }
    } catch (error) {
      lines.push(`${ACP_PLUGIN_ID} ${CUSTOM_AGENTS_SETTING}: unknown (${String(error)})`);
    }
    if (hasLegacyEntry(await configPath())) {
      lines.push("deprecated customAcpAgents entry still present in config.json; rerun setup to remove it");
    }
    return lines;
  }

  bb.cli.register({
    name: "factory-droid",
    summary: "Install and inspect the Factory Droid provider integration.",
    commands: [
      {
        name: "setup",
        summary: "Register Factory Droid as a bb provider",
        usage: "factory-droid setup",
      },
      {
        name: "status",
        summary: "Check the Droid CLI and provider registration",
        usage: "factory-droid status",
      },
    ],
    async run(argv) {
      const command = argv[0] ?? "setup";
      if (command === "status") {
        return { exitCode: 0, stdout: `${(await statusLines()).join("\n")}\n` };
      }
      if (command !== "setup") {
        return {
          exitCode: 2,
          stderr: `Unknown subcommand "${command}". Use "bb factory-droid setup" or "bb factory-droid status".\n`,
        };
      }

      const droidBinary = resolveDroidBinary(process.env);
      if (!droidBinary) {
        return {
          exitCode: 1,
          stderr:
            "Factory Droid CLI was not found. Install it from https://docs.factory.ai/droid-cli/quickstart, then run `bb factory-droid setup` again.\n",
        };
      }
      try {
        const result = await provision(droidBinary);
        const messages = [...result.messages];
        messages.push(`Factory authentication is handled by Droid; run \`${droidBinary}\` once to sign in if needed.`);
        return { exitCode: result.registered ? 0 : 1, stdout: `${messages.join("\n")}\n` };
      } catch (error) {
        bb.log.error(`Factory Droid setup failed: ${String(error)}`);
        return { exitCode: 1, stderr: `Factory Droid setup failed: ${String(error)}\n` };
      }
    },
  });
}
