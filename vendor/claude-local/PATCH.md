# Claude Desktop 本地模式依赖补丁

源码、运行资源和许可证来自 [ClaudeMom @ 4c3648c](https://github.com/BigPizzaV3/ClaudeMom/tree/4c3648cafae5eedd233217fb458bf243e2139e6c/crates/claude-local)。仅将工作区包元数据固定为原值，ZIP 依赖改用 9.0.5，以通过路径安全相关的 RustSec 公告。ZIP 条目的名称采用新版本的可失败读取接口，其余源码不变。根清单通过 Cargo 的 Git 源 patch 选择此目录。

上游升级 ZIP 并通过安全门禁后，应删除此目录及根清单的 patch，恢复直接使用对应上游提交。补丁存在期间，更新官方 pin 时必须同时更新副本和来源记录。
