# Codex3N 运行实现

记录管理器生命周期、配置安装和注入拼装的当前入口。上游同步与发布步骤见[维护流程](maintenance.md)。

发布脚本在参数声明后统一控制台与管道输出为 UTF-8，中文失败信息不受原控制台代码页影响；`release.test.ts` 覆盖 UTF-8 和 GBK（936）环境下的失败拦截。

管理器路由副标题从 `App.tsx` 经 `route-subtitle.ts` 提供；外链命令从 `commands.rs` 经 `commands/external_url.rs` 注册。两处沿用原入口，不增加独立监听或重复命令。

## 管理器加载和后台刷新

网关总览为启动页；管理器沿用上游分节行式布局。网关和拓展页面由各组件读取自己的状态，个人版 `manager-loading.ts` 仍是原有页面任务的唯一编排入口。设置与关于合并到整体设置，安装维护并入 Codex 设置；旧路由通过同一 `navigate` 归一化。托盘快捷面板和 Computer Use 预览通过 `main.tsx` 的 hash 分流，不运行第二个主 App。

托盘快捷面板右上角的关闭按钮调用现有 `tray_panel_action("hide")`，只收起面板，保留后台服务；页脚“退出 Codex++”调用 `"quit"`，走统一应用退出入口。按钮点击回归见 `tray-panel-model.test.ts`。

轻量模式默认关闭，整体设置和托盘右键共用 `set_lightweight_mode_enabled`，沿用 `gateway.json::lightweightOnClose`。开启并保存成功后立即收起主窗口，3 秒后释放 WebView；下次启动不创建主窗口，托盘、helper 与网关继续运行。托盘开启经 `codex-plus-lightweight-mode-requested` 交给已有界面确认草稿，取消不改开关；关闭开关取消待释放任务。托盘打开、Dock 和外部唤起共用 `build_main_window`，恢复尺寸、最大化和隔离数据目录，模式保持开启，关窗后再次释放。快捷面板处理请求时可在后台临时重建界面，完成后释放。「退出程序」仍停止后台服务。

开关的写盘、缓存和事件通知由 `MODE_UPDATE_LOCK` 串行化，前端按事件修订隔离迟到的初读和保存响应，连续点击不重复提交。保存失败保留原状态，损坏配置的重读不覆盖缓存，语言切换保留勾选项；`manager.lightweight_mode` 只记录开关值及 `set`／`refresh` 来源。个人设置仍手动保存；保存遇到修订冲突时读取最新设置，按提交时基线合并用户编辑和已轮换凭据，只重试一次。设置事件同步修订号时也采用新凭据，用户手动改过的凭据和其他草稿保留。再次冲突保留草稿，不循环提交；`issue-repair-ui.test.ts` 与 `claude-extensions-navigation.test.ts` 验证真实回调。

轻量模式回归见 `lightweight-mode.test.ts`、`tray-panel-model.test.ts` 与 Windows 下 `lightweight::tests`，覆盖草稿取消、迟到响应、重复点击、并发保存、菜单勾选及损坏配置。`scripts/lightweight-live-probe.mjs <debug 管理器 exe>` 使用临时状态目录、独立端口与假网关凭据验证后台启动、窗口释放和唤起、网关存活及重启持久化；不操作真实会话和凭据，不代替真实托盘点击与 macOS、Linux 验收。`CODEX_PLUS_MANAGER_TEST_DEBUG_PORT` 仅在 Windows debug 构建且显式设置隔离状态目录时生效，正式包不读取。

2026-11-04 Windows 隔离探针通过后台启动、立即收起并释放窗口、唤起重建、网关持续返回 200 和完整重启后的开关持久化。成功记录位于系统临时目录 `codex3n-lightweight-live-yZhZmf`，测试进程已退出；早期使用 WebView2 环境调试参数的探针超时，未计为通过。上下文与压缩弹窗在 400/1280px、模型菜单在 310/400px 的隔离浏览器验证通过，包含深浅主题、键盘导航及保存载荷。真实托盘鼠标点击与 macOS、Linux 窗口行为未实测。

同轮低并发 workspace 全量测试通过（4,497 项成功、38 项忽略），管理器前端全量测试通过（1,828 项成功、2 项跳过）；Rust 格式、workspace 编译、管理器类型、生产构建和注入拼装检查通过。原始日志保存在系统临时目录 `codex3n-context-workspace-complete.log`、`codex3n-context-manager-final.log`；此前夹具失败与 WebView2 调试入口超时的日志保留，不计入成功结果。仅本地验证，未发布或替换安装版。

- `apps/codex-plus-manager/src/manager-loading.ts` 是启动和页面加载任务的唯一编排入口。公共初始化并行发起；设置首次加载可能导入本机供应商，所以工具摘要等设置完成后再读。会话、供应商扫描和环境检查进入对应页面才加载。
- 页面内独立请求并行；会话供应商默认选择等待设置完成，脚本市场保留“设置 → 市场 → 库存”顺序，皮肤本地状态不等待远端市场。快速切页后不再发起旧页面的后续批次，启动和页面读取的旧设置响应不能覆盖已编辑的草稿。
- 工具栏在本地设置初始化后读取，与概览请求并行。语言经用户偏好保存成功后通知 React 原地更新，保留页面草稿；回归见 `manager-loading.test.ts`、`issue-20261018.test.ts`。上游启动 effect 的工具栏修复已由此入口覆盖。
- `App.tsx` 的启动和 `navigate` 共用 `managerPageLoaders`，并用导航 revision 阻止旧页面启动后续批次。会话页在供应商读取后补读索引修复报告。
- `use-manager-lifecycle.ts` 负责窗口可见性和事件接线，`manager-lifecycle.ts` 负责请求合并与定时调度。`App.tsx` 保留页面、业务状态和操作回调，不另放一套启动 effect、导航任务分支或 1.2 秒待处理轮询。
- Codex 进程状态每 5 秒通过同一可见性队列调用 `codex_app_running`，状态变化才补读概览；慢请求不重叠，隐藏或销毁后旧响应失效。`main.tsx` 先初始化持久化偏好，再动态加载 App；旧 WebKit 兼容层先于组件执行，渲染异常由启动错误边界展示。
- 后端 `apps/codex-plus-manager/src-tauri/src/lib.rs` 在显示、聚焦、最小化和隐藏时发送窗口事件：`manager-visibility-changed` 的布尔载荷表示实际可见状态；`manager-navigation-requested` 通知检查待处理导航、供应商导入和皮肤链接。macOS 隐藏时切到 `Accessory` 激活策略，Dock Reopen 和外链唤起显示窗口时恢复 `Regular`。失焦不等于隐藏，导航通知也不等于显示成功。
- 待处理文件有跨进程写入，因此可见时保留 30 秒兜底，窗口恢复后立即补读。隐藏时暂停待处理检查和微信页面状态；微信后台连接服务、用户已发起的扫码登录继续运行，避免丢失后端已保存凭据并消费二维码的确认结果。已发出的调用不能强制取消，旧微信状态响应不会覆盖恢复后的状态。
- 统一应用启动时经 `start_weixin_connect_from_saved_settings` 恢复已启用的微信连接。`resume_existing_codex_background` 恢复已有 Codex，登录时启动、打开管理器时启动分别由保存的启动选项决定；默认不自动启动。用户再次打开时沿用单实例聚焦入口，不重复创建窗口。CLI 选择在非 Windows 优先验证包内 CLI，失败再尝试独立安装的 CLI。
- `weixin-qr-polling.ts` 是扫码轮询的唯一调度入口，复用 `createVisibleRefresh`，但不绑定窗口可见性。等待和已扫码每次响应完成后隔 1 秒补查；确认、过期、业务失败或请求异常均停止，异常只提示一次，不自动重试。新二维码或取消会销毁旧任务，未返回结果与错误都不再提交。
- 扫码确认后先补读设置和连接状态，再提交二维码终态，避免 effect 清理使补读失效。每次异步返回均检查当前任务；补读期间编辑过的设置草稿不被覆盖。验证见 `weixin-qr-polling.test.ts` 的慢请求、销毁、重新登录和终态测试。
- 浏览器验证使用真实 React 页面配合 Tauri 官方 IPC mock，覆盖供应商切换、复制、删除、拖拽排序，以及扫码确认、重新扫码和过期提示；mock 数据不代表真实微信登录或原生文件写入已实测。后端命令由 Rust 集成测试验证。日常界面验证优先使用浏览器，不通过 Windows 桌面自动化占用用户输入。
- 页面布局跟随上游，按需读取与个人版生命周期入口保持一致。按需加载意味着第一次进入某页面才开始对应检查；如果跨进程唤起没有产生窗口事件，待处理链接会等到下一次兜底或窗口恢复时出现。

验证：前端 `manager-loading.test.ts`、`manager-lifecycle.test.ts`、`manager-window-lifecycle.test.ts`、`manager-navigation.test.ts`；后端窗口契约见 `apps/codex-plus-manager/src-tauri/tests/windows_subsystem.rs`。重点检查慢请求、连续事件、隐藏恢复、监听销毁和启动导航竞态。

## 后端连接恢复

`apps/codex-plus-launcher/src/recovery.rs` 的恢复控制器与宿主运行线程同寿命，独立于 session 的 helper 和桥接。`codex-plus-core::recovery` 提供环回 HTTP 传输与独立 binding 的页面入口；页面通过注入时的 `__CODEX_PLUS_RECOVERY__` 取得临时端点、令牌与实例 ID，不经设置文件或业务桥接发现。

原生页面的网络策略会阻止任意环回端口请求，因此优先通过宿主运行时单独维护的恢复 binding 访问同一控制器。该 binding 使用独立回执名称与 CDP 连接，同样核对令牌、实例和固定路由；业务重注入或 session 结束不销毁它，不放宽原生 CSP。环回 HTTP 入口供允许本机请求的宿主使用。

自动恢复、手动重连和桥接 watchdog 共用单飞与 10 秒起步、最多 300 秒的退避；手动请求可绕过退避，恢复进行中返回同一忙碌状态。桥接与设置读取均成功才显示已连接，持续健康 60 秒后清除退避。单纯发出请求只提供从首次失败起最多 30 秒的宽限，不无限延长健康时间。

恢复前核对启动时绑定的 CDP browser ID，注入重试继续复查。session 仍在时只补回缺失服务与桥接；session 线程已结束时通过原运行命令队列附加同一实例，不启动或终止官方 App、不刷新页面或重发消息。显式停止、退出宿主会撤销恢复目标；宿主不可达时页面提示打开 Codex3N，不自动唤起。

`launcher/backend_services.rs` 是 helper 和 watchdog 的共用实现，启动与恢复均调用它。注入页由 `40-backend-settings.js` 管理状态和恢复任务，重注入清理旧心跳、启动重试及恢复请求；设置读取和回执按代次隔离。验证入口为 `backend-recovery.test.ts`、核心恢复 HTTP 测试、启动器恢复测试及 `cdp_bridge` 健康判断测试。

2026-10-26 Windows 官方 App 26.1013.3656.0 的空闲隔离实例验证：删除业务桥接后，手动重连约 2.6 秒恢复；将业务桥接改为持续无回包后，自动恢复约 45 秒。两次均保持原页面 ID、`performance.timeOrigin` 和内存标记，未发送消息。无令牌与错误 Origin 的 HTTP 请求返回 403。400/1146 px 的 Edge 夹具覆盖状态、重连禁用、键盘与焦点恢复，入口为 `scripts/backend-recovery-ui-smoke.mjs`；真实隔离实例探针为 `scripts/backend-recovery-live-probe.mjs <临时目录> <实际调试端口>`，结束后仍须按身份清理测试主进程。测试实例及探针已结束；正在生成的真实任务、macOS、Linux 尚未实机验证。

## 管理器代码分层

`App.tsx` 只保留 `App()`、业务状态与操作回调，以及仍与其强耦合的页面；可独立成页的部分按需外移，避免单文件继续膨胀：

- 页面组件沿用上游现有边界：`ManagementPages.tsx` 提供 MCP 管理，`ManagementExtra.tsx` 提供 Skills，`ProjectSessionPage.tsx` 是 Codex 会话页的唯一入口，挂载 `App.tsx::SessionMaintenance`。Grok 与微信页面跟随上游回到 `App.tsx`，旧独立文件已删除；Claude 会话页仍为 `screens/ClaudeSessionsScreen.tsx`。
- Skills 后端命令由 `commands.rs` 实现，统一注册到 `lib.rs` 的 `generate_handler!`。页面首次进入调用 `list_installed_skills` 只读本地目录，手动刷新调用 `refresh_skill_catalog` 拉取远端清单；安装、更新、启停、卸载、备份恢复与删除、仓库保存与删除共用这一入口。注册回归见 `skills_commands_are_registered_with_tauri`，检查全部 10 个命令均只注册一次。
- Skills 进入及重新进入页面复用 `skill-catalog.json` 与本地安装状态，不自动联网；手动刷新在前端及后端合并进行中的请求，最多并发两个仓库，单库失败沿用其缓存并报告错误，刷新期间已删除或停用的仓库不回填。ZIP 下载在读取响应头及每块数据时检查 64 MiB 上限，无长度头也不能无限缓冲。
- Skills 安装、启停和仓库保存共用同步操作锁，开始写入即隔离较早的目录刷新和检查结果；卸载页面后不提交写操作结果或提示。目录刷新的迟到错误同样失效。
- Skills 下载在锁外执行，提交前复核仓库、安装代次、源目录和 Agent 副本；目标子树只提取一次。共享路径去重，跨卷备份使用目标卷暂存并保留可恢复内容。刷新继续合并同一请求、最多并发两个仓库，`skill-catalog.json` 保留磁盘缓存；发布缓存前核对仓库及请求代次。GitHub 请求沿用上游的代理隔离、空闲/总超时与 64 MiB 流式限额，ZIP API 适配个人安全依赖。
- Skills 的版本、原位更新、来源关联、重复副本和备份由上游 `skills/{local_versions,in_place_update,source_match,backup_usage}.rs` 管理。`ManagementExtra.tsx` 复用跨页面缓存和在途请求，首次进入只读本地，仓库目录由用户在发现页刷新；本地扫描与仓库刷新独立计数，迟到响应不能覆盖写操作，库存或备份读取失败保留上次成功视图。
- 单个安装位置无法比较时保留其他版本，并将该位置的 `revision`、`modifiedAtMs` 置空、返回 `comparisonError`；界面禁用该位置的危险操作，完整同步必须先解决比较错误。备份导出拒绝受管源、备份目录、共享目录及其链接别名，普通目标仍使用原备份与原子写入规则。
- 跨页面复用的展示原语放 `src/components/ui/manager-primitives.tsx`；默认设置放 `src/lib/default-settings.ts`。
- 外移模块只能 `import type ... from "../App"`，**不得在运行时从 `App.tsx` 取值**，否则形成循环依赖。需要新类型的可见性时给 `App.tsx` 的类型加 `export`。
- 后端 Tauri 命令按业务拆到 `apps/codex-plus-manager/src-tauri/src/commands/`（现为 `shared.rs`、`dream_skin.rs`、`provider_import.rs`）：`commands.rs` 用 `mod X; pub use X::*;` 汇总，`lib.rs` 的 `generate_handler!` 仍写 `commands::<命令名>`，不需要改。子模块内用 `use super::{...}` 取父模块项，需被父模块测试引用的私有项放宽为 `pub(super)`。
- 拆分时必须同步更新**按源码文本/AST 切片**的测试路径（如 `dream-skin.test.ts`、`renderer-inject.test.ts`、`commands.rs` 内的切片测试）以及 `tools/i18n-verify.mjs` 的 `SRC_FILES` 清单，断言语义保持不变。

## 配置和安装维护

`resident_helper.rs` 在管理器进程托管常驻协议代理及 Claude 听写服务，结束 Codex 会话不关闭它。启动与恢复经 `launcher/backend_services.rs::start_helper_runtime` 复用相同端口；会话收尾仅删除自己端口的听写凭据。请求体上限从 `helperMaxRequestBodyMib` 读取，默认 128 MiB，范围 32–512 MiB，环境变量优先；恢复通道仍独立限制 8 KiB 请求和 1 KiB 正文。

| 上游入口 | 当前入口 | 行为与回归 |
| --- | --- | --- |
| `launcher.rs::start_helper`、`start_bridge_watchdog` | `launcher/backend_services.rs` | 常驻 helper 复用、macOS/Windows 桌宠与单份 watchdog；常驻 helper 集成测试、恢复服务测试 |
| `App.tsx` 内类型和默认值 | `provider-types.ts`、`lib/default-settings.ts` | 代理重试、旁支保存、轮次回退、Work 视图和模型跟随共用配置；类型检查、设置测试 |
| 上游 `App.tsx` 供应商编辑函数 | `relay-profile-editing.ts`，管理器与 `42-provider-editing.generated.js` 共用 | 默认设置与上下文选择通过 `configureRelayProfileEditing` 提供；类型只引用 `provider-types.ts`，不反向依赖 App |
| 上游管理器内置拓展与服务配置迁移 | Codex 设置页 `40-backend-settings.js`、`46-service-settings.js`；个人管理器保留原增强页签 | 两端复用同一设置存储和清单，管理器保持手动保存及提示词工具配置；服务密钥只接受写入和已配置标记 |
| `App.tsx` 新增使用模式、Statsig 设置与账号引用 | 同一共用类型与默认值；`routes.rs` 仅公开 Statsig 布尔开关 | 使用模式和原生账号变化经既有设置事件同步修订号，其他草稿保留；翻译扫描和设置回归 |
| `App.tsx::ClaudeLocalConfig`、本地模式及上报用量默认值 | `provider-types.ts`、`lib/default-settings.ts`；页面仍在 `App.tsx` | `claudePatch` 接入原导航，Claude 独立会话页保留；设置事件只同步对应字段与修订号 |
| `App.tsx` 的上下文解析函数 | 上游 `context-config-text.ts`，由原 App 调用 | MCP 按 ID 累积，多级子表归属不变；残缺条目不覆盖 live；上下文与配置回归 |
| `SessionRepairPanel`、旧 `SessionPage` | `App.tsx::SessionMaintenance`、`ProjectSessionPage.tsx` | 全库搜索、整项目选择、归档、删除保护与折叠维护区；会话和维护回归 |
| `commands.rs` 中待确认供应商导入 | `commands/provider_import.rs` | 读取、确认和取消共用指纹校验，支持网关供应商池；导入链接回归 |
| `scan()` 全量刷新 | `95-conversation-view.js`、`98-scan-schedule.js` | 旁支保存、回退及菜单清理接入原调度，保留输入法和隐藏门控；注入与性能回归 |

上游扩展内核的 `ctx.onScan` 注册表接入同一轻量/延迟扫描，卸载时撤销扫描项；菜单和 UI 插槽在隐藏或任务已排队时仍回收脱离节点。`codex/exchange` 请求链同时承载旁支保存与第三方中间件，个人性能计时包在同一发送入口外。`/backend/status` 的 `settingsRevision` 未变化时不再拉取设置；版本变化后成功读取才接受新修订号，恢复仍要求业务桥接和设置均可用。

`builtin_takeover.rs` 管理 Rust 侧内置拓展替换，读取继续复用设置缓存。扩展调度器在 `launcher/backend_services.rs::start_bridge_watchdog_runtime` 启动；核心与带数据服务的启动器都将扩展 preload 加入已有新文档脚本集合，恢复服务沿用原 browser 身份检查，不另建注入入口。

使用模式恢复在 `initializeManager` 的同一次设置读取完成后判定，未取得有效模式才弹问卷，不另起设置请求；“稍后设置”保存为全部功能。整体设置的配置体检沿用 `ConfigDoctorPanel.tsx` → `config_doctor_commands.rs::config_doctor_request` → `config_doctor.rs` 单一入口。本地规则只读，AI 解释默认关闭；模型来源为当前供应商、本机服务或自定义地址。独立配置存于状态目录 `config-doctor.json`，不参与主设置的手动保存。外链仍经过 `commands/external_url.rs` 的 HTTPS 精确站点白名单。页面和纯逻辑文案均纳入 `tools/i18n-verify.mjs`。

管理器拓展面板通过 `ExtensionManagerPanel.tsx` 与 `extension_panel.rs` 的随机令牌协议加载；面板拥有独立 CSP，主窗口仍拒绝内联脚本。协议只返回已注册 HTML，不接受文件路径。边界和清理见[安全文档](security.md#拓展与附件)。

`ComputerUsePage.tsx`、`computer_use_commands.rs` 提供上游 MCP 接入，独立于受管 Codex 会话；`cu_pip.rs` 与 `CuPipWindow.tsx` 负责单个悬浮预览窗口。设置更新事件只合并对应 Computer Use 字段和修订号，不覆盖其他表单草稿；翻译扫描包含接入页和预览组件。当前运行时定位依赖 macOS `.app` 内的原生 CU 与 Node，Windows/Linux 不会因编译成功获得同等能力。宿主授权、桌面控制与原生取流仍需在支持的平台实测。

- 启动链路在 `launcher.rs` 通过 `LaunchTimeline` 更新 `status.rs` 的 `phase/progress`，旧状态文件仍可读取。启动器的 `LauncherHooks::run_provider_sync` 同步失败时记录诊断并继续启动；自动消息索引修复在注入完成后进入后台执行。
- `src-tauri/src/main.rs` 提供唯一 GUI 二进制 `codex-plus-plus`；`apps/codex-plus-launcher` 作为库提供 `start`、`stop`、`shutdown` 和 `resume_if_running`。连续启动复用 session，重启依次停止 Codex、清理嵌入运行时并确认原生浏览器恢复，退出应用等待自有服务清理。保存的有效应用路径优先；MSIX 激活先核对包注册，再使用解析出的 AUMID 构造命令。
- macOS 打包唯一入口为 `scripts/installer/macos/build-universal.sh`：分别编译 x64/arm64，用 `lipo` 合并并验证双架构，再调用 `package-dmg.sh`。CI 和 Release 都产出 universal DMG；个人仓库沿用 ad-hoc 签名，未经过 Apple 公证。脚本仍支持通过 `MACOS_SIGNING_IDENTITY` 和 `MACOS_NOTARY_PROFILE` 启用正式签名与公证。

验证：启动器同步降级测试、核心 `app_paths.rs` / `watcher.rs` / `status.rs` 单测，以及 `tests/launcher.rs`、`tests/updater.rs`；DMG 生命周期由 `macos-dmg.test.ts` 执行模拟磁盘命令，真实双架构构建和 bundle 检查由 macOS CI 执行。

安装维护页通过 `set_watcher_enabled` 统一开机启动开关，保留检查和修复快捷方式。macOS 写入用户 LaunchAgent，卸载使用 `launchctl bootout` 后删除 plist；Windows 沿用已有启动项管理，Linux 显示不支持。管理器移除 `install_entrypoints` / `uninstall_entrypoints` IPC 注册，外链只由 `commands/external_url.rs` 注册。

`codexAppAutoTakeover` 默认关闭，`codexAppAutoTakeoverWhenActive` 默认为 `defer`；macOS 与 Windows 的自动接管守护由 `src-tauri/src/auto_takeover.rs` 启停，通过启动器 `session_snapshot()` 判断已有受管会话。平台支持状态与输入采集使用同一目标判据。开关位于“安装维护”页，状态查询接入 `use-manager-lifecycle.ts` 的可见性队列，每 3 秒更新；离页、隐藏或关闭开关即停止，旧响应不提交。验证见 `auto-takeover.test.ts`、`manager-window-lifecycle.test.ts`、核心 `auto_takeover` 单测；真实平台的退出重开及登录项行为需单独验证。

自动接管的轻量心跳与进程探测独立调度：心跳最多间隔 2 秒，昂贵采集按策略的活跃 2 秒、静默 10 秒截止时间执行。设置保存会唤醒守护线程，快速关闭再开启继续保持单线程，停止可立即唤醒等待。每轮只取得一份缓存设置，用于开关、策略和 App 目录；仅在裸启动实例确实可能需要接管且采用 `defer` 策略时扫描活跃会话文件。

`probe_desktop_app_state` 在一次平台快照内判断主实例、端口与多开。Windows 的 `try_enumerate_processes` 和 macOS 的快照入口保留采集失败；无法读取命令行或实例代际时返回 `Unknown`，管理器 `appRunning` 为 `null`。手动接管、唤醒和退出前重新采样，保留原有宽限期、退避和重启额度。


上游新增的设置字段与聚合默认成员字段分别维护在 `provider-types.ts` 和 `lib/default-settings.ts`；`App.tsx` 使用同一类型和默认值。`SettingsStore::load` 的重入保护在解密后执行，嵌套读取保留解密与格式校验，只跳过归一化；`load_cached` 继续复用个人版缓存。验证见 `settings_load_recursion.rs` 与设置缓存、加密回归。

- 设置写入采用跨进程锁和唯一临时文件；损坏内容会报错并保留原件，禁止静默回退默认值或覆盖用户配置，保存时保护已有供应商列表。入口：`crates/codex-plus-core/src/settings.rs`；验证设置单元测试和迁移测试。
- **只读热路径用 `SettingsStore::load_cached()`**：按路径缓存 `Arc<BackendSettings>`，失效依据是 `mtime + len`；本进程 `save`/`update` 落盘后直接清条目，不依赖时间戳精度（Windows 系统时钟粒度约 15.6ms，同刻度连写会撞指纹）。代理各入口、启动器看门狗与注入脚本构造、`read_codex_model_catalog` 已切过去；**读-改-写路径（`relay_switch`、`provider_import`、`connect`）必须继续用 `load()`**，拿到过期快照会丢字段。
- **settings.json 里的 API Key 落盘加密**（`crates/codex-plus-core/src/secret_store.rs`）：文件名精确等于 `apiKey` 或以 `ApiKey` 结尾的字符串值（`relayApiKey`、`vlmApiKey`、`codexAppStepwiseApiKey`、`relayProfiles[].apiKey`、`tools.<tool>.relayProfiles[].apiKey`，未来新增的 `*ApiKey` 字段自动生效）以 `enc:v1:<base64url(nonce||ciphertext||tag)>` 的 AES-256-GCM 密文存储；`codexAppStepwiseApiKeyEnv` 这类**环境变量名**字段（以 `Env` 结尾）不是密钥，保持明文。加解密只在 `SettingsStore::load`/`save`/`update` 的落盘边界发生，内存中与调用方看到的仍是明文，老版本的明文配置照常读取、下次保存自动升级，没有额外的迁移命令。
- 32 字节主密钥交给系统凭据库：Windows 用 DPAPI 用户作用域加密后写设置目录旁的 `secret.key`（`CryptProtectData` + `CRYPTPROTECT_UI_FORBIDDEN`，只读属性尽力而为）；macOS 用 Keychain 通用密码项（service `dev.nk33.Codex3N`，account `settings-master-key`）。进程内只取一次，失败也缓存，避免中途换密钥导致「刚加密的马上解不开」。
- **注入页只接收公开设置白名单**：桥接 `/settings/get`、`/settings/set` 共用 `routes.rs::settings_payload_value`，供应商配置只给渲染需要的身份和模型信息；完整配置、认证快照、微信令牌、请求头和工具分片留在后端。管理器自己的编辑器仍能读取明文，详见[安全边界](security.md#注入页的设置下发)。
- 凭据库不可用（其他平台、DPAPI 失败、Keychain 拒绝等）时**不阻断保存**：该值按明文写入并记一条 `settings.secret_encryption_unavailable` 诊断日志（每进程只记一次）；`CODEX_PLUS_SETTINGS_NO_ENCRYPT` 为非空且不等于 `0`/`false` 时主动退回明文存储（与 `CODEX_PLUS_UPDATE_*` 逃生开关同风格）。读取时解不开的 `enc:v1:` 值按空串处理（不当成有效 key 用），记 `settings.secret_decrypt_failed`（只带字段路径，不带密文），并且**绝不改写或删除磁盘上的文件**（代码回退不等于数据回退）：修好凭据库或恢复 `secret.key` 后原文仍能读回；`update` 的读-改-写路径刻意保留解不开的密文，避免把用户已存的密钥写没了。
- **边界**：`authContents` / `configContents` 里内嵌的 key（例如 `{"OPENAI_API_KEY":"..."}`、`experimental_bearer_token`）本次**不在加密范围**，它们同时会被写成 Codex 自己的 `~/.codex/auth.json` / `config.toml`，那部分保持原样。
- 整体保存会从当前磁盘快照保留无法解密、且表单未填写新值的密钥；供应商及命名 Key 按稳定 ID 匹配，删除条目不复活。填写新值可替换原密文；正常可解密的字段仍允许清空。`secretDecryptionFailures` 只作为管理器读取警告返回，不落盘、不进入渲染桥接；修复凭据库后重启可恢复原密钥。
- 个人版更新源由 `crates/codex-plus-core/src/update.rs` 指向 Codex3N；同步上游不能把更新源改回官方。
- 自更新链默认两道保护且**失败关闭**：安装包必须通过 sha256 校验（优先用发布元数据里的 `sha256`/`digest`，缺失时回落到 release 里的 `SHA256SUMS.txt`，两者都拿不到就拒绝安装），目标版本必须高于当前版本（`-3n.N` 的 N 参与比较）。校验失败会删除已下载文件且绝不启动安装包。判定入口 `download_and_verify_update`；验证 `crates/codex-plus-core/tests/updater.rs`。
- 两个逃生开关默认关闭，放行时写诊断日志：`CODEX_PLUS_UPDATE_ALLOW_UNVERIFIED=1` 允许安装发布方未提供 sha256 的产物；`CODEX_PLUS_UPDATE_ALLOW_DOWNGRADE=1` 允许安装不高于当前版本的包。诊断关键字：`update.downgrade.rejected`、`update.verify.failed`、`update.verify.missing_checksum_rejected`。
- 校验和由 `.github/workflows/release-assets.yml` 的 `latest-json` job 产出：在安装包 job 全部结束后下载该 release 的全部产物、算 sha256，写 BSD 风格 `SHA256SUMS.txt` 并把每个产物的 sha256 填进 `latest.json` 的 asset 条目，最后同一次 `gh release upload --clobber` 上传两个文件；两文件必须成对更新，否则客户端失败关闭会拒绝更新。
- 安装失败须如实报告，Watcher 按安装实例处理进程，避免误杀其他安装。入口：`crates/codex-plus-core/src/install/` / `watcher.rs`；验证 `updater.rs`、`installers.rs`、`watcher.rs`。
- **启动器只跟随自己这次启动的 Codex 进程**：退出等待用 `owned_launcher_target_alive`（`launcher.rs`），只认本次 launch 直接拥有的进程（macOS 经 `watcher::find_macos_codex_processes_for_debug_port` 按调试端口精确匹配），机器上别的 Codex 进程不会让启动器一直占着原生浏览器监控。它与个人版「同一次安装才终止」的 `filter_killable_launcher_processes`（比对映像路径）互补：一个决定「该不该继续活着」，一个决定「该不该被终止」。
- **发往环回目标的请求显式禁用系统代理**：`reqwest` 的 `system-proxy` 特性在 `ClientBuilder::build()` 时**无条件**追加系统代理匹配器，再 `proxy()` 一个 `no_proxy` 规则也排除不掉。而 Windows 的 `ProxyOverride` 常见配置含 `127.*`，上游 hyper-util 把 `*.` 直接 `.replace("*.", "")` 得到无效条目 `127.`，且对 IP 字面量只查 IP 表而不做前缀匹配，于是发往 `127.0.0.1` 的请求仍被本机代理（如 Clash）接管：代理把请求转交远端节点后，远端去连它自己的 `127.0.0.1:<端口>`，连接被拒时本机代理回 **502**。本地 relay、把 `http://127.0.0.1:57321` 协议代理当供应商、本地 VLM / 模型目录探测都会因此失败。唯一可靠做法是按目标 URL 选 client，环回走 `reqwest::ClientBuilder::no_proxy()`（清空并禁用系统代理匹配器）。入口：`crates/codex-plus-core/src/http_client.rs` 的 `client_for_url` / `url_targets_loopback` / `direct_client`（VLM 侧为 `vlm_http_client_for_url`，connect/total 超时语义不变）。这是**有意绕开**系统代理，不是忽略用户的代理设置。
- **非环回目标仍然走系统代理**：只有 `url_targets_loopback` 判定为真的目标（`localhost`、`127.0.0.0/8`、`::1`）才切到直连 client，其余目标继续用 `proxied_client`。调用点按实际请求 URL 选择：`protocol_proxy.rs` 用 `endpoint`、`models_url(...)`、`chat_completions_url(...)` 派生出的那个值，`model_catalog.rs`、`sub2api.rs`、`relay_config::test_relay_profile`、`stepwise.rs` 同理。Skills 的目录下载仍使用公网 GitHub 地址。
- **client 按运行时、是否环回及 UA 池化复用**（`http_client.rs`）：同一运行时中相同 UA 与代理语义的请求共用 client，keep-alive 生效；VLM client 另按 connect/total 超时区分。连接任务属于原 Tokio 运行时，session 销毁后清空池子，避免重启时复用已停止的连接任务。系统代理只在 `build()` 时读取，连接类错误（`is_connect`/`is_request`）触发 `reset_client_pool()`，下一次请求重新读取代理。验证 `http_client.rs` 的真实 TCP 连接复用用例与 Stepwise 协议回退用例。
- 同一 client 池同时按代理环境变量及 CA 内容或文件指纹隔离，空闲连接最多保留 30 秒；供应商显式 `direct` 会禁用全部代理。连接被关闭后的重发沿用上游 1 秒窗口与剩余响应头预算，较晚断开的请求不自动重发。
- 会话快照、删除与撤销的数据保护见 [sessions.md](sessions.md)。
- **诊断日志复用文件句柄**（`diagnostic_log.rs`）：代理路径每个请求要写 4 条以上日志，原先每条都 stat（压缩检查）+ open + write + close。现在按路径缓存句柄，压缩检查看自维护的字节数、超 50MB 才 stat；`clear_diagnostic_log` 与压缩都会丢掉句柄（压缩是 temp + rename 换文件，旧句柄会写进被替换的那份）。句柄不带缓冲，写完立即可读，读日志的测试不需要额外 flush。
  每条记录连同换行一次 `write_all`，避免多个进程把记录与换行交错写入。

## 本地 helper 的请求边界

`crates/codex-plus-core/src/launcher.rs` 的 helper 是**无入站鉴权**的本地 HTTP 服务，并会用服务端保存的 API Key 代发上游请求。因此每个连接在路由分发之前都要过两道闸门（`handle_helper_connection`）：

- **对端必须是回环地址**，否则 403；绑定地址由 `helper_bind_host()` 决定，只有回环形式（`127.*`、`::1`、`localhost`）被接受。
- **来源必须落在注入目标的白名单内**：只放行本地主界面 `app://-` 与 ChatGPT 桌面页 `https://chatgpt.com` / `https://chat.openai.com`（`cdp.rs` 认定的可注入目标），并精确匹配以防前缀伪装；`Access-Control-Allow-Origin` 回显该来源，不再下发通配符。非浏览器调用（无 `Origin`）不受影响。
- **`null` 必须拒绝**：沙箱化 iframe、`file://`、`data:` 页面都序列化成 `null`，`<iframe sandbox srcdoc=…>` 即可伪造，所以它不能当成「本地页面」放行。代价是 `data:text/html` 类注入目标（预热的 quick-chat / 头像浮层）也拿不到服务——这些页面不渲染会话列表，正常不会调用 helper。
- **固定端口的让位窗口**：协议代理要占用写进 `config.toml` 的固定 `protocol_proxy_port`。重启时旧 helper 交还监听要一小会儿，所以 `required_fixed_helper_port` 先判定这次启动是否真要占它，管理器再用 `wait_for_fixed_helper_port` 等它可绑定：窗口内「被占用」和 Windows 暂时的 10013 都继续重试，窗口耗尽仍是 10013 才当成端口被系统永久保留并给出指引。个人版的 `relay_profiles_enabled` 门控在 `relay_protocol_proxy_enabled` 起点，关闭供应商配置时协议代理整体不生效，`required_fixed_helper_port` 随之返回 `None`；`fixed_helper_port_is_required_only_when_protocol_proxy_is_used` 单测因此要显式打开该开关。

两个逃生开关都默认关闭，只在注入脚本无法通过校验时临时使用，放行会写诊断日志：`CODEX_PLUS_HELPER_BIND` 配 `CODEX_PLUS_HELPER_ALLOW_REMOTE=1` 放开非回环绑定与对端；`CODEX_PLUS_HELPER_ALLOW_WEB_ORIGIN=1` 放行任意网页来源。同步上游时不得把闸门删回无条件 `Access-Control-Allow-Origin: *`。真机排查：在诊断日志里搜 `helper.rejected_web_origin`，其中 `origin` 字段就是被拒的真实来源；若出现预期外的值，先临时放行恢复功能，再改成共享令牌方案。验证：`launcher.rs` 的 `helper_*` 单测，以及 `tests/launcher.rs` 的 `default_helper_rejects_web_origin_requests` / `default_helper_omits_wildcard_cors_for_requests_without_origin`。

## 注入脚本

- renderer 的源码入口是 `assets/inject/renderer-inject/manifest.json` 所列分片，沿用上游结构；`node scripts/assemble-renderer-inject.mjs` 生成 `assets/inject/renderer-inject.js`，`--check` 校验漂移。`crates/codex-plus-core/src/assets.rs` 的 `RENDERER_SCRIPT` 用 `include_str!` 内联该产物，修改分片后须重新生成并一起提交。
- `conversation-performance.js` 是同一 `injection_script_with_settings` 的独立页面性能运行时，使用启动设置 `__CODEX_PLUS_PERFORMANCE_ENABLED__` 初始化；Codex 后端设置同步和乐观开关更新调用其 `setEnabled`。普通 ChatGPT 页面不会进入 Codex 增强 IIFE。Git worker 性能补丁、输入法门控和会话渲染规则见[界面增强](enhancements.md#增强设置保存)。
- 悬浮球的 `assets/inject/floating-panel/**` 是上游**既有**分片，沿用不变，由 `assets.rs` 的 `STEPWISE_SCRIPT` 用 `concat!` 拼装。分片不是模块：不带 `import` / `export`、不带自己的 IIFE 外壳，运行入口只有 `assets.rs` 一处。分片顺序**有意义**：整份脚本共享一个 IIFE 作用域，`const` / `let` 存在 TDZ。renderer 的粘贴修复块在 IIFE 之外（`"})();\n"` 之后），放进 IIFE 会随早返回守卫一起被跳过。
- `.gitattributes` 已把 `assets/inject/**/*.js` 固定为 LF；这些文件被 `include_str!` 内联，换行变化会改变注入内容。
- 前端按标记切片注入源码的回归测试统一走 `apps/codex-plus-manager/src/inject-fragments.ts`：`readRendererInjectSource` 读取生成产物，`readStepwiseSource` 按顺序拼回悬浮球分片。`renderer-inject.test.ts` 校验 renderer 分片与产物逐字节一致；`inject-fragments.test.ts` 校验悬浮球清单与 `assets.rs` 顺序及完整语法。
- 分片共享主 IIFE 作用域，边界可能落在函数或模板中间。`renderer-model-runtime.test.ts` 用 TypeScript AST 从完整产物提取主作用域的函数和状态声明再执行，覆盖目录刷新、白名单扫描、设置页命名 Key 切换和旧徽章清理，防止局部切片测试掩盖声明缺失或函数嵌套。
- 改注入脚本后跑 `cargo test --workspace`（`crates/codex-plus-core/tests/cdp_bridge.rs` 等按内容断言注入结果）与前端 `npm test`。
- **注入脚本在重试循环外只构建一次**：`injection_script_with_settings` 产出的字符串有几百 KB（皮肤图 base64 + 整份 renderer 脚本），`retry_injection` 现在构建一次并把 `&[String]` 传进 `try_inject` 复用；以前每次尝试都重建，配合上层最多 120 轮的注入重试会重复几百次。循环只有几秒，不需要在循环中途跟随设置变化。
- 插件市场解锁的补丁分散在四处宿主对象上：`Array.prototype.filter`、`window.dispatchEvent`、`electronBridge.sendMessageFromView`、RPC 客户端 `sendRequest`。每处都必须同时记录原始值并在 `clearPluginPatchArtifacts()` 里还原。内置拓展通过 `codexPlusAlignWith` 接入扫描、设置事件和卸载，关闭开关立即撤销；原始方法本身与绑定副本分开保存，还原后移除版本标记，重新开启可再次安装。异步客户端扫描按代次隔离，清理后的迟到结果不再打补丁，新版本注入替换旧包装。验证：`marketplace-patch-teardown.test.ts`、`marketplace-response-lifecycle.test.ts`。

## 插件市场与设置入口

管理器 `PluginMarketScreen.tsx` 自行按需读取插件目录，`manager-loading.ts` 的 `pluginMarket` 页面不重复请求。Tauri 命令 `refresh_plugin_market`、`install_plugin_market_item`、`plugin_market_install_status` 注册在 `lib.rs`，桥接 `/plugin-market/*` 由 `routes.rs` 调用 `plugin_market.rs`。Codex 原生插件页通过 `62-plugin-market-adapter.js` 接入同一索引与安装任务，保留原生导航入口。

`60-plugin-marketplace.js` 仅处理已登记的插件列表和安装响应，按传输、主机与请求 ID 隔离，消费后不重复解析；普通响应不读取正文。原生索引适配在读取转发请求正文前先识别插件方法，其他请求直接透传。登记最多保留 64 条、有效期 90 秒，安装成功后按登记刷新目录，不依赖响应包含方法名。原生索引适配也限制为 64 条登记，消费、替换和关闭时取消超时任务；等待索引期间停用则交回原始响应。对象正文与 JSON-RPC 封装保持原生形状；全局 `filter` 包装先匹配回调结构，普通过滤不遍历插件字段。验证见 `marketplace-response-lifecycle.test.ts`。

上游新增设置统一迁入 `provider-types.ts` 和 `lib/default-settings.ts`，`App.tsx` 保留归一化、校验与保存互斥；页面副标题由 `route-subtitle.ts` 提供。插件市场的翻译调用加入 `tools/i18n-verify.mjs` 的扫描清单。
- Bridge 每次调用开始时更新 `lastAttemptAt`，长时间会话检查不能被 watchdog 当成断连。`routes.rs::is_high_frequency_bridge_path` 列出的秒级轮询路由（`/backend/status`、`/diagnostics/log`、`/settings/get`、`/thread-usage-live`）成功时不写路由和 CDP 回执日志；失败仍记录，业务诊断事件保持不变。后两者原先每次调用写 4 行，占日志九成。
- `/settings/get` 经 `SettingsStore::try_load_cached` 按设置文件的 mtime 与长度复用解析结果，5 秒心跳不再每次读盘解密；读失败照常报错且不缓存。读-改-写路径仍用 `load()`。
- `/thread-usage-live` 按数据库路径与会话 ID 缓存 rollout 路径（最多 256 项），文件仍在时不再开库查询；文件消失后回落查库。
- 网关 `gateway/server.rs` 的 Responses 与多方言代理入口用 `SettingsStore::load_cached` 读设置，每个请求不再读盘解密；`GatewayStore` 仍每次读取。
- 模型分组的 250ms 自检只在模型菜单打开且页面可见时续排；菜单关闭即停，菜单再次挂载由轻量扫描步骤（`96-builtin-extensions.js` 的 `scan: "light"`）唤醒。回归见 `model-picker-groups-scan.test.cjs`。
- 桥接连接只启动 app-server client 捕获。原外部 API 额度断点循环（每 2 秒 `Runtime.evaluate` 探测 `__codexPlusApiQuotaBreakpoint`）已移除：该坐标在注入分片化后不再由任何脚本发布，循环只空转；额度门控由 `native_quota_bootstrap_script` 经 Query 发布点实现。

## 会话切换性能诊断

- `CODEX_PLUS_PERF_DIAGNOSTICS=1` 在通过管理器启动的 renderer 中自动开启一次采样，最多 60 秒；其他值关闭。重新注入会结束旧采样，同一页面生命周期不会自动重新计时。诊断开关不写入用户设置。
- manifest 中的 `02-performance.js` 提供 `window.__codexPlusPerf.start(durationMs)`、`stop()`、`snapshot()`。停用时没有采样监听和定时器；重新开始会先结束上一轮。完成后通过原 `/diagnostics/log` 写一条 `performance.sample`。
- 报告只保留版本、切换序号、状态、时长及计数。会话标识仅在采样内存中用于匹配目标，结束或切换后释放；不导出标题、正文、文件路径、请求参数、返回值或异常内容。RPC 名称和阶段名使用白名单。
- `contentVisibleMs` 表示目标会话的新内容连续两帧可见，是 DOM 观测值，不是合成器首绘或完整历史加载完成时间。旧内容不能确认新会话；快速切换记为 `superseded`，隐藏记为 `hidden`，10 秒内不能确认记为 `unconfirmed`。无可识别消息节点、空会话和其他非侧栏导航可能没有有效样本。
- RPC 耗时复用已安装的模型请求包装，覆盖线程列表、读取、恢复和分页等现有调用；从原生 `sendRequest` 调用到其 Promise 完成计时，不包括此前的供应商配置准备，也不单独区分宿主请求队列。未安装包装或没有相关调用时报告 `rpcTiming` 缺失，不能据此判定历史读取快。
- `spans` 汇总 `scanLightweight`、`scanDeferred`、`layout`、`floatingScan` 及白名单 RPC 的次数、总时长、最大时长；`longTasks` 仅记录浏览器支持的长任务计数和时长。`missing` 明确列出无法获得的能力，包括请求队列分段和进程资源；没有注入阶段计时的基线不输出虚假的零耗时。

### 三组对照

使用 Node 22 或更高版本，在仓库根目录执行 `scripts/profile-codex-switching.mjs`。工具只附加指定环回 CDP 主页面、安装临时采样并导出 JSON，不自动点击、发消息、读取完整历史或重启应用。输出文件应放在仓库外。

```powershell
node scripts/profile-codex-switching.mjs --port 9229 --group optimized --category short --temperature warm --official-version 26.1007.2314.0 --output "$env:TEMP\codex-optimized-short-warm.json"
node scripts/profile-codex-switching.mjs --compare "$env:TEMP\codex-official-short-warm.json" --compare "$env:TEMP\codex-baseline-short-warm.json" --compare "$env:TEMP\codex-optimized-short-warm.json"
```

- `group` 取 `official`、`baseline`、`optimized`；`category` 取 `short`、`long`、`tool-heavy`；`temperature` 取 `cold`、`warm`。官方版本参数填写实测的“关于”版本，仓库版本从管理器 `package.json` 读取，注入版本从页面读取。参数版本是操作者记录，不是自动探测结果。
- 同一官方版本和同一批会话分别测试直接启动、现有项目版本、优化版本。直接启动前完全退出已有客户端，确认页面未残留项目注入；官方基线需要自行启用 CDP，工具不会更改应用启动配置。官方组发现项目注入、项目组缺少注入、调试地址非环回或主窗口不唯一时停止。
- 每种会话类别分别测首次打开和热切换，每组至少 20 个确认样本。首次打开使用本次启动尚未加载的会话，热切换先各打开一次再往返。保持窗口可见，尽量匹配后台任务、插件、皮肤和 Git 状态，另外记录 CPU、内存和磁盘压力；60 秒不足时分批导出。
- 对照输出可见耗时 p95、有效及未确认样本数、注入阶段总时长和长任务。样本少于 20 会标记 `enoughSamples=false`，官方版本不同会失败。不同类别、冷热状态及样本数的结果分开比较，注入总时长按同等采样时长和切换次数核对，不能直接比较不同工作量。
- 目标是注入扫描与布局总耗时下降至少 50%，热切换 p95 不劣于官方基线；普通会话 p95 ≤500 ms 需要真实客户端验证。若官方基线仍有秒级延迟，以阶段测量定位宿主瓶颈，不把浏览器夹具结果作为宿主修复结论。

验证：`renderer-performance.test.ts`、`floating-panel-interaction.test.ts`、`renderer-inject.test.ts` 和 `assets.rs` opt-in 单测。三组真实客户端采样需单独执行，Windows、macOS、Linux 各自记录，mock 不代替真机结果。

## 安装与自动更新

`App.tsx` 的后台下载在读取更新偏好后由 `UpdateNotifications::autoDownloadEnabled` 判定；关闭自动下载时不因首屏设置未回填而启动下载。个人更新源、校验和及降级拦截继续共用原入口。

启动时只清理 `updates/` 中不高于当前版本的已识别安装包及完成标记；安装包名的版本复用 `parse_version_tag`，包含 `-3n.N` 修订号，同一上游版本的更新个人包继续保留。未知名称和正在占用的文件不强制删除。

Claude Desktop 完整功能模式复用 `Cargo.toml` 按提交钉住的 ClaudeMom `claude-local` 库。`claude_local_backend.rs` 只实现宿主设置、网关模型、听写和 3p 启动；代理脚本、CA、profile 切换、Desktop 探测及会话同步均由依赖库维护，仓库内不再保留 `tools/claude-local` 或 `claude_session_sync.rs` 的第二份实现。Tauri 的 `claude_local_status/configure/action` 名称保持不变。`App.tsx::ClaudeLocalizationScreen` 的本地模式与 `claudePatch` 补丁副本页面分开，`claudeDesktopLocal` 默认关闭，配置仍存个人设置；显示邮箱、后台模式、模型过滤、Code 共用目录和 CLI 会话导入字段经 `provider-types.ts` 保留，不进入 Codex 注入白名单。管理器退出经统一收尾入口停止代理。

Windows 安装路径探测、Classic/MSIX profile 映射及旧切换记录的兼容由同一 `claude-local` 库负责；补丁副本的 `claude_localization.rs` 也调用其 Desktop 探测。真实 MSIX 会话同步、证书信任和新版完整功能模式未在本轮验收，平台与代理限制见 [安全边界](security.md#claude-desktop-本地模式)。

macOS 自动更新在个人版 sha256 与版本门禁通过后调用 `update/macos.rs::launch_update`，由独立 helper 事务替换 `Codex++.app`，失败时回滚。DMG 中保留隐藏的 `codex-plus-legacy-shim` 兼容壳供旧双应用更新器迁移，首次启动归档旧管理器；helper 脱离 bundle 后重新签名并保留执行权限。已安装的签名 app 与实际二进制是同一文件时，修复入口保留 bundle 内容。Windows 包内只有统一 GUI，升级清理旧管理器文件，保留用户对桌面快捷方式的选择。

多开入口为 `commands.rs::launch_codex_multi_instance`，每个实例隔离 `CODEX_HOME`、SQLite、Electron 用户目录、调试端口和 helper 端口，独立 worker 仍调用同一启动器库。Chat Completions 和搜索历史兼容模式写入实例自己的代理端口；聚合与模型路由配置暂不支持多开。主应用的健康状态由 `runtime_health.rs` 汇总。

实例清单保存在隔离目录的 `instance.json`，`list_codex_multi_instances`、`stop_codex_multi_instance` 与 `restart_codex_multi_instance` 统一注册到 `lib.rs`。多开页的 3 秒刷新复用 `use-manager-lifecycle.ts` 的可见性队列，隐藏或离页后暂停，迟到响应不提交；启动、重启和停止操作完成后按需补读。Windows 清单的 `workerBirthId` 保留十进制字符串格式；创建时从持有的 Child 句柄读取，停止时经核心 `multi_worker.rs` 核对创建时间、可执行文件和精确参数，并用同一进程句柄终止。旧清单缺少标识时不结束 worker。创建清单失败时通过仍持有的 Child 句柄清理子进程。

多开启动、停止和回执共用上游实例生命周期锁与 generation 校验；清理未确认时禁止重启，仍允许再次核验停止。子进程由后台回收，`workerBirthId` 在 JSON 边界保持字符串，内部核验时解析为整数。会话目标转发由 `32-thread-goal.js` 接入已有模型安装扫描，`native_thread_goal.rs` 只转发到同一实例中确认归属的原生窗口。

Windows 安装探测从 MSIX 清单选取桌面应用路径及对应 AUMID，支持 `ChatGPT (Beta).exe`；监控、自动接管和会话清理进程保护使用同一应用名判据。读取不到 Electron 进程参数时跳过接管，防止将 renderer 当主进程。验证见 `app_paths`、`auto_takeover`、`watcher` 和 `multi_worker` 单测。

Windows 的停止与重启经 `commands.rs::stop_main_codex_process` → `watcher/windows_main_stop.rs`；优先使用 launcher 就绪会话实际启动的目录和附加参数，保留个人恢复身份。停止前核对进程代际、映像、参数、用户与登录会话，身份不明时保留目标。过期多开记录只在两次确认进程、worker、目录和端口均已释放后清理身份，不终止其他实例。

MCP 保存、删除和导入后通过 `syncLiveContextEntries` 将启用状态同步到 live 配置，供应商总开关与现有保存互斥保持不变。管理页高度与滚动采用上游 `management-screen` 布局，会话维护仍在 `SessionMaintenance` 单次挂载。验证见管理器前端回归、`manager-window-lifecycle.test.ts` 及多开清单 Rust 单测。

Windows CI 与发布工作流安装 NSIS 后实际运行 `/VERSION` 验证并允许重试；Chocolatey 三次都不可用时改用 SourceForge 上固定版本（3.13）的官方压缩包，校验 SHA-256 后写入 PATH，升级版本时同步更新哈希。Release 支持选平台补跑，共用标签归属与测试门禁。macOS CI 和发布产包前执行 `cargo test -p codex-plus-core --lib update::macos::tests`，原生签名与真实 DMG 用例只操作临时目录。签名与独立 helper 启动回归使用本机 clang 编译的普通 Mach-O，验证重新签名后的执行与源 app 完整性。

macOS CI 与 Release 同时打包 DMG 和 ZIP；ZIP 归档同一批 `codex-plus-plus` 与 `codex-plus-legacy-shim` 通用二进制，名称从实际 DMG 派生，并通过解压完整性检查。发布附件补跑从 `personal` 的工作流执行，源码仍检出目标标签，保留标签提交。

低功耗模式复用目标页面的 CDP bridge 设置减少动画偏好，关闭时清除媒体覆盖；无限 CSS 动画的暂停状态由渲染端在停用、重载和卸载时还原。Windows MSIX 多开 wrapper 的用户数据目录由实例参数统一生成，额外参数中的 `--user-data-dir=路径` 和 `--user-data-dir 路径` 在 `packaged_launch.rs::build_wrapper_script_for_port` 中移除，确保最终命令只有一份用户数据目录参数；其余额外参数继续透传，身份校验保持单目录要求。回归覆盖重复及冲突目录、两种参数写法和其他参数保留；批处理转义实测覆盖中文、空格、特殊字符与空参数。

Windows 官方 App 26.1013.3656.0 的隔离验收在同一临时用户目录连续启动两次，真实 worker 均返回 `ready`，进程参数仅含一份用户数据目录，额外参数保留，helper `/backend/status` 返回 200。验收实例退出后原有 Codex 进程保持不变。包装启动 29 项及实例身份 3 项测试、格式检查、workspace 编译检查与管理器 debug 构建通过；macOS、Linux 原生行为未在本机验证。

低功耗开启时 Git worker 将非仓库与失败查询缓存 30 秒；成功仍为 2 秒，取消不缓存，目录、主机与原生事件失效保持隔离。工厂探测兼容 shared 和 initial 模块，真实 App 已验证安装入口。

维护页按需扫描官方工作区根目录的 `.git`，确认改名时复查记录与指纹，保留备份。测试覆盖 HEAD 新增、目录内容变化、工作区记录移除和 Windows junction；链接与 `.git` 文件不处理。

## 官方 App 子进程清理

`owned_processes` 在受管实例启动或恢复接管时按调试端口认领官方主进程，运行期间每 5 秒采样其后代，身份由 PID、创建时间及映像路径组成；创建时间不完整或父链代际异常时不认领。状态目录的 `owned-app-children` 保存当前身份记录，内容只含进程身份及用途，不保存命令行或会话数据。多开使用自己的状态目录；维护页同时读取已有多开清单对应的身份记录。

`DefaultLaunchHooks::terminate_codex` 和退出等待共用监测器收尾。只有主进程确认退出后，才清理已记录的 `codex app-server` 和 `node` 后代；其他实例、VS Code 进程及 PID 复用后的进程不在清理范围。Windows 校验与终止共用同一原生句柄；进程快照不可用时停止清理。运行期间不自动结束任何进程。

维护页进入时及手动刷新时查询 `codex_child_processes`，显示数量、可读取的工作集内存和连接状态；`cleanup_disconnected_app_servers` 只清理已有归属记录、父进程已消失的 app-server，执行前用户确认。macOS 采样使用 ps 的 PID、PPID、rss、stat、lstart、args，结合退出前记录识别被重挂到 PID 1 的后代；Z 状态只提示需重启官方 App。Linux 暂不提供该功能。

验证包含父链、PID 复用、用途匹配、手动和自动边界的策略测试，以及 Windows 原生进程夹具（官方实例退出后 app-server/node 清理、模拟 VS Code 子进程保留）。真实 macOS 与 Linux 尚未实机验证。

2026-10-17 的 Windows 门禁通过：`cargo fmt --check`、`cargo check --workspace`、`cargo test --workspace`、管理器 `npm run check`、`npm test`（846 通过、1 跳过）、Vite 构建和注入拼装一致性。发布脚本在强制代码页 936 下验证中文错误可读且失败后停止打标签、推送和创建 Release；移除 UTF-8 初始化的临时副本能复现两个乱码失败。

实机验收入口为 `cargo run -p codex-plus-core --example low_power_probe -- <官方 App 目录> <系统临时目录> <调试端口>`。它要求显式隔离 `CODEX_PLUS_STATE_DIR`、`CODEX_HOME` 和 `CODEX_PLUS_MULTI_INSTANCE=1`，只在临时目录保存配置与 Electron 数据。运行中的二进制应复制到临时目录，避免占用共享 target 影响后续编译。原始本机日志保存在系统临时目录的 `codex3n-low-power-checks`、`codex3n-low-power-live`，不含会话正文；GPU、Git 与导航结果见 [增强业务](enhancements.md#低功耗与-git-维护)。真实多会话退出及真实 VS Code 共存场景未验证，Windows 原生夹具的模拟 Code 进程不能代替该结论。

最后一个真实隔离实例退出前记录到 1 个 codex 子进程，退出后该进程已消失；同次检查的其他 41 个 node/codex 进程仍存活，验收 launcher 随后退出。该实例没有真实会话，因此只证明此次空闲退出与进程隔离结果。


## 低功耗后续验收

完整数据服务的隔离入口为 `cargo run -p codex-plus-launcher --example isolated_app_probe -- <官方 App 目录> <系统临时目录> <调试端口> [--pet]`；核心库的 `low_power_probe` example 继续用于不依赖业务数据服务的启动与清理验证。二者都要求显式设置隔离的 `CODEX_PLUS_STATE_DIR`、`CODEX_HOME` 和 `CODEX_PLUS_MULTI_INSTANCE=1`，前者的 `--pet` 仅开启测试实例桌宠。

切换诊断沿现有原生 RPC 包装采集请求标识、方法、主机等值组、参数等值组和起止时刻。分组只在单轮采样内有效，不导出参数、路径、主机名或会话正文；最多保留 2048 条请求。`rpcOverlaps` 只统计同主机、同参数、1 秒内发起且执行区间重叠的 `thread/list`。诊断请求允许等待繁忙页面最多 30 秒，采样窗口仍为 60 秒。无有效 RPC 记录时不据此判断重复请求。


Windows 官方 App 26.1013.3656.0 的三轮 60 秒采样分别捕获 `thread/list` 11、16、8 次，另有 `thread/read` 10、11、6 次；未发现同主机、同参数且执行区间重叠的 `thread/list`，因此保留原生请求。三轮切换记录分别为 2、3、1 条，内容绘制均未获可见确认，不能据此报告切换耗时改善。

`owned_process_probe` 提供 Windows 退出验证：`cargo run -p codex-plus-core --example owned_process_probe -- <官方 App 目录> <系统临时目录> <调试端口>` 等待确认归属的主进程退出；追加 `--terminate` 经 `DefaultLaunchHooks::terminate_codex` 验证主动退出，必须显式设置该临时目录下的 `CODEX_PLUS_STATE_DIR`。两条路径均先记录子进程身份，保护范围按创建时间和可执行文件核对，不能按名称结束进程。

2026-10-17 的采样原始资料位于系统临时目录 `codex3n-low-power-followup`，包括调用基线、三轮 RPC 元数据、Git 进程计数、GPU 原始采样及各检查日志。第一次窗口关闭实验只关闭了窗口，主进程仍存活；独立退出监测确认主进程退出后，其 1 个 app-server 已清理。GPU 设置请求超时的早期样本已标记为无效对照。真实睡眠唤醒、自动接管成功率及触发延迟尚未实测，不能以可控时钟测试替代。


真实 VS Code 共存验收：通过已安装的 `openai.chatgpt` 扩展和独立 VS Code 用户目录激活原生 app-server，不发送消息。主动退出经 `DefaultLaunchHooks::terminate_codex` 执行，测试实例的 1 个 app-server 已清理，4 个受保护进程全部保留，其中包括真实 VS Code Codex 进程。另一次隔离实例打开 4 个会话副本后结束确认归属的主进程，独立 `ChildMonitor` 清理其 1 个 app-server，6 个受保护进程全部保留，包括真实 VS Code Codex 进程和另一官方实例。两次均核对 PID、创建时间、路径和父链；这不替代真实系统睡眠唤醒与自动接管延迟验收。

本轮 Windows 完整门禁为 Rust 格式检查、workspace 编译和测试、管理器类型检查、完整前端测试（853 通过、1 跳过）、Vite 构建及两套注入产物一致性。DMG 打包模拟在 Windows 繁忙环境曾超过原有 15 秒上限，测试超时调整为 120 秒后完整测试通过；生产打包重试次数保持原值。


临时清理状态：隔离 App 及其验收监听已结束；自动审批以 `blocked by policy` 拦截了关闭测试 VS Code 窗口和删除临时 `live/codex-home/auth.json` 的命令，凭据副本与测试 VS Code 窗口保留，未把这两项记为已清理。原始检查资料继续保留，清理时只处理本轮临时目录。


合并最新 `personal` 的用量与服务模式提交后，注入产物、类型检查、Vite 构建及前端全量测试再次通过（853 通过、1 跳过）。Rust 复验保留两次失败原始日志：共享 target 的测试程序曾被占用而无法执行；一次默认诊断路径测试读到其他用例的临时状态目录。前者与跨工作区并行构建有关，后者为既有进程级环境覆盖测试的并发隔离缺项，未通过重置用户目录规避。


上述合并版本随后独立执行 `cargo test --workspace` 全量通过，最终退出码 0；日志为 `merged-workspace-retry.log`。格式和 workspace 编译通过；失败尝试继续保留，便于复查并行测试稳定性。

## 用户配置持久化

默认状态目录由 `paths.rs::default_app_state_dir` 统一提供：Windows `%APPDATA%/Codex3N`、macOS `~/Library/Application Support/Codex3N`、Linux `$XDG_CONFIG_HOME/Codex3N`（缺省 `~/.config/Codex3N`）。`CODEX_PLUS_STATE_DIR` 仍可为多开和测试显式指定独立目录。

GUI 和 MCP 启动前执行 `paths/migration.rs::initialize_user_state`。首次启动且没有导入标记或新设置时，从 `~/.codex-session-delete` 一次导入，旧 `settings.json` 先写同目录 `.bak`；在临时目录完成复制后 rename 发布。SQLite 使用在线备份包含 WAL 已提交事务，锁、状态回执和 SQLite 边车不复制。密钥文件、插件、主题资源、收藏、Skills 和缓存等共用状态目录一起迁移，用户另选的外部路径保持配置。旧目录保留用于恢复；`.state-imported` 标记存在后不再读取旧设置，因此删除新设置不会复活旧值。只有日志等文件提前创建的新目录会先归档，再导入旧设置。

自选设置路径由状态目录内的 `settings.path` 保存绝对路径，实例覆盖目录不读写主实例指针。`set_settings_path`、`reset_settings_path` 保留原设置副本，Windows 同步复制旁边的 DPAPI `secret.key`，目标目录已有不同主密钥时拒绝覆盖。配置迁移后，日志、UI 偏好、账本和其他服务数据仍留在状态目录。导出配置包含明文凭据，界面提示其敏感性；导入只填入当前修订号的草稿，确认保存后才写入。

`SettingsStore::migrate` 按 `schemaVersion` 逐版本迁移，当前为 1；原始 JSON 与密文先备份，保留未知字段，只更新迁移字段。缺键在反序列化时使用代码默认值。未来版本和损坏配置拒绝保存；修订号防止旧表单覆盖其他进程的更新。写入共用跨进程锁和唯一临时文件，flush、sync 后原子替换。

`ui-preferences.json` 保存主题、语言、折叠偏好及窗口尺寸/最大化状态。前端启动先读用户配置，再加载 App；旧 WebView 偏好只导入一次，清空 WebView 不影响后端值。`ui-preferences.imported` 保留导入标记，删除偏好文件后按默认值启动。主配置中的皮肤、插件、缓存选项沿用同一设置机制；Codex 原生快捷键由宿主维护，本项目没有第二份快捷键配置。

旧路径原本已位于用户目录，安装脚本不删除该目录，未证实发布包替换是设置丢失的原因。已发现的风险是完整表单覆盖未知字段、旧快照保存，以及 WebView 独有偏好丢失；对应保护由修订号、字段保留和用户目录持久化覆盖。历史上已经被覆盖且没有备份的值无法从默认值推断恢复。

迁移日志位于新目录 `migration.log`，不记录配置正文或密钥。迁移/加密数据测试均使用临时副本；真实跨平台安装升级仍须分别验证。
