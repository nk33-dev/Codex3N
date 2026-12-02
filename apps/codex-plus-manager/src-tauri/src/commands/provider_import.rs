/// 只校验本次新增或编辑的配置文件，不让历史未改动的坏配置阻断其他设置保存。
pub(super) fn validate_changed_provider_files(
    settings: &codex_plus_core::settings::BackendSettings,
    previous: &codex_plus_core::settings::BackendSettings,
) -> Result<(), String> {
    for profile in &settings.relay_profiles {
        let old = previous
            .relay_profiles
            .iter()
            .find(|old| old.id == profile.id);
        if old.is_none_or(|old| old.config_contents != profile.config_contents) {
            profile
                .config_contents
                .parse::<toml_edit::DocumentMut>()
                .map_err(|error| {
                    let line = error.span().map_or(1, |span| {
                        profile.config_contents.as_bytes()
                            [..span.start.min(profile.config_contents.len())]
                            .iter()
                            .filter(|byte| **byte == b'\n')
                            .count()
                            + 1
                    });
                    format!(
                        "供应商 {} 的 config.toml 第 {line} 行格式无效",
                        profile.name
                    )
                })?;
        }
        if old.is_none_or(|old| old.auth_contents != profile.auth_contents)
            && !profile.auth_contents.trim().is_empty()
        {
            let auth: serde_json::Value =
                serde_json::from_str(&profile.auth_contents).map_err(|error| {
                    format!(
                        "供应商 {} 的 auth.json 第 {} 行、第 {} 列格式无效",
                        profile.name,
                        error.line(),
                        error.column()
                    )
                })?;
            if !auth.is_object() {
                return Err(format!(
                    "供应商 {} 的 auth.json 必须是 JSON 对象",
                    profile.name
                ));
            }
            if auth
                .get("OPENAI_API_KEY")
                .is_some_and(|key| !key.is_null() && !key.is_string())
            {
                return Err(format!(
                    "供应商 {} 的 auth.json.OPENAI_API_KEY 必须是字符串或 null",
                    profile.name
                ));
            }
        }
    }
    Ok(())
}
