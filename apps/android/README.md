# LobsterAI Android

[简体中文](README_zh.md)

LobsterAI Android is the mobile client for [LobsterAI Desktop](https://github.com/netease-youdao/LobsterAI). The desktop runs the Agent and its tools. The Android client displays conversations and sends commands over HTTPS and WebSocket.

## What you can run

The public build includes the Compose UI, local interactions, conversation rendering, remote protocol implementation, and tests. You can launch it and explore the home screen and navigation. Device discovery, live sessions, and remote commands require an authenticated account and desktop authorization. The public build uses the sign-in fallback in `auth-public`. The account interface is defined in `auth-api`.

## Build and test

Install Android Studio, JDK 17 or 21, and Android SDK Platform 36. Use an emulator or device running Android 7.0 (API 24) or newer. The first build downloads Gradle and dependencies from public repositories. Android Studio normally configures the SDK path. For a command-line build, set `ANDROID_HOME` or set `sdk.dir` in a local copy of [local.properties.example](local.properties.example) named `local.properties`.

From the repository root, enter the Android project and run:

```sh
cd apps/android
./gradlew -Plobster.build=public :app:assembleDebug :app:testDebugUnitTest
```

The APK is written to `app/build/outputs/apk/debug/app-debug.apk` with application ID `com.example.lobsterai`. To launch it, open the apps/android directory in Android Studio, sync Gradle, select the **app** configuration and a device, then choose **Run**.

The production environment is selected by default. To use your own test API, set `LOBSTER_TEST_API_ORIGIN` in `local.properties` to its HTTPS origin, such as `https://api.example.org`, rebuild, and select the test environment in the app. Developers with access to the private account integration can follow the build instructions in the extension's README.

## Where to contribute

| Path | Contents |
| --- | --- |
| `app/src/main/` | Compose screens, remote protocol, local state, and bundled resources |
| `auth-api/`, `auth-public/` | Account interface and public implementation |
| `app/src/test/`, `app/src/androidTest/` | JVM unit tests and Android device tests |
| `third_party/` | Asset manifests and third-party notices |

Before submitting changes, run the relevant tests and `./scripts/audit_open_source.sh`. Run `./scripts/audit_staged_open_source.sh` from this directory to check staged Android files. The repository’s Husky pre-commit hook also runs this check.

## License

The project uses the [MIT License](LICENSE). Bundled assets carry their own notices for [Tabler Icons](third_party/tabler-icons/LICENSE), [Heroicons](third_party/heroicons/LICENSE), [KaTeX](app/src/main/assets/conversation-share/KATEX-LICENSE.txt), [KaTeX fonts](app/src/main/assets/conversation-share/KATEX-FONTS-LICENSE.txt), and the [home screen heading font](app/src/main/assets/licenses/home_heading_sc.txt).
