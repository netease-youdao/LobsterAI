# LobsterAI iOS — Agent & Contributor Guide (`AGENTS.md`)

This directory contains the **open-source** main iOS application for LobsterAI. All code, documentation, and configuration committed here must remain 100% safe for public open-source distribution.

## 1. Open-Source Boundary (Strict)

- **Public scope only**: This directory contains the core UI, conversation & workspace flows, design system, settings, credits/usage views, StoreKit IAP views, and the abstract `LoginProviding` protocol boundary.
- **No private auth or internal config**: Account sign-in SDKs, proprietary login implementations, private signing configs (`Config/Local.xcconfig`), internal server URLs, credentials, certificates, or third-party proprietary frameworks must **never** be copied or committed into this repository.
- **Public build default**: Always keep `LOBSTER_BUILD=public` as the default build mode. Never commit a `Podfile.lock` or `LobsterAI.xcodeproj/project.pbxproj` that references non-public dependencies or embed scripts.
- Run the staged audit from the iOS directory with `./scripts/audit_staged_open_source.sh` and the full audit with `./scripts/audit_open_source.sh`. The repository pre-commit hook invokes the staged check.

## 2. Project Structure

```text
LobsterAI/
├── App/            # AppRootView, AppDrawerShell, AppAppearanceStore, AppNavigationState, configuration
├── Cloud/          # Cloud workspace, history, and task detail views
├── DesignSystem/   # LobsterTheme, LobsterIcon, LobsterHaptics, shared glass/motion primitives
├── Feedback/       # User feedback flow
├── Home/           # HomeView, composer, voice input, recommendation prompts
├── Localization/   # L10n, AppLanguageStore, zh-Hans / en string resources
├── Login/          # Public LoginProviding abstraction & guest/unavailable fallback
├── Profile/        # ProfileView (Settings), ProfileFontSizeView, UsageView, PurchaseView, BillingView
├── Purchase/       # StoreKit / IAP coordinator and models
└── Remote/         # Desktop remote sessions, realtime sync, RemoteStore (SQLite), Markdown renderer
LobsterAITests/     # Unit tests (models, stores, navigation, appearance, usage, formatting)
```

## 3. Build & Test (Public Mode)

- **Xcode & SDK**: Requires Xcode with iOS 27.1 SDK or later (verified on Xcode 27.2). App deployment target is **iOS 15.0**.
- **Always open the workspace**: Use `LobsterAI.xcworkspace`, never `LobsterAI.xcodeproj` directly.
- **Install public dependencies**:
  ```sh
  bundle install --path vendor/bundle
  LOBSTER_BUILD=public bundle exec pod install --deployment
  ```
- **Run unit tests on Simulator**:
  ```sh
  xcodebuild test \
    -workspace LobsterAI.xcworkspace \
    -scheme LobsterAITests \
    -destination 'platform=iOS Simulator,name=<Installed Simulator>'
  ```
- **Validate localizations** after adding or editing any `L10n.text(...)` / `L10n.source(...)` keys:
  ```sh
  ruby scripts/validate_localizations.rb
  ```

## 4. Engineering & Compatibility Guardrails

- **iOS 15.0 minimum deployment target**:
  - Guard all iOS 16+ / 17+ / 26+ APIs (`.glassEffect`, `.safeAreaBar`, `ViewThatFits`, `.presentationDetents`, etc.) with `#available(...)` and provide clean fallbacks.
  - Do not use iOS 16+ `View.fontWeight(_:)` without `#available(iOS 16.0, *)`; prefer `.lobsterFont(...)` or `.lobsterFont(size:weight:)`.
- **Traditional `.xcodeproj` (no folder sync)**:
  - Adding new Swift files requires updating `LobsterAI.xcodeproj/project.pbxproj`. Prefer co-locating small shared SwiftUI views/helpers in existing related files unless a standalone file is clearly justified.
- **Threading & state invariants**:
  - `RemoteStore.shared.maintainConversationCache(...)` enforces `dispatchPrecondition(condition: .onQueue(.main))` — always invoke it on the main queue.
  - Keep `AppRootView` hit-testing strictly gated when overlays (such as `ProfileView`) cover underlying root pages so touches cannot bleed through to obscured navigation buttons.
  - Avoid mutating `UIWindow.overrideUserInterfaceStyle` synchronously inside an active iOS 26 SwiftUI `Menu` dismiss transition (prefer anchored overlays for live theme switching).
- **Adaptive layouts & accessibility**:
  - Preserve Duo split/foldable layout support (`lobsterDuoEnabled`, `LobsterAdaptiveColumns`, `lobsterDuoPageInset()`), Dynamic Type (`sizeCategory.isAccessibilityCategory`), VoiceOver labels, and existing `.accessibilityIdentifier(...)` hooks.
  - Keep `zh-Hans.lproj/Localizable.strings` and `en.lproj/Localizable.strings` in sync for every user-facing string.

## 5. UI / UX Design Conventions

- **Restrained, monochrome high-contrast style** (inspired by modern AI clients such as ChatGPT & Manus):
  - Grouped settings / ledger / paywall canvas: Light `#F5F6FA`, Dark `#0B0C10`; elevated cards use `18pt` continuous corners with `0.5pt` `LobsterTheme.Colors.subtleBorder` and minimal shadow noise.
  - Use uniform, delicate monochrome SF Symbols (`17pt` regular) for list rows; reserve crisp iOS Blue (`#007AFF` / `#0A84FF`) for active toggle switches (`LobsterTheme.Colors.switchOn`) and subtle value badges.
  - Floating top-bar circular/capsule controls use `.lobsterGlassControl(in:)` (native `.glassEffect` on iOS 26+, frosted chrome fallback on iOS 15–25).
- **Interaction & motion discipline**:
  - Prefer **less is more**: avoid low-value toggles or extra confirmation clicks (settings like font size and theme apply immediately).
  - Use critically damped springs (`dampingFraction: 1.0`) for drawer and page pushes, and isolate transition animations so child view layouts do not inherit container springs.
  - Prevent post-refresh layout shifts by using fixed-height skeleton placeholders, per-account in-memory snapshot caching, and atomic `@MainActor` batch updates.
