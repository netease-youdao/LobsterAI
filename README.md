<div align="center">

<img src="public/logo.png" alt="LobsterAI logo" width="88" />

# LobsterAI

**The open-source AI agent that does real work on your computer — and stays in your pocket.**

Describe a task in plain language. LobsterAI reads your files, runs tools, drives a browser,<br/>
edits Office documents live, and hands back finished work — across **macOS, Windows, iOS, Android, HarmonyOS**, and IM.

<p>
  <a href="https://github.com/netease-youdao/LobsterAI/releases/latest"><img src="https://img.shields.io/github/v/release/netease-youdao/LobsterAI?style=flat-square&label=release&color=FF5A36" alt="Latest release" /></a>
  <a href="https://github.com/netease-youdao/LobsterAI/stargazers"><img src="https://img.shields.io/github/stars/netease-youdao/LobsterAI?style=flat-square&color=FFB000" alt="GitHub stars" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/netease-youdao/LobsterAI?style=flat-square" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/desktop-macOS%20%7C%20Windows-4493F8?style=flat-square" alt="Desktop platforms: macOS and Windows" />
  <img src="https://img.shields.io/badge/mobile-iOS%20%7C%20Android%20%7C%20HarmonyOS-10B981?style=flat-square" alt="Mobile platforms: iOS, Android and HarmonyOS" />
  <a href="https://x.com/LobsterAIYoudao"><img src="https://img.shields.io/badge/follow-%40LobsterAIYoudao-000000?style=flat-square&logo=x" alt="Follow LobsterAI on X" /></a>
  <a href="#community"><img src="https://img.shields.io/badge/WeChat-community-07C160?style=flat-square&logo=wechat&logoColor=white" alt="Join the WeChat community" /></a>
</p>

**English** · [简体中文](README_zh.md)

<h3>
  <a href="https://lobsterai.youdao.com/#/download-list">Download</a>
  &nbsp;·&nbsp;
  <a href="#mobile-companion-apps">Mobile apps</a>
  &nbsp;·&nbsp;
  <a href="#features">Features</a>
  &nbsp;·&nbsp;
  <a href="#quick-start">Quick start</a>
  &nbsp;·&nbsp;
  <a href="#how-it-works">Architecture</a>
  &nbsp;·&nbsp;
  <a href="#build-from-source">Build</a>
  &nbsp;·&nbsp;
  <a href="#community">Community</a>
</h3>

<img src="docs/res/screenshots/hero-en.png" alt="LobsterAI analyzing a spreadsheet and previewing the dashboard it built" width="100%" />

</div>

## Why LobsterAI

Most AI assistants stop at an answer. LobsterAI is built to finish the job — and keep you in command wherever you are.

- **It works where your work lives.** Point it at a local folder and it reads spreadsheets, writes documents, runs scripts, browses the web, and operates desktop apps under explicit permission presets (`read-only`, `workspace-write`, full access) and interactive approvals.
- **You see and edit the result, not just a reply.** Web pages, charts, images, videos, PDFs, and Word, Excel, and PowerPoint files open in a live side panel — ready to co-edit alongside the agent or share as a link.
- **Desktop power, native mobile & IM control.** Pair your computer with the open-source **native iOS (SwiftUI)**, **Android (Jetpack Compose)**, and **HarmonyOS (ArkUI)** companion apps to dispatch tasks by voice or text, stream live tool runs, approve sensitive steps, and download verified artifacts — or automate recurring work with the SQLite scheduler and 7+ IM channels.
- **Full-stack MIT open source & local-first privacy.** Desktop, iOS, Android, and HarmonyOS all ship in this repository under MIT, powered by a bundled [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) runtime with local storage and disabled upstream/client telemetry. Use built-in models, bring your own API keys or local Ollama/LM Studio models, and extend with Kits, Skills, MCP connectors, and DSH plugins.

Built by [NetEase Youdao](https://www.youdao.com/), LobsterAI is the first open-source desktop-grade agent from a major Chinese tech company — now open-sourcing its full desktop and native mobile stack.

## Mobile companion apps

**Your computer executes the work. Your phone stays in command.**

Connect to a Mac or Windows computer using one of the three native clients in this repository. Choose [iOS (SwiftUI)](apps/ios), [Android (Jetpack Compose)](apps/android), or [HarmonyOS (ArkUI)](apps/harmony).

<div align="center">
  <img src="docs/res/screenshots/mobile-showcase-en.png" alt="LobsterAI mobile app: Home screen, live remote desktop session with interactive tables, and multi-agent session drawer" width="100%" />
  <p><sub>Home &amp; quick task dispatch · Live remote desktop session with interactive deliverables · Multi-agent &amp; synced session drawer</sub></p>
</div>

<table>
  <tr>
    <td width="50%" valign="top">
      <p><b>iOS Companion App</b> &nbsp;<code>apps/ios</code></p>
      <p>Native <b>Swift &amp; SwiftUI</b> client targeting iOS 15.0+, with iPad and foldable Duo adaptive layouts, native iOS 26 Liquid Glass controls (with frosted fallback), local SQLite session cache (<code>RemoteStore</code>), and native Quick Look artifact previews.</p>
      <p><a href="apps/ios/README.md">iOS setup &amp; simulator guide →</a><br/><a href="apps/ios/docs/remote-control.md">Remote-control protocol spec →</a></p>
    </td>
    <td width="50%" valign="top">
      <p><b>Android Companion App</b> &nbsp;<code>apps/android</code></p>
      <p>Native <b>Kotlin &amp; Jetpack Compose</b> (Material 3) client targeting Android 7.0+ (API 24–36), with streaming Markdown, syntax-highlighted code blocks, KaTeX math rendering, background sync, and clean pluggable auth boundaries (<code>auth-api</code> / <code>auth-public</code>).</p>
      <p><a href="apps/android/README.md">Android build &amp; test guide →</a><br/><a href="https://c.youdao.com/dict/hardware/lobsterai/m-download.html">Download official mobile app →</a></p>
    </td>
  </tr>
</table>

What you can do from your phone:

- **Multi-computer management & presence:** Connect and switch across authorized Mac and Windows machines, inspect live online/sync status, and keep your computer awake while long tasks run.
- **Real-time execution & remote approvals:** Follow thinking steps, commands, and file edits over WebSocket as they happen; approve tool permissions or answer agent clarification questions directly from your phone.
- **Voice input, attachments & model switching:** Dictate tasks with hold-to-talk voice input, attach photos and files, switch agents or models mid-workflow, and run cloud tasks when no computer is connected.
- **Verifiable artifact delivery & sharing:** Preview rendered Markdown, code, KaTeX math, and HTML packages; download delivered files with Range-based resume plus ETag & SHA-256 verification; export and share full conversations as images.

> [!NOTE]
> **Open-source public build scope:** `apps/ios` (`LOBSTER_BUILD=public`), `apps/android` (`-Plobster.build=public`), and `apps/harmony` (default configuration) build cleanly from public dependencies with client telemetry disabled by default. Account sign-in is cleanly abstracted behind `LoginProviding` (iOS), `auth-api` / `auth-public` (Android), and `AccountService` (HarmonyOS). Live device discovery and remote desktop sessions require an authenticated backend integration (Android also supports pointing `LOBSTER_TEST_API_ORIGIN` to your own HTTPS service).

### Platform matrix

| Platform | Tech stack | Minimum OS | Source | Get started |
| --- | --- | --- | --- | --- |
| **macOS** | Electron · React · Bundled DSH | macOS 13+ (Apple Silicon / Intel) | [`src/`](src) | [Apple Silicon](https://github.com/netease-youdao/LobsterAI/releases/latest/download/LobsterAI--mac-arm64.dmg) · [Intel](https://github.com/netease-youdao/LobsterAI/releases/latest/download/LobsterAI--mac-x64.dmg) |
| **Windows** | Electron · React · Bundled DSH | Windows 10/11 (x64) | [`src/`](src) | [Windows x64 (.exe)](https://github.com/netease-youdao/LobsterAI/releases/latest/download/LobsterAI--win-x64.exe) |
| **iOS** | Swift · SwiftUI · SQLite | iOS 15.0+ (iPhone · iPad · Duo) | [`apps/ios/`](apps/ios) | [App download](https://c.youdao.com/dict/hardware/lobsterai/m-download.html) · [Build guide](apps/ios/README.md) |
| **Android** | Kotlin · Jetpack Compose · Material 3 | Android 7.0+ (API 24) | [`apps/android/`](apps/android) | [App download](https://c.youdao.com/dict/hardware/lobsterai/m-download.html) · [Build guide](apps/android/README.md) |
| **HarmonyOS** | ArkTS · ArkUI · C++ | HarmonyOS 6.0+ (API 20, phone and tablet) | [`apps/harmony/`](apps/harmony) | [Build and test guide](apps/harmony/README.md) |

## Features

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/res/screenshots/office-en.png" alt="Editing an Excel workbook inside LobsterAI" />
      <p><b>Native Office live editing</b><br/>Open Word (<code>.docx</code>), Excel (<code>.xlsx</code>), and PowerPoint (<code>.pptx</code>) right in the app. Edit by hand, or let the agent modify documents live alongside you.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/res/screenshots/kits-en.png" alt="The kits marketplace" />
      <p><b>Kits, skills, connectors &amp; DSH plugins</b><br/>Install role-based kits for engineering, design, finance, sales, and more; pick individual skills, connect OAuth MCP servers, or install DeepSeek Harness ecosystem plugins.</p>
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="55%" valign="top">
      <img src="docs/res/screenshots/scheduled-tasks-en.png" alt="Scheduled task templates" />
    </td>
    <td width="45%" valign="middle">
      <p><b>Scheduled tasks &amp; multi-channel IM control</b></p>
      <p>Turn any prompt into a recurring job — morning briefs, end-of-day wrap-ups, weekly reports, and project health checks — with run history and automatic delivery to chat apps.</p>
      <p>Connect WeChat, WeCom, DingTalk, Feishu/Lark, QQ, Telegram, or Discord once, then control your desktop agent from any chat with slash commands like <code>/model</code>, <code>/permission</code>, <code>/compact</code>, <code>/status</code>, and <code>/stop</code>.</p>
    </td>
  </tr>
</table>

### Everything in the box

| Capability | What you get |
| --- | --- |
| **Cowork sessions** | Long-running tasks on local projects with streaming progress, tool timelines, inline approval dock, session forks, automatic context compaction, and configurable permission presets (`read-only`, `workspace-write`, full access). |
| **Native mobile apps (iOS, Android, HarmonyOS)** | SwiftUI, Jetpack Compose, and ArkUI companion clients over HTTPS/WebSocket for multi-device switching, live session streaming, remote approvals, hold-to-talk voice input, verified artifact downloads, and image sharing. |
| **Office & creative workflows** | Native in-app editing for `.docx`, `.xlsx`, and `.pptx` via live agent bridges, plus guided PPT creation, image generation and in-place editing, and Remotion video workflows. |
| **Artifacts & sharing** | Live side-panel previews for HTML, SVG, Mermaid, images, video, Markdown, code, PDF, Office files, and local web services, with one-click link sharing. |
| **Built-in browser & search** | An in-app browser the agent can drive, with tabs, saved logins, passkey (WebAuthn) support, visual annotations, and built-in web search. |
| **Computer use** | Desktop GUI automation so the agent can operate native apps on Windows x64 and macOS 13 or later. |
| **Multi-agent & delegation** | Create agents with independent personas, models, skills, and working directories; add ready-made experts from the Expert Plaza; spawn subagents or delegate across agents with visible subagent sessions in the sidebar; bind agents to IM channels. |
| **Skills & Kits** | Role-based kits plus built-in skills for Word, Excel, PowerPoint, PDF, web search, Remotion video, frontend design, stock research, content writing, IMAP/SMTP email, Youdao Note, and more. See [`SKILLs/`](SKILLs). |
| **DSH plugins & ecosystem** | Install, toggle, or remove DeepSeek Harness plugins from **Settings → Plugins** (using bundled `pnpm`), open the DSH Ecosystem View, use official bundles (AgentTeam, Worktree, LiveShare, DeepSeek Chat Import), and access the built-in `dsh` CLI shim. |
| **MCP connectors** | Add local (`stdio`) or remote (`Streamable HTTP` / `SSE`) MCP servers from the marketplace, sign in with OAuth, and filter which tools each server exposes. For keyless web search, install **Parallel Search** or add `https://mcp.parallel.ai/mcp?tools=web_search` over HTTP if it isn’t listed. Queries go to Parallel and anonymous usage is rate limited. |
| **IM channels & slash commands** | WeChat, WeCom, DingTalk, Feishu/Lark, QQ, Telegram, and Discord via LobsterAI's bundled DSH channels driver, with unified slash commands (`/stop`, `/new`, `/model`, `/permission`, `/compact`, `/status`, `/help`) and per-bot agent routing. |
| **Scheduled tasks** | Built-in SQLite scheduler (`LobsterScheduler`) with templates, run logs, per-task working directories, and automatic IM result delivery. |
| **Desktop companion & voice** | A floating orb for quick prompts, screenshots, and actions on selected text (translate, read aloud, and more), plus built-in voice input (ASR). |
| **Memory** | Local Markdown workspace files (`AGENTS.md`, `MEMORY.md`, `SOUL.md`, `USER.md`, daily notes) carry preferences across sessions. Legacy Dreaming diaries remain readable in memory settings. |
| **Models** | Built-in models (DeepSeek, Kimi, Qwen, GLM, MiniMax, and more) after sign-in, or bring your own API keys for OpenAI, Anthropic, Gemini, xAI, OpenRouter, Doubao, Qianfan, StepFun, MiMo, Ollama, LM Studio, and any OpenAI-compatible endpoint. |
| **Library** | Unified workspace view of every local artifact and shared file your agents generate across sessions. |

## Things to try

| Scenario | Example prompt |
| --- | --- |
| Build a local tool | "I still track inventory and sales in Excel. Build a local inventory system that records purchases and sales, calculates stock and profit, and opens in my browser." |
| Analyze local data | "Use `product-growth.xlsx` to build a visual dashboard and summarize the main growth drivers." |
| Make a deck | "Research the AI agent market and turn the findings into a presentation." |
| Check a web dashboard | "Open the ads dashboard every morning, check spend and conversion anomalies, and summarize likely causes." |
| Screen documents | "Turn the resumes in this folder into a screening sheet and shortlist the strongest candidates against the JD." |
| Run scheduled work | "Every weekday at 9 AM, collect yesterday's AI news and send me a concise digest." |
| Dispatch from mobile | *(From iOS / Android on the go)* "Summarize this week's project notes in my workspace folder into a Word weekly report, and ask me before sending the summary." |

## Quick start

1. **Install LobsterAI Desktop.** Download from the [official website](https://lobsterai.youdao.com/#/download-list), or grab the latest GitHub release directly:
   [macOS (Apple Silicon)](https://github.com/netease-youdao/LobsterAI/releases/latest/download/LobsterAI--mac-arm64.dmg) ·
   [macOS (Intel)](https://github.com/netease-youdao/LobsterAI/releases/latest/download/LobsterAI--mac-x64.dmg) ·
   [Windows x64](https://github.com/netease-youdao/LobsterAI/releases/latest/download/LobsterAI--win-x64.exe)
2. **Choose a model.** Sign in to use the built-in models, or add your own API key / local provider under **Settings → Custom Model**.
3. **Give it a task.** Pick a working folder, choose a permission preset, describe what you want, and approve actions inline as it works. Generated files open live in the side panel.
4. **Connect your phone & automate.** Click **Connect your phone** in the bottom-left sidebar to enable remote control and scan the QR code for the [iOS / Android app](https://c.youdao.com/dict/hardware/lobsterai/m-download.html) — or go further with **Kits · Skills · Connectors**, **Settings → Plugins**, **Scheduled Tasks**, and **Settings → IM Bot**.

> [!NOTE]
> **Upgrading from legacy OpenClaw versions:** On first launch after upgrading, LobsterAI runs an offline atomic migrator before DSH starts. It snapshots `lobsterai.sqlite`, migrates your agent workspaces, memories, sessions, scheduled tasks, permissions, and MCP OAuth tokens, safely archives retired or incompatible modules under `userData/legacy-openclaw-backup/`, rolls back automatically on failure, and displays a migration summary.

## How it works

```mermaid
flowchart LR
  subgraph Mobile["Mobile companion apps (iOS · Android · HarmonyOS)"]
    iOS["iOS App<br/>SwiftUI · SQLite · Quick Look"]
    Android["Android App<br/>Jetpack Compose · Material 3"]
    HarmonyOS["HarmonyOS<br/>ArkTS · ArkUI"]
  end

  subgraph Desktop["LobsterAI Desktop (macOS · Windows · Electron)"]
    UI["Renderer<br/>React · Redux · Tailwind<br/>sessions · artifacts · Office editors"]
    Main["Main process<br/>Cowork · SQLite · LobsterScheduler<br/>Remote sync · MCP/OAuth · Browser"]
    subgraph DshHost["Bundled DeepSeek Harness"]
      DSH["DSH Agent runtime"]
      HostBundle["@lobsterai/dsh-bundle<br/>host tools · guards · bridges"]
      Channels["@lobsterai/dsh-channels<br/>IM channel drivers"]
    end
    UI <-->|"preload IPC"| Main
    Main <-->|"session control · config · events"| DSH
    DSH <--> HostBundle
    Main <-->|"inbound · replies"| Channels
  end

  Mobile <-->|"HTTPS · WebSocket<br/>sync · approvals · artifacts"| Main
  DSH --> Models["LLM providers<br/>Built-in · BYOK · Local"]
  HostBundle --> Tools["Local tools<br/>Files · shell · MCP · browser<br/>Office · computer use · DSH plugins"]
  Chat["IM chat apps<br/>WeChat · WeCom · Feishu · DingTalk …"] <--> Channels
```

- **Cowork (Desktop product layer):** Owns sessions, messages, permission presets, artifacts, Office editor bridges, SQLite scheduling (`LobsterScheduler`), MCP OAuth, remote sync, and IM bindings.
- **[DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness):** Runs the agent as an offline-complete bundled runtime (`@deepseek-ai/dsh`, pinned in [`package.json`](package.json)). LobsterAI layers two first-party Cordis bundles under [`dsh-bundles/`](dsh-bundles):
  - `lobsterai-host` (`@lobsterai/dsh-bundle`): model/web-search/MCP bridges, persona and workspace scoping, progressive tool disclosure, approval guards, multi-agent delegation, ops RPC, and privacy/telemetry disabling.
  - `lobsterai-channels` (`@lobsterai/dsh-channels`): native drivers and unified slash commands for WeChat, WeCom, DingTalk, Feishu/Lark, QQ, Telegram, and Discord.
- **Mobile Remote-Control Protocol:** `apps/ios`, `apps/android`, and `apps/harmony` negotiate capability-gated data projections over HTTPS and WebSocket (see [`apps/ios/docs/remote-control.md`](apps/ios/docs/remote-control.md)), streaming real-time runs, per-session subscriptions, remote approvals, and SHA-256 verified artifact downloads while keeping execution on your desktop.
- **Process isolation:** The Electron renderer is sandboxed with context isolation and communicates with the main process exclusively through the preload IPC bridge.

### Repository structure

```text
LobsterAI/
├── src/                # Desktop app (Electron main process, preload, React/Redux renderer, shared types)
├── apps/
│   ├── ios/            # Native iOS companion app (Swift / SwiftUI / SQLite)
│   ├── android/        # Native Android companion app (Kotlin / Jetpack Compose / Material 3)
│   └── harmony/        # Native HarmonyOS companion app (ArkTS / ArkUI / C++)
├── dsh-bundles/        # First-party Cordis bundles (@lobsterai/dsh-bundle & @lobsterai/dsh-channels)
├── SKILLs/             # Bundled LobsterAI skills (Office, PDF, Remotion, email, research, etc.)
├── scripts/            # Pinned DSH runtime builder, version-scoped patches, and installer packaging
├── specs/              # Feature, refactor, and bugfix design specs
└── tests/              # Packaging, runtime, and integration tests
```

## Build from source

### Desktop (macOS & Windows)

**Prerequisites:** Node.js `>=24.22.3 <25`, npm `>=11.17.0 <12`, Git, and `tar`. (`.npmrc` sets `engine-strict=true`, so other Node.js or npm versions fail at install; upgrade older npm with `npm install -g npm@11.17.0`.)

```bash
git clone https://github.com/netease-youdao/LobsterAI.git
cd LobsterAI
npm install

# Check the pinned DSH runtime, rebuild if needed, then start Electron
npm run electron:dev
```

- No global `pnpm` install is needed (the DSH runtime build bundles the pinned `pnpm` from `package.json`). `better-sqlite3` ships prebuilt N-API binaries, so Windows does not require Visual Studio C++ Build Tools for `npm install` or `electron:dev`.
- When updating an existing checkout after a DSH upgrade, ensure Node.js is `>=24.22.3 <25` and re-run `npm install` (or `npm ci`) so `electron` matches the pinned version in `package.json` (which provides the embedded Node.js runtime DSH runs on); `npm run electron:dev` then rebuilds `vendor/dsh-runtime/current` automatically.
- Set `DSH_NPM_REGISTRY=<url>` to override the npm registry when fetching `@deepseek-ai/dsh`, or `DSH_FORCE_BUILD=1` to force a runtime rebuild.
- Verify the runtime and privacy guard after runtime or patch changes: `npm run dsh:runtime:verify` · `npm run dsh:upgrade-check` · `npm run dsh:e2e`.

### iOS (`apps/ios`)

**Prerequisites:** Xcode with **iOS 27.1 SDK or later** (verified with Xcode 27.2; deployment target **iOS 15.0+**), Ruby, and Bundler (`1.17.2` / CocoaPods `1.12.1`).

```bash
cd apps/ios
bundle install --path vendor/bundle
LOBSTER_BUILD=public bundle exec pod install --deployment
open LobsterAI.xcworkspace
```

Select the `LobsterAI` scheme and an iOS Simulator in Xcode, then click **Run**. See [`apps/ios/README.md`](apps/ios/README.md) for physical-device signing (`Config/Local.xcconfig`), `LobsterAITests`, Duo foldable layout checks, and staged open-source audits.

### Android (`apps/android`)

**Prerequisites:** Android Studio, JDK 17 or 21, Android SDK Platform 36, and an emulator or device running **Android 7.0 (API 24)+**.

```bash
cd apps/android
./gradlew -Plobster.build=public :app:assembleDebug :app:testDebugUnitTest
```

The debug APK is written to `app/build/outputs/apk/debug/app-debug.apk`. You can also open `apps/android` directly in Android Studio and run the `app` configuration. See [`apps/android/README.md`](apps/android/README.md) for configuring `LOBSTER_TEST_API_ORIGIN`, device tests, and open-source audit scripts.

### HarmonyOS (`apps/harmony`)

Open [`apps/harmony`](apps/harmony) in DevEco Studio, sync the project and build the `entry` module. See the [HarmonyOS guide](apps/harmony/README.md) for setup and tests.

### Package desktop installers

Build on a host matching the target OS and architecture so native dependencies match. Outputs go to `release/`. On Windows, `dist:win` also compiles the patched `selection-hook` addon (`build:selection-hook`), which requires Visual Studio C++ Build Tools ("Desktop development with C++").

```bash
npm ci
npx rimraf dist dist-electron

npm run dist:mac:arm64   # macOS Apple Silicon (.dmg)
npm run dist:mac:x64     # macOS Intel (.dmg)
npm run dist:win         # Windows x64 full offline NSIS installer (.exe)
```

<details>
<summary>Windows channel builds, CDN web installers &amp; packaging pipeline details</summary>

Windows distribution variants (channel builds and CDN web installers):

```bash
# Full offline installer tagged for a distribution channel
npm run dist:win:channel -- --keyfrom <channel> [--silent]

# Lightweight web installer stub that downloads the .nsis.7z app payload from your CDN
npm run dist:win:web -- --keyfrom <channel> [--silent] [--pkg-base-url <cdn-dir> | --pkg-url <package-url>]
```

How the packaging pipeline works:

- **Self-contained DSH runtime:** `scripts/build-dsh-runtime.cjs` fetches the pinned `@deepseek-ai/dsh` npm package (no sibling source checkout required), installs platform/arch production dependencies plus a pinned `pnpm` (`package-manager/pnpm`) for end-user plugin installs, applies version-scoped patches from `scripts/dsh-patches/<dsh.version>/`, prunes redundant heavy native packages (`libreoffice-kit-*`, `sherpa-onnx-*`) that LobsterAI replaces natively, and caches the result under `vendor/dsh-runtime/<target>` (reused automatically when target, versions, and patch hashes match).
- **macOS (`.dmg`):** Ships `dsh-runtime/`, `dsh-bundles/`, `SKILLs/`, and optional `computer-use/` under `Contents/Resources/`. `afterPack` strips `node_modules/.bin` symlinks inside packaged DSH trees for codesign compatibility, and `dist:mac:arm64` runs `dsh:upgrade-check` before packaging.
- **Windows (NSIS `.exe` & `nsis-web`):** Runs `predist:win` (`dsh:runtime:win-x64`), enforces the `verify:installer-patches` gate (`patches/app-builder-lib+*.patch`), builds `selection-hook`, prepares the embedded Windows Python 3.11 runtime (`setup:python-runtime`), and packs `dsh-runtime/`, `dsh-bundles/`, `SKILLs/`, and `python-win/` into a single `win-resources.tar` unpacked by `unpack-dsh-resources.cjs` during installation for faster installs. Run `npm run setup:mingit` if you also want bundled PortableGit for Git-sourced DSH plugin installs without system Git.
- **Standalone runtime archives:** Maintain CDN-hosted runtime tarballs in `package.json` (`dsh.runtimes`) with `npm run dsh:runtime:pack`, `npm run dsh:runtime:url`, and `npm run dsh:runtime:verify-urls`.

</details>

See [CONTRIBUTING.md](CONTRIBUTING.md) for offline/private-mirror environment variables, upgrading DSH versions, tests, linting, and the full desktop project map.

## Security and privacy

- **Local-first, isolated storage:** Desktop sessions, messages, scheduled tasks, and settings live locally in `lobsterai.sqlite`. Under the same user data directory, `dsh-profile/` holds LobsterAI's isolated DSH state and `workspaces/<agentId>/` holds agent instructions and memory — completely separate from any standalone DSH installation.
- **Telemetry disabled by default:** [`dsh-bundles/lobsterai-host/cordis.patch.yml`](dsh-bundles/lobsterai-host/cordis.patch.yml) explicitly disables upstream DSH telemetry and DeepSeek account plugins (verified by `npm run dsh:upgrade-check`). Public iOS and Android builds also ship with client analytics disabled by default and guarded by automated open-source audits.
- **Permission controls, sandboxing & verified remote transfers:** Tool actions follow each session's permission preset (`read-only`, `workspace-write`, or full access) and interactive approvals on desktop or mobile. Electron renderers run with context isolation, sandboxing, and no Node.js integration. Mobile artifact caches are strictly isolated per account, space, session, and version, checked with ETag and SHA-256, and purged on sign-out or revocation.

## Community

Join the WeChat group for help, feedback, and release news, or follow [@LobsterAIYoudao](https://x.com/LobsterAIYoudao) on X.

<img src="docs/res/wechat-group.png" alt="WeChat community QR code" width="180" />

Report bugs and request features through [GitHub Issues](https://github.com/netease-youdao/LobsterAI/issues/new/choose).

## Contributing

Contributions across Desktop, iOS, Android, HarmonyOS, Skills, and DSH bundles are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), [`apps/ios/README.md`](apps/ios/README.md), or [`apps/android/README.md`](apps/android/README.md), and browse [good first issues](https://github.com/netease-youdao/LobsterAI/issues?q=is%3Aissue%20state%3Aopen%20label%3A%22good%20first%20issue%22).

## Star history

If LobsterAI helps you get real work done — at your desk or from your phone — consider starring the repository to follow our desktop and mobile releases.

<a href="https://www.star-history.com/#netease-youdao/lobsterai&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=netease-youdao/lobsterai&type=Date&theme=dark" />
    <img src="https://api.star-history.com/svg?repos=netease-youdao/lobsterai&type=Date" alt="Star history chart" width="600" />
  </picture>
</a>

## License

[MIT](LICENSE) © NetEase Youdao
