# LobsterAI for HarmonyOS

[简体中文](README_zh.md)

This is the HarmonyOS companion for [LobsterAI Desktop](https://github.com/netease-youdao/LobsterAI). The desktop runs agents and tools. The app uses HTTPS and WebSocket to sync sessions, send commands and view delivered files.

## Public build

The default bundle name is `com.example.lobsterai`. After accepting the privacy notice you can explore the home screen, navigation and settings. The default provider has no sign-in implementation and the app sends no client analytics. Live sessions, device discovery and remote control require an account service and desktop authorization. Subscriptions require a checkout provider.

## Build and run

Open `apps/harmony` in DevEco Studio, install the HarmonyOS SDK and native toolchain, sync the project and build **entry**. The app targets phones and tablets running HarmonyOS 6.0 (API 20) or later. Configure your own bundle name and signing locally to run on a device.

A fresh checkout builds the public app by default. With the DevEco Studio command-line tools configured, you can also build from the repository root using Hvigor.

```sh
cd apps/harmony
hvigorw assembleHap --no-daemon
```

The HAP is written to `entry/build/default/outputs/default/` and remains unsigned without a local signing configuration.

If this checkout already has an extension configured, follow the extension repository’s instructions to switch back to public mode or use a clean checkout. Keep signing material, registries, local configuration and generated sources out of Git.

## Tests and contribution checks

Run in `apps/harmony` with Node.js 24 and Git. The last command requires a debug build.

```sh
node scripts/audit-open-source.mjs
node --test tests/*.test.mjs
LOBSTER_HARMONY_BUILD="$PWD" node --test tests/fixtures/*-compiled.mjs
```

Run `node scripts/audit-open-source.mjs --staged` to check just the staged files. The repository's Husky pre-commit hook also runs this check.

## Project layout

| Path | Contents |
| --- | --- |
| `entry/src/main/ets/auth/` | Account interfaces, public provider and checkout availability |
| `entry/src/main/ets/pages/`, `components/`, `model/` | ArkUI pages, components, session state and remote protocol |
| `entry/src/main/cpp/` | Native WebSocket client |
| `hvigor/local-extension.ts` | Optional build hook configured through the local `.local/build.json` |
| `tests/` | Source tests, compiled tests and fixtures |

## License

The project uses the [MIT License](LICENSE). Third-party notices cover [Tabler Icons](third_party/tabler-icons/LICENSE), [Heroicons](third_party/heroicons/LICENSE), the [home heading font](entry/src/main/resources/rawfile/licenses/home_heading_sc.txt), [markdown-it](entry/src/main/resources/rawfile/chat/LICENSE), [Prism](entry/src/main/resources/rawfile/chat/PRISM-LICENSE.txt), [KaTeX](entry/src/main/resources/rawfile/chat/KATEX-LICENSE.txt), [KaTeX fonts](entry/src/main/resources/rawfile/chat/KATEX-FONTS-LICENSE.txt) and [native WebSocket dependencies](third_party/desktop-websocket/README.md).
