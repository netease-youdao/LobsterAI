# `dsh-plugins/` — Standalone DeepSeek Harness (DSH) Plugins

This directory hosts standalone, self-contained [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) plugins maintained alongside LobsterAI.

## Directory Boundary vs. `dsh-bundles/`

- **`dsh-bundles/`** is reserved for LobsterAI's core host-managed integration layers (`@lobsterai/dsh-bundle` and `@lobsterai/dsh-channels`), which are bundled with the desktop app and always required at runtime.
- **`dsh-plugins/`** holds independent feature plugins (such as `dsh-darkline-pdf`). Plugins here are **not bundled** into Electron installers and **not preinstalled** on app startup. Users install them on demand from GitHub (or locally during development):

```bash
# Install from GitHub repository subdirectory (Settings → Plugins → Install Plugin, or CLI)
dsh plugin add "github:netease-youdao/LobsterAI#main&path:/dsh-plugins/<plugin-dir>"

# Or install from a local checkout
dsh plugin add ./dsh-plugins/<plugin-dir>
```

## Conventions for New DSH Plugins

1. **Self-contained package**: Put each plugin in `dsh-plugins/<plugin-dir>/` with its own `package.json` (with `"files"` excluding tests), `cordis.patch.yml`, `README.md`, `LICENSE`, `plugins/`, optional `skills/`, and `tests/`.
2. **Zero host source imports**: Never import files from LobsterAI's `src/` directory (including in tests). Any optional LobsterAI-native UI enhancement lives under `src/` and talks to the plugin only over stable DSH tools, events, or HTTP RPC routes.
3. **Generic runtime config**: Prefer plugin-scoped environment variable names (e.g. `DARKLINE_BIN`, `DARKLINE_SEARCH_DIRS`) instead of LobsterAI-branded names.
4. **Distribution**: Installed on demand via GitHub URL (or npm/tarball) rather than bundling into `electron-builder.json`.
5. **Testing**: Place unit tests under `dsh-plugins/<plugin-dir>/tests/*.test.ts`. Vitest collects them automatically under `npm test`.
