# 页面埋点业务回归

运行 `python3 scripts/page-analytics-regression/run.py`；需要 macOS Swift 编译器。

提取生产 `RemoteAgentSettingsStore` 与 `StorageSpaceModel`，替换远端和磁盘服务为可控夹具；保留真实统计操作对象、事件验证和 reporter。在关闭、正常、HTTP 403 与标识存储失败四种模式执行相同业务断言，验证请求次数、保存内容、迟到/重复回调、忙碌/部分失败和生命周期释放。夹具不联网、不清理用户文件、不修改远端设置。

共享支持为 `../analytics_regression_support.py`。它替换 AppAnalytics 桥接，不能证明完整生产开关/身份行为；完整桥接和生产隐私开关由 `../rlog-preference-regression/run.py` 覆盖。后者支持 `--physical --device <UDID> --team <TEAM>`，使用独立 bundle 和拦截全部 HTTP 的 URLProtocol。
