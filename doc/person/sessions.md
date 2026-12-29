# 个人版会话管理

## 列表分页和缓存

管理器 `ProjectSessionPage.tsx` 按项目、时间或来源分组，支持搜索、详情、分页、整组选择、归档和批删。选择保留明确选中的会话对象，归档和删除分别确认；请求中禁用重复操作。`SessionRepairPanel.tsx` 保留供应商同步、索引修复报告及全量无效会话清理，列表与维护共用原动作和备份删除链路。

会话列表采用上游分节行式布局，保留服务端全库搜索、查询分页参数、操作互斥、整项目删除和删除备份页签。只管理 Codex 的模式直接显示 Codex 页；Claude 删除仍转入 `ClaudeSessionsScreen`，通用 `delete_agent_session` 不绕过个人版进程与备份保护。上游 Claude Desktop 列表可用于只读查看，删除按个人保护入口执行。

- 列表接口保留 `offset`、`limit`、`hasMore`、`totalCount`；按更新时间降序、ID 降序排列，跨库同 ID 取较新的记录，时间相同则保留候选库顺序。子会话过滤规则与原数据适配器共用。
- `list_local_sessions` 的可选 `query` 在全库去重后、分页前匹配标题、目录、ID 和供应商，大小写不敏感，空白分隔的词全部命中才保留。搜索只缓存每条记录的命中标志，不保留正文或完整标题；空查询仍走轻量索引。前端输入去抖 300 ms，切换查询回到第一页，加载中禁用分页及删除；请求版本隔离旧结果、旧错误和空页回退，离页后不提交。
- 来源分组从同一索引读取 Source 和 Originator。`list_source_group_sessions` 按规则修订号核对整组选择；规则变化后重新读取。自动清理默认关闭，只能在「来源管理」确认启用。清理和手动恢复共用备份锁，仍用于自动清理撤销的备份不能手动删除。
- 标题优先采用 `CODEX_HOME/session_index.jsonl` 的最后一条非空侧栏名称，缺失时回落数据库标题。`list_filtered_page_with_thread_names` 在搜索分页前使用同一名称，索引变化使命中缓存失效。
- 历史会话同步提供只读预览：`preview_provider_sync` 统计目标供应商、rollout 与目录影响范围，并返回执行时的备份根目录；预览不加锁、不写 rollout、不改 SQLite。实际同步会补建缺失的 canonical `threads` 行并保留备份路径，失败时返回可诊断的底层原因。
- `crates/codex-plus-data/src/storage/session_paging.rs` 的 `LocalSessionPager` 缓存 ID、排序键、来源和去重总数，翻页只读取本页 ID 的详情；不再每页从头加载 `offset + limit` 条完整会话。首次查询、库变化或缓存到期仍需重建轻量索引，缓存内存随会话数增长。
- 缓存同时检查数据库及 WAL/SHM 的文件信息和头部变化，最多复用 30 秒，避免只观察主数据库文件漏掉 WAL 提交。查询使用短读事务并及时释放连接，不在窗口闲置时占用数据库句柄。跨库没有共同事务快照，外部写入期间不承诺多次翻页结果冻结。
- Tauri `list_local_sessions` 通过 `spawn_blocking` 执行查询，沿用原返回结构；单库损坏或读取失败仍报告部分失败并保留健康库结果，不能把缓存旧数据当作成功结果。
- `storage.rs` 共用字段映射和详情读取代码；同步上游时不得在 `commands.rs` 恢复另一套全量 ID 计数和从头读取的实现。

验证：`storage/session_paging/tests.rs` 覆盖深分页、重复 ID、排序边界、WAL 更新、缓存期限、库替换及部分失败；Tauri 会话列表测试验证命令响应。删除、导入、恢复后继续复核总数和页面是否同步更新。

## 升级后项目与会话关联

- 新版 Codex 的侧栏项目存于 `~/.codex/.codex-global-state.json` 的 `local-projects`、`project-order`、`thread-project-assignments` 和宿主项目 ID 映射；数据库 `state_5.sqlite` 的 `projects`、`project_roots`、`threads.project_id` 存另一份关联。项目消失时先检查两处，不要清空用户目录。
- `codex_app_state.rs` 分别保存旧工作区路径快照与新版项目快照。当前 `local-projects` 表存在时以它为准（包括空表），旧快照只用于项目表缺失时的恢复。带 `electron-renderer-content-owner` 的新版宿主自行管理项目及账号作用域，供应商切换和旧账号旁路不再回写该状态。
- 存在 `electron-account-renderer-state-v1` 时按其 owner 保存活动和 inactive 账号的公开项目字段，只为当前仍存在的同账号补缺键，显式空值和当前顺序保留。账号快照不进入旧版跨项目合并，未知结构拒绝写回；不读取认证文件推算身份。临时副本回归覆盖切换账号、无归属旧快照和降级到无账号结构。
- `keepProjectsWithoutAccount` 默认关闭，由上游 `codex_app_state::reconcile_account_scope` 在启动前处理：非官方登录时保留本地项目，官方登录恢复账号隔离容器。原容器存于 `backups_state/account-scope/detached-renderer-state.json`，恢复时不覆盖客户端新建的账号容器；未知结构拒绝写入。它与原同账号快照补缺共同保留，不等同跨账号合并全部历史。
- 若已升级且当前侧栏只剩少量项目，先运行 `python scripts/restore_codex_projects.py` 只读预览。确认项目数据库仍在、完全退出 Codex 桌面版和管理器后，在独立终端运行 `python scripts/restore_codex_projects.py --apply`。脚本先备份原全局状态与一致性 SQLite 副本到 `~/.codex/backups_state/project-recovery/`，再恢复可明确匹配的项目和会话；显式无项目、已归档、路径不匹配或有歧义的会话不自动归类。重新启动 Codex 后核对侧栏和会话数。

## 隐藏失效会话

Codex 内“检查并隐藏失效会话 / 显示已隐藏会话”只影响显示，不删数据。后端找不到 rollout、归档或备份恢复来源后，还须本机 `thread/read` 明确确认；接口缺失、超时、权限错误不能视为失效。

隐藏 ID 存在 `codex3n.hiddenInvalidSessions.v1`，可以恢复显示。重启后不会立即抢占资源，页面可见且空闲达到复核周期后才检查；自动复核只按已隐藏 ID 查询数据库，手动“检查并隐藏失效会话”和管理器删除预览仍执行全量扫描。远程会话和仍在内存中尚未落盘的会话不能误隐藏。

## 历史轮次补载

`sessionIndexRepairEnabled` 默认开启，启动和激活时仅补消息索引投影，与默认关闭的 `providerSyncEnabled` 独立。维护区与 Codex 设置共用同一清单，仍需手动保存。Pure API 恢复旧会话先只读取得已存模型与推理档位，本机归属与配置变化均重新核验；读取失败沿用上游有界降级，不改原始会话。

`codexAppHistoryTurnRecovery` 默认关闭，共用类型、默认值与渲染公开白名单同步维护。索引修复完成后由 `history_turn_recovery::after_index_repair` 通知受管页面，`85-history-turn-recovery.js` 单次限量补载原生消息及元数据；手动和自动修复共用此入口。报告在现有 `SessionMaintenance` 展示，包含补载状态、消息页、元数据页和失败原因，不新增修复轮询。回归见 `session-index-frontend-recovery.test.ts`、`history_turn_recovery` 测试；宿主实际补载效果须单独实测。

## 管理器删除

创建失败的临时会话通过原生 pending 行的关闭回调清理，不进入本地数据库删除接口。确认前后核对 client ID、主机及 pending 对象，变化时停止；原生回调负责草稿和迟到创建结果。验证见 `session-delete-runtime.test.ts`。

- 单删和批删共用备份删除链路。删除涉及 SQLite、rollout、会话索引和新版侧栏目录；计数减少不等于完整成功，部分失败仍须报告。
- 会话历史仍被分支引用时，普通删除会显示分支标题和「定位分支」。从 Codex 侧栏或管理器点击可按会话 ID 在管理器中定位，包含已归档会话。跳转不会删除或改写任何会话；处理完分支后再重试原会话。只有残留记录、列表查不到的引用仍会阻止删除。
- 有本地会话记录的手动删除同时备份 `CODEX_HOME/visualizations/<年>/<月>/<日>/<会话 UUID>` 和 `CODEX_HOME/generated_images/<会话 UUID>` 中的普通文件，恢复会话时按原路径恢复。目录内的 `out` 等子目录随会话处理；未确认归属的 `out`、上传附件和项目文件保留。遇到链接或重解析点停止删除；删除只移除已备份且未变化的文件和空目录，不覆盖后来生成的内容。
- 侧栏垃圾桶删除本机会话后调用宿主会话列表刷新；刷新期间隐藏已删项，侧栏行的卸载由宿主负责。侧栏缓存清理及撤销覆盖本机会话的项目归属和活动 owner 的路径引用。
- `provider_sync.rs` 的侧栏清理在 `CODEX_HOME/tmp/provider-sync-tombstones.json` 记录删除墓碑，目录修复和 canonical 会话重建均跳过这些 ID；撤销删除时清除对应墓碑。最多保留最近 4096 个 ID，读取失败会退回原修复行为，可能重新出现旧会话。墓碑写入失败记录诊断，删除备份仍由原链路保存。
- Tauri 返回顶层 `status/message` 表示命令结果，领域结果放在 `deletion` 内，包含 `local_deleted/partial/failed` 和备份信息。不能再扁平化同名字段，否则批删会把成功误报为失败。
- “删除无效会话”检查全量本地数据库，不只当前页。确认后只全量扫描一次，再对每个会话用 `recheck_session_health` 单独复核、备份并删除；不能每删一个就全量重扫，否则几百个会话会长时间卡在“处理中”。相关 Codex 应用必须保持退出。
- 新版 Codex 会把旧 rollout 压缩成 `.jsonl.zst`，数据库仍可能记录原 `.jsonl` 路径。恢复来源检查识别两种文件，普通删除和撤销按实际磁盘格式备份及恢复。
- 远程、归档、有恢复文件或备份的会话受保护；确认期间恢复的会话跳过，进程重新启动时停止。中途停止仍保留已完成数量和剩余失败原因。
- 对话内容还在、但项目目录（cwd 为绝对路径且确认不存在）已删除的会话单列为第二类，单独确认后走普通备份删除；目录读取出错、相对路径或已归档的会话不列入。
- 会话页按项目分组时，组标题右侧可删除整个项目的会话：后端 `list_project_local_sessions` 按规范化路径（去 `\\?\`、统一斜杠、去尾斜杠、统一盘符大小写）在全部本地库中匹配，前端确认后逐个走普通备份删除。
- Codex 删除快照采用分离文件格式，空间预算不足时拒绝删除。自动回收保留最新 20 份及 7 天内的全部备份，仅当“超过 7 天且不在最新 20 份内”同时成立时才清理，内联与分离文件快照使用同一规则。
- Codex 会话页的“删除备份”提供搜索、分页、详情、恢复、按规则清理、单份及批量删除。标题最多显示两行，完整标题、会话 ID 和备份 token 在详情中查看。搜索匹配标题、会话 ID 和 token；勾选跨页及搜索保留，本页全选只影响可见项。批量删除一次确认后顺序调用 `delete_local_session_backup`，成功项移出选择，失败项保留并报告；操作期间禁用重复提交和页签切换，离页后不继续提交后续删除。手动删除可覆盖保留规则，确认后只删除目标清单及所属 `.files` 目录；原会话不受影响。恢复要求 Codex、ChatGPT 与 VS Code Codex 完全退出，沿用源数据库白名单和内容冲突检查。
- `BackupStore` 校验合法 token、清单版本、目录边界及链接/重解析点；未知或损坏备份保留并提示。创建、清理和恢复共用跨进程备份锁。删除分离文件时只处理所属目录的普通 `.blob` 文件，未知文件不自动清除。临时副本测试覆盖批量删除、时钟回拨、文件回收、重复清理和原文件保留。
- 清理只针对数据库能列出的本地会话，不承诺清除所有仅存在于侧栏或索引的残留。不要直接使用当前页或隐藏名单作为删除依据。

## 代码入口

- `assets/inject/renderer-inject.js` 的 `checkAndHideInvalidSessions` 及隐藏状态管理。
- `crates/codex-plus-core/src/routes.rs`：`/session/health`；`crates/codex-plus-data/src/session_health.rs`：恢复来源检查。
- `apps/codex-plus-manager/src/App.tsx`：会话管理；`apps/codex-plus-manager/src-tauri/src/commands.rs`：`delete_local_session`、`preview_invalid_local_sessions`、`delete_invalid_local_sessions`、`list_project_local_sessions`。
- `crates/codex-plus-data/src/storage.rs` / `backup.rs` / `provider_sync.rs`：删除、撤销、快照限长及索引维护。

## 回归检查

前端 `session-health.test.ts` / `session-delete-flow.test.ts`，数据层 `session_health.rs` / `storage_adapter.rs` / `provider_sync.rs`，Tauri 删除响应序列化及无效会话保护测试。需要重点覆盖远程、归档、备份、读取错误、恢复竞态、重复库记录与部分失败。

## 删除请求的主机归属

`SessionRef.host_id` 接受 snake_case 和 camelCase；缺失、空值或双字段不一致视为未知来源。桥接 `/delete` 与启动器数据服务都要求 `require_local_delete()`，只有明确 `local` 才进入本机 SQLite 删除。管理器从本机数据库列表发起的删除明确传 `local`；远程请求通过捕获的原生主机客户端处理，不能因为 thread ID 相同回退到本机。会话保护与备份删除响应仍沿用 `deletion` 包装。验证在 models、routes 与 `cdp_bridge.rs` 的主机归属用例。

## Claude Code 会话管理

全局会话页的 Claude 页签与独立 Claude 导航共用 `ClaudeSessionsScreen`。多 Agent 摘要列表点击 Claude 删除时转到该页；Tauri `delete_agent_session` 拒绝 Claude 删除，避免绕过下述进程、路径、备份和恢复检查。Grok 继续沿用上游移入废纸篓的独立入口。

- Claude 工具的“全局管理 → 会话管理”使用独立 `claudeSessions` 路由和 `screens/ClaudeSessionsScreen.tsx`，不触发 Codex 会话维护。列表按项目或时间分组，默认每页 50 条；标题、目录、ID 搜索由后端在分页前执行。详情按需读取用户与 Claude 对话，工具调用和思考默认折叠，附件只显示类型和名称。
- 数据入口为 `crates/codex-plus-data/src/claude_sessions/`。扫描默认 `~/.claude` 和 `CLAUDE_CONFIG_DIR`，规范化并去重配置目录；只列出 `projects/<project>/<uuid>.jsonl` 主会话，子代理目录随主会话处理。摘要缓存文件长度和修改时间，读取文件头尾；正文按 UUID、parentUuid 重建最新分支，合并同一回复的流式块。单行超过 16 MiB 会跳过并提示；正文扫描超过 512 MiB 或 10 万节点时停止，提示从 Claude Code 导出。
- 每个会话使用文件路径摘要作为 `key`，不能用会话 ID 合并不同位置的文件。项目删除在全量本机会话中匹配规范化目录，预览返回固定目标集合；预览最多保留 10 分钟，执行只接受后端 token。异常会话、重复 ID 或桌面端关联歧义受保护。
- 桌面端附加信息从用户数据目录下 `Claude/claude-code-sessions`、`Claude-3p/claude-code-sessions` 读取，Windows 检查 Local 与 Roaming，macOS 使用 Application Support，Linux 使用 XDG 配置目录。只处理 `cliSessionId` 与 cwd 可明确匹配的 `local_*.json`；目录缺失不影响正文列表。无法完整检查桌面信息时拒绝删除，防止留下无法判断归属的记录。
- Tauri 接口独立注册于 `commands/claude_sessions.rs`：`list_claude_sessions`、`read_claude_session`、`preview_claude_session_deletion`、`delete_claude_sessions`、`list_claude_session_backups`、`restore_claude_session`。列表保留 `sessions/offset/limit/totalCount/hasMore/warnings`；详情使用 `messages` 分页；删除返回 `outcomes` 内的逐项 `status/message/backupToken` 与 `stopped`，部分完成时外层状态为 `partial`。
- 删除和恢复要求 Claude 桌面端、原生 CLI、Node/Bun/Deno 启动的 CLI 全部退出；无法读取相关脚本进程命令行时也拒绝操作。逐项复核进程和文件 SHA-256，重新启动或文件变化即停止。路径校验拒绝上级目录、符号链接和 Windows 重解析点。
- 删除先备份主记录、对应会话目录及明确关联的 `history.jsonl` 条目、`sessions-index.json` 条目和桌面元数据，再修改源文件。项目源码、工作树和共享 memory 保留。共享索引保留其他记录与未知字段；索引损坏时不继续删除。
- 备份位于管理器状态目录的 `backups/claude-sessions/<token>/`，包含清单与原始文件，保留最新 20 份及 7 天内全部快照；超过 7 天且排在最新 20 份之外才清理。备份页支持按规则清理及确认后删除单份备份，未知文件和越界路径拒绝处理。删除部分完成仍返回备份 token；恢复先检查全部冲突，再还原文件并合并该会话的索引条目，已有不同内容时停止，重复恢复不追加重复记录。
- Codex 备份命令集中在 `commands/session_backups.rs`，Claude 备份命令继续位于 `commands/claude_sessions.rs`；均只接受后端 token，不接收前端文件路径，清理在阻塞线程执行。
- 首版管理本机文件，不接入云端、SSH、WSL，也不创建桌面端历史索引。默认开启后台写入的应用必须完全退出后再操作。

验证入口：数据层 `claude_sessions/tests.rs`、`claude_sessions/deletion/tests.rs`；管理器 `claude-sessions.test.ts`。`cargo test -p codex-plus-data inspect_local_claude_sessions -- --ignored --nocapture` 可显式执行本机只读检查，不输出标题或消息正文。Windows 本机读盘、消息读取和进程保护已验证；桌面端元数据使用测试样本，macOS、Linux 的真实应用行为尚未验证。
