import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  AGENT_ID,
  DIALECT_ID,
  findManagedAgent,
  hasLegacyEntry,
  parseCustomAgentsSetting,
  PROVIDER_ID,
  providerDeclaration,
  removeLegacyEntry,
  removeManagedAgent,
  resolveDroidBinary,
  serializeCustomAgentsSetting,
} from "../lib/provision.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "factory-droid-plugin-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const droid = join(bin, "droid");
  writeFileSync(droid, "#!/bin/sh\nexit 0\n");
  chmodSync(droid, 0o755);
  return { root, droid, configPath: join(root, "config.json") };
}

// Mirrors the ACP launch spec's permissionCli rule: every listed mode needs >= 1 flag.
function permissionCliIsAccepted(permissionCli: Record<string, unknown>): boolean {
  return Object.entries(permissionCli).every(
    ([key, value]) =>
      key === "insertAfterArgs" ||
      (Array.isArray(value) && value.length > 0 && value.every((flag) => typeof flag === "string" && flag.length > 0)),
  );
}

test("resolves Droid from PATH", () => {
  const { root, droid } = fixture();
  assert.equal(resolveDroidBinary({ PATH: join(root, "bin") }, root, "linux"), droid);
});

test("declares acp-factory-droid on the plugin's own ACP bridge and Droid dialect", () => {
  const declaration = providerDeclaration("/tmp/droid");
  assert.equal(declaration.id, "acp-factory-droid");
  assert.equal(declaration.id, PROVIDER_ID);
  assert.equal(declaration.experimental_bridgeOptions.acpDialect, DIALECT_ID);
  const launch = declaration.experimental_bridgeOptions.acpLaunchSpec;
  assert.equal(launch.command, "/tmp/droid");
  assert.deepEqual(launch.args, ["exec", "--output-format", "acp"]);
  assert.equal("modelCli" in launch, false);
  // No hard-coded ladder: each model's levels come from Droid over ACP.
  assert.equal("nativeReasoning" in launch, false);
  assert.deepEqual(launch.permissionCli, {
    workspaceWrite: ["--auto", "medium"],
    full: ["--auto", "high"],
  });
  assert.deepEqual(declaration.capabilities.permissionModes, ["accept-edits", "full"]);
});

test("declaration never lists a permission mode with zero flags", () => {
  const launch = providerDeclaration("/tmp/droid").experimental_bridgeOptions.acpLaunchSpec;
  assert.equal(permissionCliIsAccepted(launch.permissionCli as Record<string, unknown>), true);
  assert.equal(permissionCliIsAccepted({ readonly: [] }), false);
});

test("parses the customAgents setting and refuses to clobber user edits", () => {
  assert.deepEqual(parseCustomAgentsSetting(undefined), []);
  assert.deepEqual(parseCustomAgentsSetting(""), []);
  assert.deepEqual(parseCustomAgentsSetting("  \n"), []);
  assert.deepEqual(parseCustomAgentsSetting('[{"id":"other"}]'), [{ id: "other" }]);
  assert.throws(() => parseCustomAgentsSetting("{broken"), /not valid JSON/);
  assert.throws(() => parseCustomAgentsSetting('{"id":"x"}'), /must be a JSON array/);
  assert.throws(() => parseCustomAgentsSetting(42), /not a string/);
});

test("serializes an empty list back to the setting default", () => {
  assert.equal(serializeCustomAgentsSetting([]), "");
  assert.deepEqual(JSON.parse(serializeCustomAgentsSetting([{ id: "a" }])), [{ id: "a" }]);
});

test("migration removes only the old customAgents entry", () => {
  const other = { id: "other", displayName: "Other", command: "other" };
  const old = { id: AGENT_ID, displayName: "Factory Droid", command: "/old/droid", nativeReasoning: {} };
  const result = removeManagedAgent([other, old]);
  assert.equal(result.changed, true);
  assert.deepEqual(result.agents, [other]);
  assert.equal(findManagedAgent(result.agents), undefined);
  assert.equal(serializeCustomAgentsSetting(removeManagedAgent([old]).agents), "");
  const again = removeManagedAgent(result.agents);
  assert.equal(again.changed, false);
  assert.deepEqual(again.agents, [other]);
});

test("legacy entry is removed from config.json without touching other config", () => {
  const { configPath } = fixture();
  writeFileSync(
    configPath,
    JSON.stringify({
      config: { BB_LOG_LEVEL: "debug" },
      customAcpAgents: [
        { id: "other", displayName: "Other", command: "other" },
        { id: AGENT_ID, displayName: "Factory Droid", command: "/old/droid", permissionCli: { readonly: [] } },
      ],
    }),
  );
  assert.equal(hasLegacyEntry(configPath), true);
  assert.equal(removeLegacyEntry(configPath), true);
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  assert.equal(config.config.BB_LOG_LEVEL, "debug");
  assert.deepEqual(config.customAcpAgents, [{ id: "other", displayName: "Other", command: "other" }]);
  assert.equal(hasLegacyEntry(configPath), false);
  assert.equal(removeLegacyEntry(configPath), false);
});

test("legacy removal drops an emptied customAcpAgents array", () => {
  const { configPath } = fixture();
  writeFileSync(configPath, JSON.stringify({ customAcpAgents: [{ id: AGENT_ID, command: "/old/droid" }] }));
  assert.equal(removeLegacyEntry(configPath), true);
  assert.deepEqual(JSON.parse(readFileSync(configPath, "utf8")), {});
});

test("legacy removal is a no-op when config.json is absent or has no entry", () => {
  const { configPath } = fixture();
  assert.equal(hasLegacyEntry(configPath), false);
  assert.equal(removeLegacyEntry(configPath), false);
  writeFileSync(configPath, JSON.stringify({ config: {} }));
  assert.equal(removeLegacyEntry(configPath), false);
});

test("refuses to rewrite malformed config", () => {
  const { configPath } = fixture();
  writeFileSync(configPath, "{broken");
  assert.equal(hasLegacyEntry(configPath), false);
  assert.throws(() => removeLegacyEntry(configPath));
  assert.equal(readFileSync(configPath, "utf8"), "{broken");
});
