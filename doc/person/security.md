# 安全边界与门禁

## Mobile relay

`apps/codex-plus-mobile-relay/src/main.rs` 是独立的 WebSocket 服务。启动前设置 `CODEX_PLUS_MOBILE_RELAY_SECRET` 为 32 个随机字节的十六进制编码（64 字符）；不要把主密钥输入浏览器或放进链接。同一环境执行 `codex-plus-mobile-relay --issue-token <room>`，将输出的 room、token、expiresAt 分发给两端。默认只监听 `127.0.0.1:57323`；对外部署必须通过 TLS 反向代理提供 `wss://`，并控制 `/status` 等诊断路径的访问。显式设置 `CODEX_PLUS_MOBILE_RELAY_BIND` 才可更改监听地址。

客户端连接 `/ws` 后，10 秒内以首帧 JSON 注册：`{"type":"register","role":"host|client","room":"...","token":"签发的 64 位十六进制值","expiresAt":<Unix 秒>,"nonce":"每次连接新生成的 32 位十六进制随机值"}`。房间两端共享签发的 token 与 expiresAt；服务端用主密钥验证房间和期限的 HMAC，令牌有效期至多 10 分钟，不能自行修改 expiresAt 续期。服务端拒绝 URL query 凭据、过期注册、重复 nonce 和不同房间凭据，比较令牌时采用常量时间比较。消息/帧上限 64 KiB，连接每秒最多 30 条消息，发送队列最多 64 条。到期后重新签发凭据，不复用旧链接。`/mobile` 的加密 Key 与 relay token 是两个不同的值，不应通过页面 URL 传递。

## 管理器 WebView

`apps/codex-plus-manager/src-tauri/tauri.conf.json` 明确限制脚本、连接、图片、字体、对象和嵌入来源；开发模式只为本地 Vite 增加连接源。`assetProtocol.scope` 初始为空，`lib.rs::allow_theme_assets` 在建窗口前只授权实际状态目录下的 `dream-skin`，支持系统配置目录和显式隔离目录；规范路径越界时拒绝授权。设置、主密钥文件和旧状态目录不开放。图片预览通过 `convertFileSrc` 使用它。`capabilities/default.json` 将文件对话框限于打开与保存；外链只由 `commands/external_url.rs` 在 Rust 侧校验 HTTPS 与站点白名单后交给系统浏览器。微信二维码 SVG 由本地 QR 编码器生成，前端只作为图片加载，不作为 HTML 注入。

Computer Use 的 `cu-pip` 窗口共用同一 CSP，只新增窗口拖动权限；文件对话框仍限于打开和保存。Computer Use 接入由用户手动写入目标客户端配置；JS 模式具有文件和网络访问能力。审批默认自动放行，选择弹卡确认但客户端不声明 elicitation 时沿用上游的自动放行回退，不能把该选项描述为所有客户端上的强制授权门禁。

`tray-panel` 共用同一 CSP 与文件对话框权限。Agent 桌宠的远程图片由 Rust 下载、限制 HTTPS 和重定向后返回 data URI，不放宽 WebView 的连接或图片来源。

主题卡片的远程封面仅允许 `https://raw.githubusercontent.com/BigPizzaV3/CodexPlusPlus-Themes/` 与 `https://api.dreamskin.cc/v1/themes/` 两个图片来源路径；生产与开发 CSP 保持一致。失败显示不可用占位，不使用其他主题图片代替。脚本与连接来源不随图片白名单扩大。

## 注入页的设置下发

后端恢复使用独立的随机端口，仅绑定 `127.0.0.1`，不受 helper 远程访问逃生开关影响。只开放 `POST /status` 与 `POST /reconnect`，每次请求核对回环对端、精确 Host、随机 Bearer 令牌和当前受管实例 ID；有 Origin 时仅接受 `app://-`。跨域预检不执行恢复，实际请求仍须令牌。令牌和端点只存宿主内存并下发原受管页面，不写设置或日志，不开放其他业务路由。请求最多 8 KiB、正文最多 1 KiB，读取超时 2 秒，连接并发上限 8。恢复核对原 CDP browser ID，不能靠提交端口选择其他实例。

原生页优先使用宿主独立 CDP 连接安装的 `codexPlusRecoveryV1` binding，避免依赖被原生网络策略阻止的 HTTP 请求。只在验证过身份的主页面安装，只接受相同令牌和实例的两条恢复路由，待处理请求最多 8 个。恢复与业务 binding 按名称过滤事件，回执全局名称与代次互相隔离；不修改 CSP。

注入进 Codex 渲染进程的脚本通过桥接读设置。`routes.rs::settings_payload_value` 对 `/settings/get` 和 `/settings/set` 共用明确的用途白名单：只下发渲染开关、展示配置和连接状态。供应商仅保留身份、协议、模型列表及由 TOML 提取的单行 `model_provider`，不传完整 `configContents`、`authContents`、请求头、Key 列表或工具分片；微信令牌及连接凭据也不下发。听写和提示词工具分别构造公开子对象，密钥只给 `apiKeyConfigured`。新设置默认不开放，增加白名单时须同步核对消费者和敏感性。注入页需要 Key 名称时走 `/relay-api-keys`，该路由只回 `id`/`name`。

服务端 Web 搜索在管理器的本地服务页设置，整个 `webSearch` 对象不下发给 Codex 注入页。`exaApiKey`、`tavilyApiKey` 沿用主设置的密钥加密规则。

**边界差异**：管理器自己的设置编辑器要能显示密钥正文，读的是 Tauri IPC 的 `get_settings`，那份仍返回明文；加密只发生在落盘边界（见[runtime.md](runtime.md)）。因此「管理器能读到明文」是设计内行为，不代表桥接也可以下发。

`/settings/catalog` 只返回公开设置项清单。Codex 服务配置页只读取听写与下一步建议的非密钥字段及 `apiKeyConfigured`，密钥写入经原设置接口，读取不返回正文；Statsig 逐项覆盖先过滤数字 ID 与 on/off/native 值。网关凭据不进入此响应。`gateway.json` 沿用上游的本机文件与权限保护，尚未接入个人版 `settings.json` 的密钥加密；导出、备份与共享该文件时按明文凭据处理。

`/providers/list`、`/providers/commit` 和供应商探测只供内部页面，不开放给第三方拓展。命名 Key 只给预览，JSON/TOML 内的密钥、Token、密码以及自定义请求头用占位符下发；保存和探测先根据已存来源恢复，来源已消失时拒绝使用占位符。普通编辑保留原凭据和未修改文件字节，手工输入的新凭据仍可写入。管理器 Tauri 编辑器的明文读取边界不变。

原生 Responses WebSocket 复用上游同账号续接与 HTTP 回退，浏览器 Origin 在路由前拒绝，不因升级协议放宽 helper 来源限制。远程控制由 `remote_control` 独立服务处理配对、设备角色和撤销，默认不启用；它不是旧 mobile relay 的替代鉴权层。微信加加、审批与推送通过绑定的本人身份核验，工作区附件继续受个人授权版本保护。

`sessionIndexRepairEnabled`、`codexAppOfflineAutoReview` 和 `usageHistoryEnabled` 仅公开布尔值。用量历史和消费者封存共用默认关闭的开关；封存的固定 client 是命名空间，不是调用者鉴权。请求不能指定数据库或文件路径，数据保存在状态目录按 home 分桶的独立缓存。会话目标与恢复模型查询限制本机 host，目标转发复核所属窗口，错误不回显原生脚本或会话内容。

换 Key 的运行时认证更新走独立的 CDP 调用：后端将密钥作为临时参数交给本机 RPC 的 `account/login/start`，不写入页面全局状态、列表响应或诊断日志。页面只回传是否更新成功，CDP 与 RPC 的原始错误不向页面回显。入口固定为认证更新，不提供读取密钥的桥接路由，也不向远端 host 发送。

## 拓展与附件

拓展后台 HTTP 与 WebSocket 路由沿用 helper 来源检查，并核对本机 Host，防止 DNS 重绑定。管理器拓展页在无同源权限的 iframe 中运行，CSP 前缀位于所有包内容之前；只开放清单声明的数据、配置与后台调用。拓展具有用户授予的本机代码能力，沙箱不等于不可信代码隔离。微信工作区附件默认禁止回传，启用后每次发送核对已提交配置的授权版本；权限撤销使旧许可失效，自选设置路径与主设置写入使用同一把锁。

管理器拓展 HTML 经 `extension_panel.rs` 注册随机令牌，由 `codex3n-panel:` 独立协议返回，Windows 对应 `http://codex3n-panel.localhost`。主窗口只为这个协议开放 frame，脚本仍限制为自身来源；面板响应禁止网络、表单外发和外部资源，仅允许包内联脚本与样式及 data/blob 媒体。iframe 保持 `allow-scripts allow-forms`，没有同源权限或 Tauri 初始化；桥接按 `event.source` 匹配。每页上限 8 MiB，最多 16 页，卸载、主窗口销毁时撤销令牌。独立 HTTP 响应避免 `srcdoc` 继承主窗口脚本策略，不能靠在子页添加 CSP 放宽父策略。

## ZIP 依赖

运行时 ZIP、语音构建与 Claude Desktop 本地模式依赖均要求 `zip 9.0.5`（当前锁文件为 `9.10.1`），覆盖 Unix 权限及链接解压公告
RUSTSEC-2026-0367/0368/0369。`sherpa-onnx-sys 1.13.8` 尚固定依赖 zip 2，
通过根清单 patch 使用 `vendor/sherpa-onnx-sys`；仅更新 ZIP 构建依赖，FFI 和原生库
版本保持一致。来源、许可证及移除条件见该目录的 `PATCH.md`。Skills、插件和主题包
继续沿用各自的路径、链接与体积校验。

Claude Desktop 本地模式的上游核心也固定了 zip 2；根清单使用 [ClaudeMom 源码补丁](../../vendor/claude-local/PATCH.md) 将其更新至同一版本。锁文件中的 h2 0.4.21、cookie 0.18.4 和 url 2.5.9 分别覆盖 RUSTSEC-2026-0258、RUSTSEC-2026-0594、RUSTSEC-2026-0592。

锁文件中的 ZIP 9.10.1 同时覆盖本地头与中央目录名称不一致的 RUSTSEC-2026-0548。`quinn-proto 0.11.19`、`quinn-udp 0.5.16` 覆盖流限额、Retry token 和截断数据报接收循环的公告；不通过忽略漏洞放行。

锁文件中的 `serde_json 1.0.157` 覆盖 RUSTSEC-2026-0649、RUSTSEC-2026-0650 和 RUSTSEC-2026-0659。

## CI 与发布

配置体检的 AI 解释默认关闭，仅显式运行时发送脱敏配置摘要。独立 `config-doctor.json` 沿用上游明文 Key 存储，未纳入个人主设置加密；管理器仅返回掩码。与 `gateway.json` 一样，复制或共享该文件须按凭据处理。原生账号选择、账号引用及使用模式不进入注入页公开白名单；Statsig 仅开放布尔开关。新增体检文档站点只允许精确 HTTPS 主机，不放宽任意外链或 WebView 网络来源。

前端构建依赖使用 Vite 6.4.6、PostCSS 8.5.35 与 `@babel/core` 7.29.21，覆盖开发服务器跨源执行、文件边界、Windows 编辑器命令处理及构建工具的文件读取与内存公告；锁文件与 `npm audit --audit-level=high` 一起验证。

`picomatch` 的 GHSA-fc5q-39xc-vjpf 公告于 2026-11-18 撤回，公告注明不构成安全问题；2026-11-20 对当前锁文件重新运行 npm 审计为零漏洞。本项目没有为它添加忽略项、第三方补丁或降低审计等级；依赖仍用于构建工具，不进入已打包的桌面运行时。后续漏洞继续由原审计门禁阻断。

TLS 根证书与校验依赖在锁文件中使用 `rustls-webpki 0.103.17`、`webpki-roots 1.0.12`，覆盖 RUSTSEC-2026-0381/0382。请求解压使用 `zstd 0.14.5`、`zstd-safe 8.4.0` 与 `zstd-sys 2.2.0`，覆盖流复用、内存和分配器公告；有界正文读取与压缩请求测试继续验证原行为。

SQLite 使用 `rusqlite 0.41.1` 与 `libsqlite3-sys 0.39.1` 的 bundled SQLite 3.54.1，修复 RUSTSEC-2026-0459：恶意数据库与不同页大小 WAL 组合可能暴露进程未初始化内存。保留缓存和在线备份功能，数据库回归使用临时文件；原生安装升级及旧版本读取新数据库的行为不能由依赖升级本身保证。

PR、Release 和 `scripts/release.ps1` 均运行 relay 的 `cargo clippy -p codex-plus-mobile-relay --all-targets -- -D warnings`、`cargo audit` 与前端 `npm audit --audit-level=high`。Clippy 先只阻断 relay，核心库的既有告警按模块逐步清理；Rust 审计只把漏洞设为阻断，未维护等警告仍报告。安全检查失败不创建 Release。

push CI 包含 Windows lint/产包、Ubuntu/macOS 前端以及 macOS universal、Linux DEB 产包 job：Windows 上的 `rust-lint` 只跑格式化、`cargo check` 与 relay clippy，作为快速失败面；`windows-artifacts` 执行完整前端、Rust 与安全门禁并构建 NSIS 安装包；Ubuntu 与 macOS 各跑一遍共享前端回归；macOS x64/arm64 各自构建原生 DMG。同一 ref 的新 push 会取消未结束的旧 run，`personal` 和 `main` 除外——发布脚本要求当前 SHA 最新一次 push CI 已全部成功，取消会让那个提交永远等不到结果。`-SkipChecks` 只复用该结果。缺少结果、运行中、失败、查询异常或检查产生未提交改动时，脚本在创建标签前停止。行为回归见 `apps/codex-plus-manager/src/release.test.ts`；环境与日志检查见 [maintenance.md](maintenance.md)。

数据层测试因共用进程内缓冲预算单独串行执行，其他 Rust 目标保持原 CI 并发；本机继续低并发。个人 Release 另产 Ubuntu 24.04 amd64 DEB，Windows/macOS/Linux 所需任务成功后才生成校验和及更新元数据；按平台补跑跳过的任务不视为失败。Windows 安装器的数字版本由工作流传入，预发布后缀只从数字资源中去除，产品版本和更新版本保留完整个人版本号。

## 语音服务边界

新增 `codexAppReportedUsageCompaction` 只公开布尔值；`claudeDesktopLocal` 不进入注入白名单。模型目录来源指纹不含凭据，内部来源身份和多开标记只下发受管页面，不进入第三方公开设置接口。

`dictation.apiKey` 使用既有密钥字段规则加密落盘，桥接只返回 `apiKeyConfigured`；`apiKeyEnv` 保存环境变量名称。语音路由仍先通过 helper 的回环与来源检查，再核对语音 helper token；音频上传限制为 25 MiB，CDP 完整消息及单 frame 限制为 40 MiB。语音失败响应不回显音频、token 或请求中的会话内容。提示词增强的 `promptEnhance.apiKey` 同样加密落盘，桥接只返回 `apiKeyConfigured`；`/prompt-enhance/generate` 由 Rust 请求模型，失败信息会遮蔽 Key，也不加入第三方脚本的路由白名单。提示词增强的项目上下文默认关闭，页面仅传本机会话定位，后端按保存的类别白名单读取工作目录内的普通文本；有字符、读取字节及目录扫描上限，跳过越界链接和远程项目。所选内容会发给配置的模型服务，设置页明确提示；上下文、草稿、答案作为数据发送，不作为系统指令。问答默认驻留页面，后端校验轮次、题数和长度。用户主动保存反馈时记录原稿、结果、已确认答案和生效规则，不保存项目上下文文件正文或供应商密钥。收藏与反馈通过实例内 SQLite 事务保存；内部 `/prompt-enhance/library/*` 和 `/prompt-enhance/feedback/*` 不加入第三方扩展路由白名单，失败不回显正文，界面按文本显示持久化内容。收藏导入受 8 MiB 与 5000 条限制，先校验再在事务中追加。配置存储与内部回滚共用 16 MiB 预算。

Claude 语音通过主进程 `hook.js` 读取用户状态目录的 `dictation-helper.json`，其中保存本机端口与听写能力令牌；helper 停止时删除。Unix 文件权限为 0600，Windows 沿用用户状态目录权限。该令牌只用于听写路由，页面不接收供应商密钥；关闭 Claude 语音开关后不注册页面 binding。

## WSL 网关入口

`launcher.rs::handle_helper_connection_on` 区分本机回环监听与 WSL 网卡监听。后者只接受 `wsl_network::wsl_listener_allows` 列出的网关路径，实际请求继续由网关核对 token；状态、设置、听写及无鉴权协议代理均拒绝。两种监听共用来源限制，普通网页 Origin 不放行。网卡地址不可用或 mirrored 模式时回退环回，网关恢复在后台进行。测试用虚拟非回环对端覆盖路径、来源与 token 门禁，不代表真实 WSL 网络实测。

## Claude Desktop 本地模式

该本地模式支持 macOS 与 Windows；Linux 保留状态展示但不允许启动。完整功能模式通过本机 CA 与代理映射 Claude 服务，证书信任和取消信任由用户显式操作；Windows 通过 `certutil -user` 操作当前用户的根证书存储，macOS 使用登录钥匙串。CA 和服务证书由 `rcgen` 在进程内生成，已有完整材料继续沿用；测试只在临时目录生成证书，不安装系统信任。3p 模式使用隔离配置目录。启用前应理解本机证书信任和代理的作用范围，离线夹具不代表官方服务、登录或 Computer Use 已可用。

`/dictation/claude-stream` 先经过 helper 对端和来源检查，再核对听写能力令牌；仅允许本地 SenseVoice，不回退在线转写。流有 30 秒空闲、16 分钟会话、帧及总输入输出预算，同一时间只接受一个识别会话；连接断开后等待不可取消的原生推理结束才释放容量。新增响应头保持个人 CORS，不开放通配来源。回归见 helper WebSocket、dictation、核心宿主测试及钉住的 `claude-local` 库；其代理和证书源码在 ClaudeMom 仓库维护。
