// Host entry: the ACP bridge that runs Droid sessions, plus the Droid dialect
// that reads each model's reasoning levels. The dialect must be registered in
// this artifact, because each host artifact bundles its own bridge.
import {
  experimental_registerAcpDialect,
  type AcpDialect,
} from "@get-bb/plugin-sdk/provider-bridge/acp";
import { DIALECT_ID } from "./lib/provision.js";
import { createFactoryDroidDialect } from "./lib/reasoning.js";

export { experimental_acpProviderBridge as experimental_providerBridge } from "@get-bb/plugin-sdk/provider-bridge/acp";

const dialect: AcpDialect = createFactoryDroidDialect(DIALECT_ID);
experimental_registerAcpDialect(dialect);
