# LobsterAI 鸿蒙版

[English](README.md)

这是 [LobsterAI 桌面端](https://github.com/netease-youdao/LobsterAI)的 HarmonyOS 客户端。桌面端运行 Agent 和工具，客户端通过 HTTPS 和 WebSocket 同步会话、发送指令并查看交付文件。

## 公开版范围

公开版使用示例包名 `com.example.lobsterai`。同意隐私协议后可进入首页、浏览界面和设置。默认账号实现不提供登录，客户端不发送行为统计。在线会话、设备发现和远控需要账号服务与桌面授权，订阅支付需要接入支付渠道。

## 构建与运行

使用 DevEco Studio 打开 `apps/harmony`，安装 HarmonyOS SDK 和原生编译工具链，同步后构建 **entry** 模块。支持 HarmonyOS 6.0（API 20）及以上的手机和平板。真机运行时请在本机配置自己的包名与签名。

新检出的工程默认构建公开版。配置好 DevEco Studio 命令行工具后，也可以从仓库根目录执行以下命令，直接使用 Hvigor 构建。

```sh
cd apps/harmony
hvigorw assembleHap --no-daemon
```

HAP 输出到 `entry/build/default/outputs/default/`，没有签名配置时只生成未签名包。

如果当前工程已配置内部扩展，请按扩展仓库的说明切回公开模式，或使用单独的干净检出目录。请勿提交本地签名、依赖源、扩展配置或生成的源码。

## 测试与提交检查

在 `apps/harmony` 下使用 Node.js 24 和 Git 运行。最后一条命令需要先完成 Debug 构建。

```sh
node scripts/audit-open-source.mjs
node --test tests/*.test.mjs
LOBSTER_HARMONY_BUILD="$PWD" node --test tests/fixtures/*-compiled.mjs
```

运行 `node scripts/audit-open-source.mjs --staged` 可单独检查已暂存文件。仓库的 Husky 提交钩子也会执行此检查。

## 代码目录

| 路径 | 内容 |
| --- | --- |
| `entry/src/main/ets/auth/` | 账号接口、公开实现和支付能力开关 |
| `entry/src/main/ets/pages/`、`components/`、`model/` | ArkUI 页面、组件、会话状态和远控协议 |
| `entry/src/main/cpp/` | 原生 WebSocket 客户端 |
| `hvigor/local-extension.ts` | 可选构建扩展，仅读取本机的 `.local/build.json` |
| `tests/` | 源码测试、编译后测试与示例数据 |

## 许可

项目采用 [MIT 许可证](LICENSE)。第三方许可见 [Tabler Icons](third_party/tabler-icons/LICENSE)、[Heroicons](third_party/heroicons/LICENSE)、[首页标题字体](entry/src/main/resources/rawfile/licenses/home_heading_sc.txt)、[markdown-it](entry/src/main/resources/rawfile/chat/LICENSE)、[Prism](entry/src/main/resources/rawfile/chat/PRISM-LICENSE.txt)、[KaTeX](entry/src/main/resources/rawfile/chat/KATEX-LICENSE.txt)、[KaTeX 字体](entry/src/main/resources/rawfile/chat/KATEX-FONTS-LICENSE.txt)及[原生 WebSocket 依赖](third_party/desktop-websocket/README.md)。
