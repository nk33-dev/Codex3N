use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

#[cfg(any(target_os = "macos", test))]
pub mod macos;

pub const DEFAULT_REPOSITORY: &str = "nk33-dev/Codex3N";
pub const DEFAULT_LATEST_JSON_URL: &str =
    "https://github.com/nk33-dev/Codex3N/releases/latest/download/latest.json";
/// 发布侧生成的校验和文件名；客户端在 asset 元数据缺少 sha256 时回落到它。
pub const SHA256SUMS_ASSET_NAME: &str = "SHA256SUMS.txt";
/// 逃生开关：允许安装不高于当前版本的包（默认关闭）。
pub const ALLOW_DOWNGRADE_ENV: &str = "CODEX_PLUS_UPDATE_ALLOW_DOWNGRADE";
/// 逃生开关：允许在发布方未提供 sha256 时继续安装（默认关闭）。
pub const ALLOW_UNVERIFIED_ENV: &str = "CODEX_PLUS_UPDATE_ALLOW_UNVERIFIED";
const UPDATE_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const UPDATE_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(600);
/// 计算文件 sha256 时的分块大小，避免把安装包整份读进内存。
const SHA256_READ_BUFFER_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReleaseAsset {
    pub name: String,
    pub browser_download_url: String,
    /// 发布方给出的该产物 sha256（小写 hex）；缺省表示无可信校验和。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Release {
    pub version: String,
    pub url: String,
    pub body: String,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    /// 选中产物的 sha256（小写 hex，来自 latest.json 的 `sha256`/`digest` 或 API 的 `digest`）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_sha256: Option<String>,
    /// release 里 `SHA256SUMS.txt` 的下载地址，作为产物自身 sha256 的回落来源。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256sums_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UpdateCheck {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub release_summary: String,
    pub asset_name: Option<String>,
    pub asset_url: Option<String>,
    pub update_available: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UpdateInstall {
    pub release: Release,
    pub installer_path: PathBuf,
    pub launched: bool,
}

/// 更新过程中可被前端消费的真实阶段。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateStage {
    Downloading,
    Writing,
    Launching,
}

/// 传给 UI 的进度事件；percent 仅在下载阶段且响应带 Content-Length 时存在。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgress {
    pub stage: UpdateStage,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<f64>,
    pub elapsed_ms: u64,
}

pub fn parse_version_tag(value: &str) -> anyhow::Result<Vec<u64>> {
    let normalized = value.trim().trim_start_matches(['v', 'V']);
    let (core, suffix) = normalized
        .split_once('-')
        .map_or((normalized, None), |(core, suffix)| (core, Some(suffix)));
    let mut digits = String::new();
    for ch in core.chars() {
        if ch.is_ascii_digit() || ch == '.' {
            digits.push(ch);
        } else {
            break;
        }
    }
    if digits.is_empty() {
        anyhow::bail!("Invalid version tag: {value}");
    }
    let mut segments = digits
        .split('.')
        .map(|part| part.parse::<u64>().map_err(Into::into))
        .collect::<anyhow::Result<Vec<_>>>()?;
    if let Some(suffix) = suffix {
        let suffix = suffix.to_ascii_lowercase();
        if let Some(revision) = suffix.strip_prefix("3n.") {
            let revision = revision
                .split('.')
                .next()
                .ok_or_else(|| anyhow::anyhow!("Invalid Codex3N version tag: {value}"))?;
            segments.push(revision.parse::<u64>()?);
        }
    }
    Ok(segments)
}

pub fn is_newer_version(candidate: &str, current: &str) -> anyhow::Result<bool> {
    let mut left = parse_version_tag(candidate)?;
    let mut right = parse_version_tag(current)?;
    let len = left.len().max(right.len());
    left.resize(len, 0);
    right.resize(len, 0);
    Ok(left > right)
}

pub fn release_from_github_payload(payload: &Value) -> anyhow::Result<Release> {
    let version = payload
        .get("tag_name")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("release payload missing tag_name"))?
        .to_string();
    let assets = payload
        .get("assets")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(asset_from_github_entry)
        .collect::<Vec<_>>();
    let selected = select_update_asset_entry(&assets);
    let sha256sums_url = find_asset_url(&assets, SHA256SUMS_ASSET_NAME);
    Ok(Release {
        version,
        url: payload
            .get("html_url")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        body: payload
            .get("body")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        asset_name: selected.as_ref().map(|asset| asset.name.clone()),
        asset_url: selected
            .as_ref()
            .map(|asset| asset.browser_download_url.clone()),
        asset_sha256: selected.and_then(|asset| asset.sha256),
        sha256sums_url,
    })
}

pub fn release_from_latest_json_payload(payload: &Value) -> anyhow::Result<Release> {
    let version = payload
        .get("version")
        .or_else(|| payload.get("tag_name"))
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("latest.json missing version"))?
        .to_string();
    let assets = payload
        .get("assets")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(asset_from_latest_json_entry)
        .collect::<Vec<_>>();
    let selected = select_update_asset_entry(&assets);
    let sha256sums_url = find_asset_url(&assets, SHA256SUMS_ASSET_NAME);
    Ok(Release {
        version,
        url: payload
            .get("url")
            .or_else(|| payload.get("html_url"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        body: payload
            .get("body")
            .or_else(|| payload.get("release_summary"))
            .or_else(|| payload.get("notes"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        asset_name: selected.as_ref().map(|asset| asset.name.clone()),
        asset_url: selected
            .as_ref()
            .map(|asset| asset.browser_download_url.clone()),
        asset_sha256: selected.and_then(|asset| asset.sha256),
        sha256sums_url,
    })
}

/// 解析 GitHub Releases API 的 asset 条目；`digest` 是新字段，形如 `sha256:<hex>`。
fn asset_from_github_entry(asset: &Value) -> Option<ReleaseAsset> {
    Some(ReleaseAsset {
        name: asset.get("name")?.as_str()?.to_string(),
        browser_download_url: asset.get("browser_download_url")?.as_str()?.to_string(),
        sha256: asset
            .get("digest")
            .and_then(Value::as_str)
            .and_then(normalize_sha256),
    })
}

/// 解析发布侧静态 latest.json 的 asset 条目；`sha256` 是首选字段，`digest` 兼容 API 形态。
fn asset_from_latest_json_entry(asset: &Value) -> Option<ReleaseAsset> {
    Some(ReleaseAsset {
        name: asset.get("name")?.as_str()?.to_string(),
        browser_download_url: asset
            .get("url")
            .or_else(|| asset.get("browser_download_url"))?
            .as_str()?
            .to_string(),
        sha256: asset
            .get("sha256")
            .or_else(|| asset.get("digest"))
            .and_then(Value::as_str)
            .and_then(normalize_sha256),
    })
}

fn find_asset_url(assets: &[ReleaseAsset], file_name: &str) -> Option<String> {
    assets
        .iter()
        .find(|asset| asset.name == file_name)
        .map(|asset| asset.browser_download_url.clone())
}

/// 按平台挑出最合适的产物（含发布方给出的 sha256）。
pub fn select_update_asset_entry(assets: &[ReleaseAsset]) -> Option<ReleaseAsset> {
    select_update_asset_entry_by(assets, platform_asset_rank)
}

fn select_update_asset_entry_by(
    assets: &[ReleaseAsset],
    rank_of: impl Fn(&str) -> u8,
) -> Option<ReleaseAsset> {
    let mut best: Option<(u8, &ReleaseAsset)> = None;
    for asset in assets {
        if asset.name.trim().is_empty() || asset.browser_download_url.trim().is_empty() {
            continue;
        }
        let rank = rank_of(&asset.name.to_ascii_lowercase());
        if rank >= 2 {
            continue;
        }
        if best
            .as_ref()
            .map_or(true, |(best_rank, _)| rank < *best_rank)
        {
            best = Some((rank, asset));
        }
    }
    best.map(|(_, asset)| asset.clone())
}

pub fn select_update_asset(assets: &[(String, String)]) -> Option<ReleaseAsset> {
    select_update_asset_by(assets, platform_asset_rank)
}

fn select_update_asset_by(
    assets: &[(String, String)],
    rank_of: impl Fn(&str) -> u8,
) -> Option<ReleaseAsset> {
    let entries = assets
        .iter()
        .map(|(name, url)| ReleaseAsset {
            name: name.clone(),
            browser_download_url: url.clone(),
            sha256: None,
        })
        .collect::<Vec<_>>();
    select_update_asset_entry_by(&entries, rank_of)
}

pub async fn fetch_latest_release(latest_json_url: &str) -> anyhow::Result<Release> {
    let client = update_http_client()?;
    let payload = client
        .get(latest_json_url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await?
        .error_for_status()?
        .json::<Value>()
        .await?;
    release_from_latest_json_payload(&payload)
}

pub async fn check_for_update(current_version: &str) -> anyhow::Result<UpdateCheck> {
    let release = fetch_latest_release(DEFAULT_LATEST_JSON_URL).await?;
    let update_available = is_newer_version(&release.version, current_version)?;
    Ok(UpdateCheck {
        current_version: current_version.to_string(),
        latest_version: Some(release.version),
        release_summary: release.body,
        asset_name: release.asset_name,
        asset_url: release.asset_url,
        update_available,
    })
}

/// 更新安装的两道保护开关。默认全关：拒绝降级，且拒绝无校验和的产物。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct UpdatePolicy {
    /// `CODEX_PLUS_UPDATE_ALLOW_DOWNGRADE=1`：允许安装不高于当前版本的包。
    pub allow_downgrade: bool,
    /// `CODEX_PLUS_UPDATE_ALLOW_UNVERIFIED=1`：允许在发布方未提供 sha256 时安装。
    pub allow_unverified: bool,
}

impl UpdatePolicy {
    pub fn from_env() -> Self {
        Self {
            allow_downgrade: env_flag_enabled(ALLOW_DOWNGRADE_ENV),
            allow_unverified: env_flag_enabled(ALLOW_UNVERIFIED_ENV),
        }
    }
}

fn env_flag_enabled(name: &str) -> bool {
    std::env::var(name).is_ok_and(|value| {
        let value = value.trim();
        !value.is_empty() && value != "0" && !value.eq_ignore_ascii_case("false")
    })
}

pub async fn perform_update(
    release: &Release,
    download_dir: &Path,
) -> anyhow::Result<UpdateInstall> {
    perform_update_with_progress(release, download_dir, |_| {}).await
}

pub async fn perform_update_with_progress<F>(
    release: &Release,
    download_dir: &Path,
    mut on_progress: F,
) -> anyhow::Result<UpdateInstall>
where
    F: FnMut(UpdateProgress) + Send,
{
    let policy = UpdatePolicy::from_env();
    enforce_upgrade_target(release, env!("CARGO_PKG_VERSION"), policy)?;
    let expected_sha256 = resolve_expected_sha256(release, DEFAULT_LATEST_JSON_URL).await;
    anyhow::ensure!(
        expected_sha256.is_some() || policy.allow_unverified,
        "发布方未提供安装包 sha256 校验和，已拒绝安装"
    );
    let (installer_path, downloaded_bytes, total_bytes) =
        match downloaded_installer(release, download_dir) {
            Some((path, bytes)) => (path, bytes, Some(bytes)),
            None => {
                download_release_asset_with_progress(release, download_dir, &mut on_progress)
                    .await?
            }
        };

    if let Some(expected) = expected_sha256 {
        if let Err(error) = verify_asset_sha256(&installer_path, &expected) {
            let _ = std::fs::remove_file(&installer_path);
            let _ = std::fs::remove_file(completion_marker(&installer_path));
            return Err(error);
        }
    }
    let launch_started = Instant::now();
    on_progress(UpdateProgress {
        stage: UpdateStage::Launching,
        downloaded_bytes,
        total_bytes,
        percent: None,
        elapsed_ms: 0,
    });
    #[cfg(target_os = "macos")]
    let launch_result = {
        let path = installer_path.clone();
        let version = release.version.clone();
        tokio::task::spawn_blocking(move || macos::launch_update(&path, &version))
            .await
            .map_err(|error| anyhow::anyhow!("准备 macOS 自动更新失败：{error}"))?
    };
    #[cfg(not(target_os = "macos"))]
    let launch_result = launch_installer(&installer_path);
    if let Err(error) = launch_result {
        let _ = crate::diagnostic_log::append_diagnostic_log(
            "update.launch.failed",
            json!({
                "version": release.version,
                "assetName": release.asset_name,
                "installerPath": installer_path.to_string_lossy(),
                "elapsedMs": launch_started.elapsed().as_millis() as u64,
                "error": error.to_string()
            }),
        );
        return Err(error);
    }
    let _ = crate::diagnostic_log::append_diagnostic_log(
        "update.launch.completed",
        json!({
            "version": release.version,
            "assetName": release.asset_name,
            "installerPath": installer_path.to_string_lossy()
        }),
    );
    Ok(UpdateInstall {
        release: release.clone(),
        installer_path,
        launched: true,
    })
}

/// 下载安装包并做校验，返回已落盘的安装包路径；**不启动安装包**。
///
/// 判定顺序（fail closed）：
/// 1. 降级保护：目标版本必须高于 `current_version`，否则拒绝（除非 `policy.allow_downgrade`）。
/// 2. `expected_sha256` 为 `None`（发布方未提供）时直接拒绝，不写盘（除非 `policy.allow_unverified`）。
/// 3. 下载写盘后比对 sha256；不匹配则删除文件并报错，绝不交给调用方启动。
pub async fn download_and_verify_update(
    release: &Release,
    download_dir: &Path,
    current_version: &str,
    expected_sha256: Option<String>,
    policy: UpdatePolicy,
) -> anyhow::Result<PathBuf> {
    enforce_upgrade_target(release, current_version, policy)?;
    let url = release
        .asset_url
        .as_deref()
        .ok_or_else(|| anyhow::anyhow!("没有可下载的 Release asset"))?;
    let expected_sha256 = match expected_sha256 {
        Some(value) => Some(normalize_sha256(&value).ok_or_else(|| {
            anyhow::anyhow!("发布方提供的 sha256 校验和格式非法：{value}，已拒绝安装")
        })?),
        None => None,
    };
    if expected_sha256.is_none() && !policy.allow_unverified {
        let _ = crate::diagnostic_log::append_diagnostic_log(
            "update.verify.missing_checksum_rejected",
            json!({ "version": release.version, "assetName": release.asset_name }),
        );
        anyhow::bail!(
            "发布方未提供安装包 sha256 校验和，已拒绝安装；确认风险后可设置 {ALLOW_UNVERIFIED_ENV}=1 跳过校验"
        );
    }
    let _ = crate::diagnostic_log::append_diagnostic_log(
        "update.perform.start",
        json!({
            "version": release.version,
            "assetName": release.asset_name,
            "assetUrl": url,
            "expectedSha256": expected_sha256,
            "downloadTimeoutSeconds": UPDATE_DOWNLOAD_TIMEOUT.as_secs()
        }),
    );
    let response = match update_http_client()?.get(url).send().await {
        Ok(response) => response,
        Err(error) => {
            let _ = crate::diagnostic_log::append_diagnostic_log(
                "update.download.failed",
                json!({ "version": release.version, "assetName": release.asset_name, "error": error.to_string() }),
            );
            return Err(anyhow::anyhow!("下载安装包失败：{error}"));
        }
    };
    let response = match response.error_for_status() {
        Ok(response) => response,
        Err(error) => {
            let _ = crate::diagnostic_log::append_diagnostic_log(
                "update.download.bad_status",
                json!({ "version": release.version, "assetName": release.asset_name, "error": error.to_string() }),
            );
            return Err(anyhow::anyhow!("下载安装包失败：{error}"));
        }
    };
    let bytes = match response.bytes().await {
        Ok(bytes) => bytes,
        Err(error) => {
            let _ = crate::diagnostic_log::append_diagnostic_log(
                "update.download.body_failed",
                json!({ "version": release.version, "assetName": release.asset_name, "error": error.to_string() }),
            );
            return Err(anyhow::anyhow!("读取安装包失败：{error}"));
        }
    };
    let _ = crate::diagnostic_log::append_diagnostic_log(
        "update.download.completed",
        json!({
            "version": release.version,
            "assetName": release.asset_name,
            "bytes": bytes.len()
        }),
    );
    let installer_path = match download_asset_to(release, &bytes, download_dir) {
        Ok(path) => path,
        Err(error) => {
            let _ = crate::diagnostic_log::append_diagnostic_log(
                "update.write.failed",
                json!({
                    "version": release.version,
                    "assetName": release.asset_name,
                    "downloadDir": download_dir.to_string_lossy(),
                    "bytes": bytes.len(),
                    "error": error.to_string()
                }),
            );
            return Err(error);
        }
    };
    let _ = crate::diagnostic_log::append_diagnostic_log(
        "update.write.completed",
        json!({
            "version": release.version,
            "assetName": release.asset_name,
            "installerPath": installer_path.to_string_lossy(),
            "bytes": bytes.len()
        }),
    );
    match expected_sha256 {
        Some(expected) => {
            if let Err(error) = verify_asset_sha256(&installer_path, &expected) {
                // 校验失败必须让文件不可用：删掉落盘的安装包，不启动安装程序。
                let removed = std::fs::remove_file(&installer_path).is_ok();
                let _ = std::fs::remove_file(completion_marker(&installer_path));
                let _ = crate::diagnostic_log::append_diagnostic_log(
                    "update.verify.failed",
                    json!({
                        "version": release.version,
                        "assetName": release.asset_name,
                        "installerPath": installer_path.to_string_lossy(),
                        "removed": removed,
                        "error": error.to_string()
                    }),
                );
                return Err(anyhow::anyhow!(
                    "安装包 sha256 校验未通过，已删除下载文件：{error}"
                ));
            }
            let _ = crate::diagnostic_log::append_diagnostic_log(
                "update.verify.completed",
                json!({
                    "version": release.version,
                    "assetName": release.asset_name,
                    "installerPath": installer_path.to_string_lossy(),
                    "sha256": expected
                }),
            );
        }
        None => {
            let _ = crate::diagnostic_log::append_diagnostic_log(
                "update.verify.skipped_by_escape_switch",
                json!({
                    "version": release.version,
                    "assetName": release.asset_name,
                    "escapeSwitch": ALLOW_UNVERIFIED_ENV
                }),
            );
        }
    }
    Ok(installer_path)
}

/// 降级保护：目标版本不高于当前版本时拒绝安装。
fn enforce_upgrade_target(
    release: &Release,
    current_version: &str,
    policy: UpdatePolicy,
) -> anyhow::Result<()> {
    let newer = is_newer_version(&release.version, current_version).map_err(|error| {
        anyhow::anyhow!(
            "无法比较目标版本 {} 与当前版本 {current_version}：{error}，已拒绝安装",
            release.version
        )
    })?;
    if !newer {
        if policy.allow_downgrade {
            let _ = crate::diagnostic_log::append_diagnostic_log(
                "update.downgrade.allowed",
                json!({
                    "version": release.version,
                    "currentVersion": current_version,
                    "escapeSwitch": ALLOW_DOWNGRADE_ENV
                }),
            );
            return Ok(());
        }
        let _ = crate::diagnostic_log::append_diagnostic_log(
            "update.downgrade.rejected",
            json!({ "version": release.version, "currentVersion": current_version }),
        );
        anyhow::bail!(
            "目标版本 {} 不高于当前版本 {current_version}，已拒绝安装；如确需降级可设置 {ALLOW_DOWNGRADE_ENV}=1",
            release.version
        );
    }
    Ok(())
}

/// 尽力取得本次安装的期望 sha256（已归一化）。取不到返回 `None`，由调用方按失败关闭处理。
///
/// 来源顺序：Release 自带的 `asset_sha256` → Release 自带的 `SHA256SUMS.txt` →
/// 由产物 URL 推出的同目录 `SHA256SUMS.txt`（同 tag，最贴近本次安装的产物）→
/// 重新拉取 latest.json（管理器前端不会转发 sha256 字段，这里是版本匹配时的兜底）。
async fn resolve_expected_sha256(release: &Release, latest_json_url: &str) -> Option<String> {
    if let Some(value) = release.asset_sha256.as_deref().and_then(normalize_sha256) {
        return Some(value);
    }
    let client = match update_http_client() {
        Ok(client) => client,
        Err(error) => {
            let _ = crate::diagnostic_log::append_diagnostic_log(
                "update.verify.metadata_unavailable",
                json!({ "version": release.version, "reason": error.to_string() }),
            );
            return None;
        }
    };
    let declared_sums_url = release.sha256sums_url.clone().or_else(|| {
        release
            .asset_url
            .as_deref()
            .and_then(|url| sibling_asset_url(url, SHA256SUMS_ASSET_NAME))
    });
    if let Some(url) = declared_sums_url.as_deref() {
        if let Some(found) = fetch_sha256sums(&client, url, release.asset_name.as_deref()).await {
            return Some(found);
        }
    }
    let payload = match fetch_latest_payload(&client, latest_json_url).await {
        Ok(payload) => payload,
        Err(error) => {
            let _ = crate::diagnostic_log::append_diagnostic_log(
                "update.verify.metadata_unavailable",
                json!({ "version": release.version, "reason": error.to_string() }),
            );
            return None;
        }
    };
    // 只信任同一版本的元数据，避免误用其它 release 的校验和。
    let same_version = payload
        .get("version")
        .or_else(|| payload.get("tag_name"))
        .and_then(Value::as_str)
        .is_some_and(|value| same_release_version(value, &release.version));
    if !same_version {
        let _ = crate::diagnostic_log::append_diagnostic_log(
            "update.verify.metadata_version_mismatch",
            json!({ "version": release.version }),
        );
        return None;
    }
    let assets = payload
        .get("assets")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(asset_from_latest_json_entry)
        .collect::<Vec<_>>();
    if let Some(name) = release.asset_name.as_deref() {
        if let Some(found) = assets
            .iter()
            .find(|asset| asset.name == name)
            .and_then(|asset| asset.sha256.clone())
        {
            return Some(found);
        }
    }
    let sums_url = find_asset_url(&assets, SHA256SUMS_ASSET_NAME)?;
    fetch_sha256sums(&client, &sums_url, release.asset_name.as_deref()).await
}

/// 把产物下载地址换成同目录下的另一个文件名（release 产物都放在同一层）。
pub fn sibling_asset_url(asset_url: &str, file_name: &str) -> Option<String> {
    let trimmed = asset_url.trim();
    if trimmed.is_empty() || file_name.trim().is_empty() {
        return None;
    }
    let (prefix, _) = trimmed.rsplit_once('/')?;
    if prefix.is_empty() {
        return None;
    }
    Some(format!("{prefix}/{file_name}"))
}

/// 仅供测试：用可替换的 latest.json 地址跑一遍校验和解析。
#[doc(hidden)]
pub async fn resolve_expected_sha256_for_tests(
    release: &Release,
    latest_json_url: &str,
) -> Option<String> {
    resolve_expected_sha256(release, latest_json_url).await
}

fn same_release_version(left: &str, right: &str) -> bool {
    match (parse_version_tag(left), parse_version_tag(right)) {
        (Ok(left), Ok(right)) => {
            let len = left.len().max(right.len());
            let mut left = left;
            let mut right = right;
            left.resize(len, 0);
            right.resize(len, 0);
            left == right
        }
        _ => left.trim().eq_ignore_ascii_case(right.trim()),
    }
}

async fn fetch_latest_payload(client: &reqwest::Client, url: &str) -> anyhow::Result<Value> {
    Ok(client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await?
        .error_for_status()?
        .json::<Value>()
        .await?)
}

async fn fetch_sha256sums(
    client: &reqwest::Client,
    url: &str,
    file_name: Option<&str>,
) -> Option<String> {
    let file_name = file_name?;
    let text = match client.get(url).send().await {
        Ok(response) => match response.error_for_status() {
            Ok(response) => match response.text().await {
                Ok(text) => text,
                Err(error) => {
                    log_sums_unavailable(url, &error.to_string());
                    return None;
                }
            },
            Err(error) => {
                log_sums_unavailable(url, &error.to_string());
                return None;
            }
        },
        Err(error) => {
            log_sums_unavailable(url, &error.to_string());
            return None;
        }
    };
    let found = parse_sha256sums(&text, file_name);
    if found.is_none() {
        let _ = crate::diagnostic_log::append_diagnostic_log(
            "update.verify.sums_missing_entry",
            json!({ "sumsUrl": url, "assetName": file_name }),
        );
    }
    found
}

fn log_sums_unavailable(url: &str, reason: &str) {
    let _ = crate::diagnostic_log::append_diagnostic_log(
        "update.verify.sums_unavailable",
        json!({ "sumsUrl": url, "error": reason }),
    );
}

/// 只下载、不安装：「有可用更新时自动下载」在后台调用，用户点「安装」时 [perform_update_with_progress]
/// 直接用下好的安装包。已经下好的不再下载。返回安装包路径。
pub async fn download_update_with_progress<F>(
    release: &Release,
    download_dir: &Path,
    mut on_progress: F,
) -> anyhow::Result<PathBuf>
where
    F: FnMut(UpdateProgress) + Send,
{
    if let Some((path, _)) = downloaded_installer(release, download_dir) {
        return Ok(path);
    }
    let (path, _, _) =
        download_release_asset_with_progress(release, download_dir, &mut on_progress).await?;
    Ok(path)
}

/// 下载完成的标记文件：安装包旁边的 `<安装包>.complete`，内容是安装包字节数。
/// 只有标记在、且字节数和安装包一致，才算下好了（下到一半退出、或文件被改过都不算）。
fn completion_marker(path: &Path) -> PathBuf {
    let mut name = path
        .file_name()
        .map(|name| name.to_os_string())
        .unwrap_or_default();
    name.push(".complete");
    path.with_file_name(name)
}

/// 这个版本的安装包是否已经完整下载：返回路径和字节数。
pub fn downloaded_installer(release: &Release, download_dir: &Path) -> Option<(PathBuf, u64)> {
    let name = release.asset_name.as_ref()?;
    let path = download_dir.join(safe_asset_name(name).ok()?);
    let expected: u64 = std::fs::read_to_string(completion_marker(&path))
        .ok()?
        .trim()
        .parse()
        .ok()?;
    let actual = std::fs::metadata(&path).ok()?.len();
    (expected > 0 && expected == actual).then_some((path, actual))
}

async fn download_release_asset_with_progress<F>(
    release: &Release,
    download_dir: &Path,
    on_progress: &mut F,
) -> anyhow::Result<(PathBuf, u64, Option<u64>)>
where
    F: FnMut(UpdateProgress),
{
    let url = release
        .asset_url
        .as_ref()
        .ok_or_else(|| anyhow::anyhow!("没有可下载的 Release asset"))?;
    let download_started = Instant::now();
    let _ = crate::diagnostic_log::append_diagnostic_log(
        "update.perform.start",
        json!({
            "version": release.version,
            "assetName": release.asset_name,
            "assetUrl": url,
            "downloadTimeoutSeconds": UPDATE_DOWNLOAD_TIMEOUT.as_secs()
        }),
    );
    let response = match update_http_client()?.get(url).send().await {
        Ok(response) => response,
        Err(error) => {
            let _ = crate::diagnostic_log::append_diagnostic_log(
                "update.download.failed",
                json!({
                    "version": release.version,
                    "assetName": release.asset_name,
                    "elapsedMs": download_started.elapsed().as_millis() as u64,
                    "error": error.to_string()
                }),
            );
            return Err(anyhow::anyhow!("下载安装包失败：{error}"));
        }
    };
    let response = match response.error_for_status() {
        Ok(response) => response,
        Err(error) => {
            let _ = crate::diagnostic_log::append_diagnostic_log(
                "update.download.bad_status",
                json!({
                    "version": release.version,
                    "assetName": release.asset_name,
                    "elapsedMs": download_started.elapsed().as_millis() as u64,
                    "error": error.to_string()
                }),
            );
            return Err(anyhow::anyhow!("下载安装包失败：{error}"));
        }
    };

    // 用流式读取替代 response.bytes()，让 UI 能拿到真实下载字节数；
    // 仍先把完整安装包收集到内存，写盘行为与旧实现保持一致。
    let total_bytes = response.content_length();
    on_progress(UpdateProgress {
        stage: UpdateStage::Downloading,
        downloaded_bytes: 0,
        total_bytes,
        percent: total_bytes.filter(|total| *total > 0).map(|_| 0.0),
        elapsed_ms: 0,
    });
    let mut bytes = Vec::new();
    let mut downloaded_bytes = 0_u64;
    let mut last_percent_bucket = -1_i32;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(chunk) => chunk,
            Err(error) => {
                let _ = crate::diagnostic_log::append_diagnostic_log(
                    "update.download.body_failed",
                    json!({
                        "version": release.version,
                        "assetName": release.asset_name,
                        "downloadedBytes": downloaded_bytes,
                        "elapsedMs": download_started.elapsed().as_millis() as u64,
                        "error": error.to_string()
                    }),
                );
                return Err(anyhow::anyhow!("读取安装包失败：{error}"));
            }
        };
        downloaded_bytes += chunk.len() as u64;
        bytes.extend_from_slice(&chunk);
        let percent = total_bytes
            .filter(|total| *total > 0)
            .map(|total| (downloaded_bytes as f64 / total as f64 * 100.0).clamp(0.0, 100.0));
        let percent_bucket = percent.map(|value| value.floor() as i32).unwrap_or(-1);
        let finished_known_total = total_bytes.is_some_and(|total| downloaded_bytes >= total);
        if percent.is_none() || percent_bucket > last_percent_bucket || finished_known_total {
            last_percent_bucket = percent_bucket;
            on_progress(UpdateProgress {
                stage: UpdateStage::Downloading,
                downloaded_bytes,
                total_bytes,
                percent,
                elapsed_ms: download_started.elapsed().as_millis() as u64,
            });
        }
    }
    let _ = crate::diagnostic_log::append_diagnostic_log(
        "update.download.completed",
        json!({
            "version": release.version,
            "assetName": release.asset_name,
            "bytes": bytes.len(),
            "totalBytes": total_bytes,
            "elapsedMs": download_started.elapsed().as_millis() as u64
        }),
    );

    on_progress(UpdateProgress {
        stage: UpdateStage::Writing,
        downloaded_bytes,
        total_bytes,
        percent: None,
        elapsed_ms: 0,
    });
    let write_started = Instant::now();
    let installer_path = match download_asset_to(release, &bytes, download_dir) {
        Ok(path) => path,
        Err(error) => {
            let _ = crate::diagnostic_log::append_diagnostic_log(
                "update.write.failed",
                json!({
                    "version": release.version,
                    "assetName": release.asset_name,
                    "downloadDir": download_dir.to_string_lossy(),
                    "bytes": bytes.len(),
                    "elapsedMs": write_started.elapsed().as_millis() as u64,
                    "error": error.to_string()
                }),
            );
            return Err(error);
        }
    };
    let _ = crate::diagnostic_log::append_diagnostic_log(
        "update.write.completed",
        json!({
            "version": release.version,
            "assetName": release.asset_name,
            "installerPath": installer_path.to_string_lossy(),
            "bytes": bytes.len(),
            "elapsedMs": write_started.elapsed().as_millis() as u64
        }),
    );
    Ok((installer_path, downloaded_bytes, total_bytes))
}

fn update_http_client() -> anyhow::Result<reqwest::Client> {
    // 更新与安装包下载同样要走系统代理：在需要代理才能访问 GitHub 的网络里，
    // 直连会一直超时，用户看到的是「检查更新成功但下载/安装失败」（#1329）。
    // 复用统一构造器，保留原有连接/总超时语义。
    crate::http_client::proxied_client_with_timeouts(
        &format!("Codex3N/{}", crate::version::VERSION),
        UPDATE_CONNECT_TIMEOUT,
        UPDATE_DOWNLOAD_TIMEOUT,
    )
}

pub fn download_asset_to(
    release: &Release,
    bytes: &[u8],
    download_dir: &Path,
) -> anyhow::Result<PathBuf> {
    let name = release
        .asset_name
        .as_ref()
        .ok_or_else(|| anyhow::anyhow!("没有可下载的 Release asset"))?;
    let safe = safe_asset_name(name)?;
    std::fs::create_dir_all(download_dir)?;
    let path = download_dir.join(safe);
    // 先写临时文件再改名，最后写完成标记：中途退出不会留下一个看着完整的半截安装包。
    let marker = completion_marker(&path);
    let _ = std::fs::remove_file(&marker);
    let mut partial_name = path
        .file_name()
        .map(|name| name.to_os_string())
        .unwrap_or_default();
    partial_name.push(".part");
    let partial = path.with_file_name(partial_name);
    std::fs::write(&partial, bytes)?;
    std::fs::rename(&partial, &path)?;
    std::fs::write(&marker, bytes.len().to_string())?;
    // 历史安装包会一直留在 updates/ 里占磁盘（#2544）：每次下载成功后只保留
    // 最近 `UPDATE_KEEP_INSTALLERS` 个安装包（含本次），其余删除。清理失败
    // 不影响本次更新。
    prune_old_installers(download_dir, &path);
    Ok(path)
}

const UPDATE_KEEP_INSTALLERS: usize = 2;

fn prune_old_installers(download_dir: &Path, current: &Path) {
    let Ok(entries) = std::fs::read_dir(download_dir) else {
        return;
    };
    let mut installers: Vec<(std::time::SystemTime, PathBuf)> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path != current && is_installer_asset_path(path))
        .filter_map(|path| {
            let modified = std::fs::metadata(&path).ok()?.modified().ok()?;
            Some((modified, path))
        })
        .collect();
    if installers.is_empty() {
        return;
    }
    installers.sort_by(|left, right| right.0.cmp(&left.0));
    for (_, stale) in installers
        .into_iter()
        .skip(UPDATE_KEEP_INSTALLERS.saturating_sub(1))
    {
        let _ = std::fs::remove_file(completion_marker(&stale));
        let _ = std::fs::remove_file(stale);
    }
}

/// 已经装上的版本不再需要安装包（#3094）：启动时删掉 `updates/` 里版本号不高于当前运行版本的
/// 安装包及其完成标记，比当前新的（后台已下好、还没装）保留。文件名里认不出版本号的不动。
/// 安装器可能还在收尾、文件被占用时删不掉，留到下次启动再删。返回删掉的安装包。
pub fn prune_installed_installers(download_dir: &Path, current_version: &str) -> Vec<PathBuf> {
    let Ok(current) = parse_version_tag(current_version) else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(download_dir) else {
        return Vec::new();
    };
    let mut removed = Vec::new();
    for path in entries.filter_map(Result::ok).map(|entry| entry.path()) {
        if !is_installer_asset_path(&path) {
            continue;
        }
        let Some(mut version) = path
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(installer_file_version)
        else {
            continue;
        };
        let mut current = current.clone();
        let len = version.len().max(current.len());
        version.resize(len, 0);
        current.resize(len, 0);
        if version > current {
            continue;
        }
        if std::fs::remove_file(&path).is_ok() {
            let _ = std::fs::remove_file(completion_marker(&path));
            removed.push(path);
        }
    }
    removed
}

/// 从 `CodexPlusPlus-2.6.7-windows-x64-setup.exe` 这类文件名里取第一个 `数字.数字.数字` 版本号。
fn installer_file_version(name: &str) -> Option<Vec<u64>> {
    let mut parts = name.split(['-', '_', ' ']).peekable();
    while let Some(part) = parts.next() {
        let base = part.trim_start_matches(['v', 'V']);
        let segments: Vec<_> = base.split('.').collect();
        if segments.len() != 3
            || !segments.iter().all(|segment| {
                !segment.is_empty() && segment.bytes().all(|byte| byte.is_ascii_digit())
            })
        {
            continue;
        }
        let version = match parts.peek().filter(|suffix| suffix.starts_with("3n.")) {
            Some(suffix) => format!("{base}-{suffix}"),
            None => base.to_string(),
        };
        return parse_version_tag(&version).ok();
    }
    None
}

fn is_installer_asset_path(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            matches!(
                extension.to_ascii_lowercase().as_str(),
                "exe" | "msi" | "dmg" | "pkg" | "appimage" | "deb" | "rpm"
            )
        })
}

pub fn safe_asset_name(name: &str) -> anyhow::Result<String> {
    if name.trim().is_empty() {
        anyhow::bail!("非法 Release asset 文件名: {name}");
    }
    let path = Path::new(name);
    if path.components().count() != 1 {
        anyhow::bail!("非法 Release asset 文件名: {name}");
    }
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| anyhow::anyhow!("非法 Release asset 文件名: {name}"))?;
    if file_name == "." || file_name == ".." {
        anyhow::bail!("非法 Release asset 文件名: {name}");
    }
    Ok(file_name.to_string())
}

/// 归一化 sha256：去掉可选的 `sha256:` 前缀、去空白、转小写，并要求恰好 64 位 hex。
pub fn normalize_sha256(value: &str) -> Option<String> {
    let trimmed = value.trim();
    let digits = match trimmed.split_once(':') {
        Some((algorithm, rest)) if algorithm.trim().eq_ignore_ascii_case("sha256") => rest.trim(),
        Some(_) => return None,
        None => trimmed,
    };
    let normalized = digits.to_ascii_lowercase();
    if normalized.len() != 64 || !normalized.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    Some(normalized)
}

/// 从 `SHA256SUMS.txt` 文本里取 `file_name` 的 sha256。
///
/// 支持三种写法：BSD 风格 `<hex>  <文件名>`、GNU 风格 `<hex> *<文件名>`，
/// 以及 BSD `sha256` 工具的 `SHA256 (<文件名>) = <hex>`。
pub fn parse_sha256sums(text: &str, file_name: &str) -> Option<String> {
    let target = file_name.trim();
    if target.is_empty() {
        return None;
    }
    let target_base = base_name(target);
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(hash) = parse_bsd_tool_line(line, target, target_base) {
            return Some(hash);
        }
        let Some((hash_part, rest)) = line.split_once(char::is_whitespace) else {
            continue;
        };
        let Some(hash) = normalize_sha256(hash_part) else {
            continue;
        };
        let name = rest.trim_start().trim_start_matches('*').trim();
        if name == target || base_name(name) == target_base {
            return Some(hash);
        }
    }
    None
}

/// BSD `sha256` 工具输出：`SHA256 (<文件名>) = <hex>`。
fn parse_bsd_tool_line(line: &str, target: &str, target_base: &str) -> Option<String> {
    let rest = line
        .strip_prefix("SHA256")
        .or_else(|| line.strip_prefix("sha256"))?
        .trim_start();
    let rest = rest.strip_prefix('(')?;
    let (name, rest) = rest.split_once(')')?;
    let hash = rest.trim_start().strip_prefix('=')?.trim();
    let name = name.trim();
    if name == target || base_name(name) == target_base {
        return normalize_sha256(hash);
    }
    None
}

fn base_name(name: &str) -> &str {
    Path::new(name)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(name)
}

/// 流式计算文件 sha256（小写 hex），分块读取，不把整份安装包载入内存。
pub fn sha256_file(path: &Path) -> anyhow::Result<String> {
    let mut file = std::fs::File::open(path)
        .map_err(|error| anyhow::anyhow!("读取安装包失败 {}：{error}", path.to_string_lossy()))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; SHA256_READ_BUFFER_BYTES];
    loop {
        let read = file.read(&mut buffer).map_err(|error| {
            anyhow::anyhow!("读取安装包失败 {}：{error}", path.to_string_lossy())
        })?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// 比对安装包 sha256；不匹配时报错信息同时给出 expected 与 actual。
pub fn verify_asset_sha256(path: &Path, expected: &str) -> anyhow::Result<()> {
    let expected = normalize_sha256(expected)
        .ok_or_else(|| anyhow::anyhow!("sha256 校验和格式非法：{expected}"))?;
    let actual = sha256_file(path)?;
    if actual != expected {
        anyhow::bail!(
            "sha256 不匹配（expected {expected}，actual {actual}，文件 {}）",
            path.to_string_lossy()
        );
    }
    Ok(())
}

fn platform_asset_rank(name: &str) -> u8 {
    // 0 = exact match (current OS + native arch)
    // 1 = same OS, other arch (acceptable fallback, e.g. x86_64 on arm64 or vice versa)
    // 2 = wrong platform
    if cfg!(target_os = "macos") {
        if !is_macos_installer_asset(name) {
            return 2;
        }
        if is_macos_native_arch_asset(name) {
            return 0;
        }
        return 1;
    }
    if cfg!(windows) {
        return windows_asset_rank(name, std::env::consts::ARCH);
    }
    if cfg!(target_os = "linux") {
        if !is_linux_installer_asset(name) {
            return 2;
        }
        if is_linux_native_arch_asset(name) {
            return 0;
        }
        return 1;
    }
    2
}

fn is_macos_native_arch_asset(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let native_arch_token = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => return true, // unknown arch — accept anything
    };
    // Modern filename shape: `...-macos-x64.dmg` or `...-macos-arm64.dmg`
    if lower.contains(&format!("-{native_arch_token}.")) {
        return true;
    }
    // Old filename shape: `CodexPlusPlus_1.0.9_x64.dmg`
    if lower.contains(&format!("_{native_arch_token}.")) {
        return true;
    }
    // Newer but alternative shape: `..._x64.dmg` (no `macos-` token)
    let other_token = if native_arch_token == "x64" {
        "arm64"
    } else {
        "x64"
    };
    if lower.contains(&format!("_{other_token}.")) || lower.contains(&format!("-{other_token}.")) {
        return false;
    }
    // No arch token at all — assume it matches the current arch.
    true
}

fn is_linux_installer_asset(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("codex")
        && lower.contains("plus")
        && (lower.ends_with(".deb") || lower.ends_with(".appimage") || lower.ends_with(".tar.gz"))
}

fn is_linux_native_arch_asset(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let native_tokens: &[&str] = match std::env::consts::ARCH {
        "x86_64" => &["amd64", "x86_64", "x64"],
        "aarch64" => &["arm64", "aarch64"],
        _ => return true,
    };
    native_tokens.iter().any(|token| lower.contains(token))
}

/// Windows 安装包打分，架构作为参数传入以便测试覆盖 x64 / arm64 两种机器。
/// - x86_64：只要 x64 包或不带架构标记的旧包，arm64 包装不上，直接排除。
/// - aarch64：优先 arm64 包；没有时退回 x64 / 无标记包（Win11 ARM 可模拟运行 x64）。
/// - 其他架构：不认识，都接受，但不优先 arm64。
fn windows_asset_rank(name: &str, arch: &str) -> u8 {
    if !is_windows_installer_asset(name) {
        return 2;
    }
    match (arch, is_windows_arm64_asset(name)) {
        ("x86_64", true) => 2,
        ("aarch64", true) => 0,
        ("aarch64", false) => 1,
        (_, true) => 1,
        (_, false) => 0,
    }
}

fn is_windows_arm64_asset(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("arm64") || lower.contains("aarch64")
}

fn is_windows_installer_asset(name: &str) -> bool {
    is_supported_product_asset(name)
        && (name.ends_with(".msi")
            || name.ends_with("-setup.exe")
            || name.ends_with("_setup.exe")
            || name.ends_with("setup.exe")
            || name.ends_with("installer.exe"))
}

fn is_macos_installer_asset(name: &str) -> bool {
    // Loose shape check; arch preference is handled by platform_asset_rank
    // via is_macos_native_arch_asset.
    is_supported_product_asset(name) && name.ends_with(".dmg")
}

fn is_supported_product_asset(name: &str) -> bool {
    name.contains("codex3n") || (name.contains("codex") && name.contains("plus"))
}

pub fn launch_installer(path: &Path) -> anyhow::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new(path)
            .creation_flags(crate::windows_integration::CREATE_NO_WINDOW)
            .spawn()
            .map(|_| ())
            .map_err(|error| anyhow::anyhow!("启动安装包失败：{error}"))
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|error| anyhow::anyhow!("打开 DMG 失败：{error}"))
    }

    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|error| anyhow::anyhow!("打开安装包失败：{error}"))
    }

    #[cfg(all(not(windows), not(target_os = "macos"), not(target_os = "linux")))]
    {
        let _ = path;
        anyhow::bail!("当前平台不支持启动安装包")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    #[test]
    fn prune_old_installers_keeps_only_recent_installers() {
        let directory = tempfile::tempdir().unwrap();
        let current = directory.path().join("CodexPlusPlus-9.9.9.exe");
        std::fs::write(&current, b"current").unwrap();
        for (index, name) in ["old-1.exe", "old-2.dmg", "old-3.exe", "notes.txt"]
            .iter()
            .enumerate()
        {
            let path = directory.path().join(name);
            std::fs::write(&path, b"x").unwrap();
            let stamp =
                std::time::SystemTime::now() - std::time::Duration::from_secs(100 - index as u64);
            let file = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
            file.set_modified(stamp).unwrap();
        }
        prune_old_installers(directory.path(), &current);
        assert!(current.exists(), "本次下载的安装包必须保留");
        let remaining: Vec<String> = std::fs::read_dir(directory.path())
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .collect();
        // 时间戳：old-3 最新，old-2 次之，old-1 最旧。只保留当前 + 最新的 1 个。
        assert!(
            remaining.iter().any(|name| name == "old-3.exe"),
            "最新的历史安装包应保留：{remaining:?}"
        );
        assert!(
            !remaining
                .iter()
                .any(|name| name == "old-1.exe" || name == "old-2.dmg"),
            "更旧的安装包应被清理：{remaining:?}"
        );
        assert!(
            remaining.iter().any(|name| name == "notes.txt"),
            "非安装包文件不得删除：{remaining:?}"
        );
    }

    #[tokio::test]
    async fn download_stage_progress_reports_bytes_then_writing() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let body = b"fake-installer-payload-for-test".to_vec();
        let body_for_server = body.clone();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0_u8; 2048];
            let _ = stream.read(&mut request);
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body_for_server.len()
            );
            stream.write_all(header.as_bytes()).unwrap();
            let split = body_for_server.len() / 2;
            stream.write_all(&body_for_server[..split]).unwrap();
            stream.flush().unwrap();
            std::thread::sleep(Duration::from_millis(5));
            stream.write_all(&body_for_server[split..]).unwrap();
        });

        let release = Release {
            version: "v9.9.9".to_string(),
            url: String::new(),
            body: String::new(),
            asset_name: Some("CodexPlusPlus-9.9.9-windows-x64-setup.exe".to_string()),
            asset_url: Some(format!("http://{address}/installer.exe")),
            asset_sha256: None,
            sha256sums_url: None,
        };
        let directory = tempfile::tempdir().unwrap();
        let observed = Arc::new(Mutex::new(Vec::<UpdateProgress>::new()));
        let observed_for_callback = observed.clone();
        let (written_path, downloaded, total) =
            download_release_asset_with_progress(&release, directory.path(), &mut |progress| {
                observed_for_callback.lock().unwrap().push(progress)
            })
            .await
            .unwrap();
        server.join().unwrap();

        assert_eq!(downloaded, body.len() as u64);
        assert_eq!(total, Some(body.len() as u64));
        assert_eq!(std::fs::read(&written_path).unwrap(), body);
        let observed = observed.lock().unwrap();
        assert_eq!(
            observed.first().map(|progress| progress.stage),
            Some(UpdateStage::Downloading)
        );
        assert!(
            observed
                .iter()
                .any(|progress| progress.stage == UpdateStage::Downloading
                    && progress.downloaded_bytes > 0)
        );
        assert_eq!(
            observed.last().map(|progress| progress.stage),
            Some(UpdateStage::Writing)
        );
    }

    fn assets_from_names(names: &[&str]) -> Vec<(String, String)> {
        names
            .iter()
            .map(|name| (name.to_string(), format!("https://example.test/{name}")))
            .collect()
    }

    fn select_windows_asset(names: &[&str], arch: &str) -> Option<String> {
        select_update_asset_by(&assets_from_names(names), |name| {
            windows_asset_rank(name, arch)
        })
        .map(|asset| asset.name)
    }

    // latest.json 按文件名字母序列出附件，arm64 排在 x64 前面。
    const WINDOWS_X64_AND_ARM64_ASSETS: &[&str] = &[
        "CodexPlusPlus-3.0.0-macos-arm64.dmg",
        "CodexPlusPlus-3.0.0-windows-arm64-setup.exe",
        "CodexPlusPlus-3.0.0-windows-arm64.zip",
        "CodexPlusPlus-3.0.0-windows-x64-setup.exe",
        "CodexPlusPlus-3.0.0-windows-x64.zip",
    ];

    #[test]
    fn windows_x64_selects_x64_installer_when_arm64_is_listed_first() {
        assert_eq!(
            select_windows_asset(WINDOWS_X64_AND_ARM64_ASSETS, "x86_64").as_deref(),
            Some("CodexPlusPlus-3.0.0-windows-x64-setup.exe")
        );
    }

    #[test]
    fn windows_arm64_selects_arm64_installer_when_both_exist() {
        assert_eq!(
            select_windows_asset(WINDOWS_X64_AND_ARM64_ASSETS, "aarch64").as_deref(),
            Some("CodexPlusPlus-3.0.0-windows-arm64-setup.exe")
        );
        // 顺序反过来也一样，不靠先出现者胜。
        let mut reversed = WINDOWS_X64_AND_ARM64_ASSETS.to_vec();
        reversed.reverse();
        assert_eq!(
            select_windows_asset(&reversed, "aarch64").as_deref(),
            Some("CodexPlusPlus-3.0.0-windows-arm64-setup.exe")
        );
    }

    #[test]
    fn windows_arm64_falls_back_to_x64_installer() {
        let assets = [
            "CodexPlusPlus-2.9.0-macos-arm64.dmg",
            "CodexPlusPlus-2.9.0-windows-x64-setup.exe",
            "CodexPlusPlus-2.9.0-windows-x64.zip",
        ];
        assert_eq!(
            select_windows_asset(&assets, "aarch64").as_deref(),
            Some("CodexPlusPlus-2.9.0-windows-x64-setup.exe")
        );
    }

    #[test]
    fn windows_x64_never_selects_arm64_only_release() {
        let assets = [
            "CodexPlusPlus-3.0.0-windows-arm64-setup.exe",
            "CodexPlusPlus-3.0.0-windows-arm64.zip",
        ];
        assert_eq!(select_windows_asset(&assets, "x86_64"), None);
    }

    #[test]
    fn windows_accepts_installers_without_arch_token_on_both_arches() {
        // 旧版本的安装包名不带架构标记，保持向后兼容。
        let assets = [
            "codex-plus-plus-manager.exe",
            "CodexPlusPlus_1.0.9-setup.exe",
        ];
        for arch in ["x86_64", "aarch64"] {
            assert_eq!(
                select_windows_asset(&assets, arch).as_deref(),
                Some("CodexPlusPlus_1.0.9-setup.exe"),
                "arch {arch}"
            );
        }
    }
}
