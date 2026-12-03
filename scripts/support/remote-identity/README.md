# 完全删除 LobsterAI 数据时清理远程设备凭据

Windows 卸载器使用 `--delete-app-data` 时会在删除默认用户数据后自动清理对应的远程身份。普通卸载和升级保留原凭据。

macOS 拖走应用会保留用户数据。如果确实要清空默认配置，先退出 LobsterAI，在 Finder 中移除 `~/Library/Application Support/LobsterAI`，再于移走应用或重新启动前运行以下命令。命令仅处理该配置的远程身份目录及恢复备份产生的同配置身份目录。

```sh
/bin/sh "/Applications/LobsterAI.app/Contents/Resources/support/after-profile-removal.sh" --delete-app-data
```

保留历史任务或正在排查凭据故障时，请保留用户数据目录及配套凭据。
