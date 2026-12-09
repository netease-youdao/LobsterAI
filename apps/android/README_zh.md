# LobsterAI Android

[English](README.md)

LobsterAI Android 是 [LobsterAI 桌面端](https://github.com/netease-youdao/LobsterAI)的移动客户端。桌面端运行 Agent 和工具，Android 客户端通过 HTTPS 和 WebSocket 展示会话并发送命令。

## 开源版可以体验什么

公开构建包含 Compose 界面、本地交互、会话渲染、远控协议实现和测试。安装后可以体验首页和导航。设备发现、在线会话与远程命令需要有效账号和桌面授权。公开版使用 `auth-public` 提供的无登录实现，账号接口定义在 `auth-api` 中。

## 构建与测试

安装 Android Studio、JDK 17 或 21，以及 Android SDK Platform 36。模拟器或真机需要 Android 7.0（API 24）及以上版本。首次构建会从公开仓库下载 Gradle 和依赖。Android Studio 通常会自动配置 SDK 路径。命令行构建可设置 `ANDROID_HOME`，也可将 [local.properties.example](local.properties.example) 复制为本机的 `local.properties` 并设置 `sdk.dir`。

从仓库根目录进入 Android 工程，生成调试 APK 并运行单元测试。

```sh
cd apps/android
./gradlew -Plobster.build=public :app:assembleDebug :app:testDebugUnitTest
```

生成的 APK 位于 `app/build/outputs/apk/debug/app-debug.apk`，应用 ID 为 `com.example.lobsterai`。要启动应用，在 Android Studio 打开 apps/android 目录，完成 Gradle 同步，选择 **app** 配置和设备，点击 **Run**。

应用默认使用生产环境。要调试自己的测试 API，可在 `local.properties` 中将 `LOBSTER_TEST_API_ORIGIN` 设为 HTTPS 源地址，例如 `https://api.example.org`，重新构建后在应用内选择测试环境。有私有账号组件访问权限的开发者，可按扩展仓库 README 中的步骤构建内部版。

## 代码目录与贡献

| 路径 | 内容 |
| --- | --- |
| `app/src/main/` | Compose 界面、远控协议、本地状态和应用资源 |
| `auth-api/`、`auth-public/` | 账号接口与公开实现 |
| `app/src/test/`、`app/src/androidTest/` | JVM 单元测试和 Android 设备测试 |
| `third_party/` | 资源清单与第三方许可声明 |

提交改动前，运行相关测试和 `./scripts/audit_open_source.sh`。在当前目录运行 `./scripts/audit_staged_open_source.sh` 可检查已暂存的 Android 文件。仓库的 Husky 提交钩子也会执行此检查。

## 许可证

项目采用 [MIT 许可证](LICENSE)。随附资源的许可声明见 [Tabler Icons](third_party/tabler-icons/LICENSE)、[Heroicons](third_party/heroicons/LICENSE)、[KaTeX](app/src/main/assets/conversation-share/KATEX-LICENSE.txt)、[KaTeX 字体](app/src/main/assets/conversation-share/KATEX-FONTS-LICENSE.txt)及[首页标题字体](app/src/main/assets/licenses/home_heading_sc.txt)。
