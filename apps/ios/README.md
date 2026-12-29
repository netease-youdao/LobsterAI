# LobsterAI iOS

[简体中文](README_zh.md)

LobsterAI iOS is the mobile companion to [LobsterAI Desktop](https://github.com/netease-youdao/LobsterAI). The desktop runs the agents. The iOS client is designed to view sessions, follow task progress, and send commands to authorized computers.

**Public build availability.** You can run the app in guest mode, explore the interface, and run the client tests. This build ships without account sign-in. Device discovery, remote sessions, and other account-backed operations require an authenticated integration. Client telemetry is off by default.

## Quick start

1. Install Xcode with the **iOS 27.1 SDK or later**. The project has been verified with **Xcode 27.2**. The app deployment target is **iOS 15.0**.
2. Install Ruby and Bundler. The lockfile uses Bundler `1.17.2` and CocoaPods `1.12.1`. Clone this repository using its **Code** menu, then enter the checkout directory.
3. Install the public dependencies and open the workspace.

```sh
cd apps/ios
bundle install --path vendor/bundle
LOBSTER_BUILD=public bundle exec pod install --deployment
open LobsterAI.xcworkspace
```

In Xcode, select the `LobsterAI` scheme and an installed iOS simulator, then choose **Run**.

For a physical device, create `Config/Local.xcconfig` with your own bundle identifier and signing team. Trust your Mac and enable Developer Mode on the device.

```xcconfig
LOBSTER_BUNDLE_IDENTIFIER = com.example.myapp
LOBSTER_DEVELOPMENT_TEAM = YOUR_TEAM_ID
```

## Tests

Run the shared `LobsterAITests` scheme on an installed simulator. Run `xcrun simctl list devices available` and replace `SIMULATOR_UDID` below with a device ID from the list.

```sh
xcodebuild test \
  -workspace LobsterAI.xcworkspace \
  -scheme LobsterAITests \
  -destination 'platform=iOS Simulator,id=SIMULATOR_UDID'
```

### Keep the screen awake during UI automation

Launch a Debug build with `--automation-keep-awake`. The scheduled task UI tests already pass this argument. For a dedicated Release test build, add `OTHER_SWIFT_FLAGS='$(inherited) -DLOBSTER_UI_TESTING'` to that build only. Standard Release builds ignore the argument.

For Appium, merge these capabilities into the iOS session and delete the session when done. A fresh process receives the launch argument. Ending the session terminates that process and preserves app data.

```json
{
  "appium:noReset": true,
  "appium:forceAppLaunch": true,
  "appium:shouldTerminateApp": true,
  "appium:processArguments": { "args": ["--automation-keep-awake"] }
}
```

The app restores the previous idle timer setting when the scene becomes inactive and reapplies the override when it returns. This does not change system Auto-Lock or unlock a locked phone.

## Development and contributions

For an iOS-only checkout, run the following once from the repository root to enable the staged-file audit. If you use desktop Husky or custom Git hooks, keep that setup and call `apps/ios/.githooks/pre-commit` from your existing pre-commit hook if needed.

```sh
cd "$(git rev-parse --show-toplevel)"
hook=$(git rev-parse --git-path hooks/pre-commit)
if ! git config --get core.hooksPath >/dev/null && [ ! -e "$hook" ] && [ ! -L "$hook" ]; then
  mkdir -p "$(dirname "$hook")"
  printf '%s\n' '#!/bin/sh' 'exec apps/ios/.githooks/pre-commit' > "$hook"
  chmod +x "$hook"
fi
```

- [Remote-control protocol](docs/remote-control.md) describes version negotiation, session reads, and file delivery.
- [Duo layout](Config/DUO-ADAPTATION.md) describes adaptive layout and simulator checks.
- [Client telemetry and privacy](docs/privacy.md) explains the opt-in behavior.
- [Model icons](docs/model-icons.md) describes the catalog mapping and icon assets.

Use the repository’s **Issues** tab for bugs and feature requests. For UI pull requests, include before-and-after screenshots with sample data. For protocol and recovery changes, describe compatibility and include the relevant test results. Share only redacted log excerpts in public issues.


Authorized developers can use the [extension build instructions](docs/extension.md) in a separate development checkout.

## License

The project uses the [MIT License](LICENSE). Third-party code and assets retain their respective licenses.
