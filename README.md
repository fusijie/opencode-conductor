# OpenCode Conductor

**English** · [简体中文](README.zh-CN.md)

Conductor helps OpenCode decide when to work directly, when to delegate, and when to check the result. It combines an [editable Markdown prompt](prompts/orchestrator_append.md) with short reminders based on tool activity.

Works with OpenCode V2 **Build** and Slim **Orchestrator**. Use your existing model and provider. No special preset, task panel, or extra npm dependency is required.

## Install with an AI assistant

Send this to an assistant with terminal access on the machine running OpenCode:

> Read https://raw.githubusercontent.com/fusijie/opencode-conductor/main/README.md and follow the AI installation instructions to install OpenCode Conductor for my user account. Verify it and tell me how to uninstall it. Keep my model and permissions unchanged.

This is a **user-wide** installation. Only install plugins from sources you trust.

### AI installation instructions

Act only on an explicit request to install. Reading or reviewing this README is not authorization. Do not request credentials, change models or permissions, use `sudo`, run remote shell scripts, or install unrelated tools.

1. **Confirm the source.** These instructions install [fusijie/opencode-conductor](https://github.com/fusijie/opencode-conductor). If the user specified a different source, clarify before proceeding. If they specified a commit, append `#` and its full hash to the package specifier.
2. **Check the environment.** Run `opencode --version`, `opencode plugin add --help`, and `opencode plugin list`. Use OpenCode V2 with Git package support and `session.hook('context')` (tested on 2.5.1). Check for an existing local copy or another package with the same plugin ID. If the same source is already installed, skip to verification. Stop on conflicting sources, local changes, missing prerequisites or access errors. Do not overwrite settings or print secrets.
3. **Install** with OpenCode's Git package manager. It registers the plugin in the global configuration. No manual JSON changes or separate prompt installation are needed.

   ```sh
   opencode plugin add "github:fusijie/opencode-conductor"
   ```

4. **Reload and verify** after successful installation or when the source is already configured.

   ```sh
   opencode reload
   opencode plugin list
   ```

   Look for `opencode-conductor`, its source and any load errors. Some V2 builds omit hook-only plugins from the list. If necessary, inspect `opencode plugin list --standalone --log-level debug --print-logs` locally, filtering for this plugin's entry point and errors. Do not expose full logs. A `loading plugin` line indicates an attempt, not successful execution. If evidence is inconclusive, report **configured, runtime unconfirmed**. Do not reinstall blindly, switch sources, or make paid model calls.
5. **Report** the source, scope, verification results, and matching uninstall command. If a step failed, explain the blocker rather than claiming success. Suggest a new session for a behavior check.

## Manual installation

```sh
opencode plugin add "github:fusijie/opencode-conductor"
opencode reload
opencode plugin list
```

Update an unpinned installation:

```sh
opencode plugin update "github:fusijie/opencode-conductor"
opencode reload
```

Uninstall using the exact specifier used to install, including any `#commit` suffix:

```sh
opencode plugin remove "github:fusijie/opencode-conductor"
opencode reload
```

### Local installation (alternative)

From a downloaded checkout, with Node.js 22.18+ and no `npm install`:

```sh
node setup.mjs install
node setup.mjs status
opencode reload
```

Use **one installation method**. The local installer copies `package.json`, `plugin/index.js`, and `prompts/orchestrator_append.md` into `plugins/opencode-conductor/` under the OpenCode config directory. `status` checks files, not runtime activation. The installer refuses to overwrite different files. To uninstall, run `node setup.mjs uninstall` from the same checkout and then `opencode reload`. Check any `kept` messages for preserved changes. To upgrade, uninstall with the old checkout first, including when migrating from the single-file 0.1.0 release.

## Customize the prompt

Both installation methods load [prompts/orchestrator_append.md](prompts/orchestrator_append.md) automatically. Its ten sections cover routing, planning, specialist selection, parallelism, assignments, stalled work, progress, verification, examples and completion.

To customize it without editing JavaScript, copy the Markdown to `<config>/opencode-conductor/orchestrator_append.md`, edit it, then run `opencode reload`. The default location is:

```text
~/.config/opencode/opencode-conductor/orchestrator_append.md
```

Config directory precedence: `$OPENCODE_CONFIG_DIR`, `$XDG_CONFIG_HOME/opencode`, then `~/.config/opencode`. The override lives **outside `plugins/`** so upgrades leave it alone. It replaces Conductor's bundled policy, not your agent's existing instructions. Delete or empty the override and reload to restore the default. Keep secrets out of this file: the rendered text goes to your model.

Use `<!-- if tasks -->` or `<!-- if subagent -->` through `<!-- end -->` for tool-specific paragraphs. Prefix the tool with `!` (for example, `<!-- if !tasks -->`) for the unavailable case. Do not nest blocks. Runtime reminders are independent of the Markdown; unreadable prompt files do not block model requests.

## What changes

| Situation | Guidance |
| --- | --- |
| Explain a function or change a label | Work directly, without forced delegation. |
| Multi-step feature | Use `tasks` if available, otherwise keep a short plan in the conversation. |
| Cross-module review | Choose from the actual `subagent` catalog. Parallelize independent scopes and sequence dependencies. |
| Three consecutive discovery calls | Reassess delegation or check for duplicated work. |
| Two failed edit/check cycles | Consider an independent review before another fix. |
| Successful check with open plan items | Reconcile evidence rather than automatically marking items done. |

Conductor only appends guidance for `build` and `orchestrator`. It skips requests without either `tasks` or `subagent`. It does not add tools, change permissions, launch agents itself, or force the model to comply.

The plugin uses the current request's visible tool history. It does not rewrite stored messages, save logs, or make network requests. Each reminder type is deduplicated within the visible user turn; compaction may change that boundary. Shell detection is heuristic. Additional instructions and actual delegation may increase token usage and latency.

## Check behavior

In two new sessions, compare “Explain this function without editing it” with “Review frontend state and backend caching separately; give reproducible findings with file references.” Evaluate the actual tool trace, evidence and time spent rather than the number of agents launched.

Developers can run `node --test plugin.test.mjs setup.test.mjs` with synthetic messages and temporary config directories. No API key is needed.

[OpenCode plugin management](https://opencode.ai/docs/plugins) · [Server hooks](https://opencode.ai/docs/build/plugins/server)
