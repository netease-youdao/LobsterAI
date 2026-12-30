# LobsterAI iOS

[English](README.md)

LobsterAI iOS 是 [LobsterAI 桌面端](https://github.com/netease-youdao/LobsterAI)的移动客户端。Agent 在桌面端运行，iOS 客户端用于查看会话、跟进任务进度，并向已授权的电脑发送指令。

**公开版可用范围。** 可以以访客身份运行应用、查看界面并执行客户端测试。公开版未接入账号登录，设备发现、远程会话及其他账号功能需要接入鉴权。客户端行为统计默认关闭。

## 快速开始

1. 安装带 **iOS 27.1 或更新 SDK** 的 Xcode。工程已使用 **Xcode 27.2** 验证，应用最低运行版本为 **iOS 15.0**。
2. 安装 Ruby 和 Bundler。锁文件使用 Bundler `1.17.2` 和 CocoaPods `1.12.1`。从本仓库的 **Code** 菜单克隆后，进入检出目录。
3. 安装公开依赖并打开工作区。

```sh
cd apps/ios
bundle install --path vendor/bundle
LOBSTER_BUILD=public bundle exec pod install --deployment
open LobsterAI.xcworkspace
```

在 Xcode 中选择 `LobsterAI` Scheme 和已安装的 iOS 模拟器，然后点击 **Run**。

如需使用真机，新建 `Config/Local.xcconfig`，填写自己的 Bundle Identifier 和签名团队。在设备上信任当前 Mac，并开启开发者模式。

```xcconfig
LOBSTER_BUNDLE_IDENTIFIER = com.example.myapp
LOBSTER_DEVELOPMENT_TEAM = YOUR_TEAM_ID
```

## 运行测试

使用共享的 `LobsterAITests` Scheme。执行 `xcrun simctl list devices available`，将下方的 `SIMULATOR_UDID` 替换为列表中的设备 ID。

```sh
xcodebuild test \
  -workspace LobsterAI.xcworkspace \
  -scheme LobsterAITests \
  -destination 'platform=iOS Simulator,id=SIMULATOR_UDID'
```

### 自动化测试期间保持亮屏

用 `--automation-keep-awake` 启动 Debug 包。定时任务 UI 测试已自动传入该参数。若用 Release 配置单独打测试包，仅在这次构建时加上 `OTHER_SWIFT_FLAGS='$(inherited) -DLOBSTER_UI_TESTING'`。常规 Release 包会忽略该启动参数。

使用 Appium 时，将以下配置合入 iOS 会话，测试结束后删除会话。新启动的进程会收到参数。结束会话会终止测试进程并保留应用数据。

```json
{
  "appium:noReset": true,
  "appium:forceAppLaunch": true,
  "appium:shouldTerminateApp": true,
  "appium:processArguments": { "args": ["--automation-keep-awake"] }
}
```

测试进程失去焦点时会恢复先前的自动锁屏行为，回到前台后再次保持亮屏。此功能不会修改系统的自动锁定设置，也不能解锁已锁定的手机。

## 开发与贡献

仅开发 iOS 时，可在仓库根目录运行以下命令启用提交审计。已启用桌面端 Husky 的检出目录会自动执行审计。已有自定义钩子时，可在原 pre-commit 中调用 `apps/ios/.githooks/pre-commit`。

```sh
cd "$(git rev-parse --show-toplevel)"
hook=$(git rev-parse --git-path hooks/pre-commit)
if ! git config --get core.hooksPath >/dev/null && [ ! -e "$hook" ] && [ ! -L "$hook" ]; then
  mkdir -p "$(dirname "$hook")"
  printf '%s\n' '#!/bin/sh' 'exec apps/ios/.githooks/pre-commit' > "$hook"
  chmod +x "$hook"
fi
```

- [远控协议](docs/remote-control.md)说明版本协商、会话读取和文件交付。
- [Duo 布局](Config/DUO-ADAPTATION.md)说明折叠适配与模拟器验证。
- [客户端行为统计与隐私](docs/privacy.md)说明默认值和用户设置。
- [模型图标](docs/model-icons.md)说明目录映射与图标资源。

在仓库的 **Issues** 页面提交问题和功能建议。界面改动请附使用示例数据的前后截图。涉及协议或恢复逻辑的改动，请说明兼容性并附相关测试结果。公开 Issue 中仅附脱敏后的相关日志片段。


授权开发者可参阅[扩展构建说明](docs/extension.md)，在独立检出目录中配置内部依赖和真机签名。

## 许可证

本项目采用 [MIT License](LICENSE)。第三方代码和资源分别适用各自的许可证。
