# bb-plugin-factory-droid

Use [Factory Droid](https://docs.factory.ai/) as a first-class agent provider in bb.
The plugin registers Droid's native [Agent Client Protocol (ACP)](https://agentclientprotocol.com/) server as `acp-factory-droid`, including Droid's live model catalog and each model's own reasoning levels.

## Requirements

- bb 0.51 or newer (plugin 0.2.1 supports older bb)
- Factory Droid CLI with ACP support (tested with 0.186.0 through 0.221.0, and 1.28.0)
- A Factory account, or `FACTORY_API_KEY` already available to Droid

Install Droid using the [Factory quickstart](https://docs.factory.ai/droid-cli/quickstart):

```bash
curl -fsSL https://app.factory.ai/cli | sh
```

Run `droid` once to complete Factory's browser sign-in flow. Authentication remains owned by Droid; this plugin never stores or copies Factory credentials.

## Install

```bash
bb plugin install ./bb-plugin-factory-droid
bb factory-droid setup
```

`setup` is safe to rerun. It locates the Droid executable and registers the `acp-factory-droid` provider.

The plugin also registers the provider on every bb start, using the droid binary it finds then, so a binary that moved (for example after a Homebrew upgrade) is picked up. Nothing is registered when droid is not installed.

Version 0.3.0 needs bb 0.51 or newer, so installs that track `^0.2.0` stay on 0.2.1 until you install this repository again. After that, moving off the old registration is automatic. Versions 0.2.0 and 0.2.1 registered Droid through the `customAgents` setting of bb's builtin `provider-acp` plugin, and versions before 0.2.1 used the deprecated `customAcpAgents` array in `config.json`. On start (and on `setup`) the plugin removes its own entry from both and registers the provider itself. Other agents in either place are left alone. The provider id stays `acp-factory-droid`, so existing threads and project defaults keep working.

bb's permission mode picker controls droid's autonomy tiers:

| bb mode | droid flag |
| --- | --- |
| accept-edits / auto | `--auto medium` |
| full | `--auto high` |
| read-only contexts | none (droid exec defaults to read-only) |

Verify the complete integration:

```bash
bb factory-droid status
bb provider list
bb provider models acp-factory-droid
```

Start a thread from the bb UI by selecting **Factory Droid**, or from the CLI:

```bash
bb thread spawn \
  --provider acp-factory-droid \
  --model claude-sonnet-4-6 \
  --prompt "Inspect this project and summarize its architecture."
```

## How it works

The plugin registers `acp-factory-droid` with `bb.providers.register`. Its `bb.host` entry (`host.ts`) re-exports bb's ACP bridge from `@get-bb/plugin-sdk/provider-bridge/acp`, so threads run on the bridge bb uses for every ACP agent, launched as:

```json
{
  "command": "/absolute/path/to/droid",
  "args": ["exec", "--output-format", "acp"],
  "permissionCli": {
    "workspaceWrite": ["--auto", "medium"],
    "full": ["--auto", "high"]
  }
}
```

`permissionCli` lists no `readonly` entry on purpose: bb requires at least one flag for every listed mode, and `droid exec` is read-only by default.

Droid advertises its model catalog, modes, authentication methods, and session options over ACP. The plugin deliberately does **not** scrape `droid --help` or duplicate a hard-coded model list. Droid permission requests continue through bb's normal approval UI.

### Reasoning levels

Droid supports different reasoning levels on different models. Its ACP `session/new` reply lists each model's levels and default under `_meta.factory`, for example Opus 5.5 `low`–`max` (default `medium`), Gemini 3.8 Flash `low, medium, high`, GLM-5.3 `low, high, max`, and Inkling `off, minimal, low, medium, high, xhigh, max`. `host.ts` registers an ACP dialect (`factory-droid`, in `lib/reasoning.ts`) that reads that list, so bb's picker shows each model's own levels and starts new threads at the model's own default. Level ids are Droid's own (`off`, `minimal`, `none`, ...), so the level a thread picks is the value bb sends to Droid.

bb itself decides two cases the plugin cannot change. A thread that already has a level the model does not list (for example one created before this version) is started without a level, and Droid then uses its own saved level. `bb thread spawn --reasoning-level` and the picker only accept levels the model lists.

## Development

```bash
npm install
npm test
npm run typecheck
npm run build
```

Path installs load TypeScript directly. The build command creates a distributable `dist/` bundle for npm/git packaging.

## Troubleshooting

- **Droid CLI: NOT FOUND** — install Droid or ensure it is executable on `PATH`; setup also checks `~/.local/bin/droid`, `~/.factory/bin/droid`, Homebrew paths, and `/usr/local/bin`.
- **Provider not registered** — rerun `bb factory-droid setup`, then `bb factory-droid status`; both print the registration error. The plugin log, `~/.bb/plugins/factory-droid/logs/plugin.log`, has the details.
- **Authentication prompt** — run `droid` in a terminal and sign in, or configure `FACTORY_API_KEY` using Factory's documentation. Secrets are not written into bb's plaintext config.
- **Older Droid version** — update with `droid update`; `--output-format acp` may be intentionally hidden from `droid exec --help` even when supported.

## License

MIT
