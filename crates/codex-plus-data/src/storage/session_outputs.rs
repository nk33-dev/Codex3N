use crate::backup::{BackupFileSource, check_managed_backup_path};
use anyhow::{Context, Result, ensure};
use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

fn date_part(value: &str, len: usize, min: u32, max: u32) -> bool {
    value.len() == len
        && value.bytes().all(|c| c.is_ascii_digit())
        && value.parse::<u32>().is_ok_and(|n| (min..=max).contains(&n))
}

/// 只认 Codex 用会话 UUID 分配的生成目录，不按文件名、正文引用或项目路径猜归属。
pub(super) fn owned_root(home: &Path, id: &str, path: &Path) -> Option<PathBuf> {
    if !home.is_absolute() || uuid::Uuid::parse_str(id).ok()?.to_string() != id {
        return None;
    }
    let parts = path
        .strip_prefix(home)
        .ok()?
        .components()
        .map(|part| match part {
            Component::Normal(name) => name.to_str().filter(|name| {
                !cfg!(windows) || (!name.contains(':') && !name.ends_with([' ', '.']))
            }),
            _ => None,
        })
        .collect::<Option<Vec<_>>>()?;
    match parts.as_slice() {
        ["generated_images", owner, _, ..] if *owner == id => {
            Some(home.join("generated_images").join(id))
        }
        ["visualizations", year, month, day, owner, _, ..]
            if *owner == id
                && date_part(year, 4, 1, 9999)
                && date_part(month, 2, 1, 12)
                && date_part(day, 2, 1, 31) =>
        {
            Some(
                home.join("visualizations")
                    .join(year)
                    .join(month)
                    .join(day)
                    .join(id),
            )
        }
        _ => None,
    }
}

pub(super) fn sources(home: &Path, id: &str) -> Result<(Vec<BackupFileSource>, Vec<PathBuf>)> {
    if !home.is_absolute() || !uuid::Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id) {
        return Ok((Vec::new(), Vec::new()));
    }
    let mut roots = vec![home.join("generated_images").join(id)];
    let visualizations = home.join("visualizations");
    // 会话跨日运行时可能有多份生成物。只遍历年/月/日三级，直接查同 ID 目录。
    for year in dated_children(home, &visualizations, 4, 1, 9999)? {
        for month in dated_children(home, &year, 2, 1, 12)? {
            for day in dated_children(home, &month, 2, 1, 31)? {
                roots.push(day.join(id));
            }
        }
    }
    let mut files = Vec::new();
    let mut dirs = Vec::new();
    for root in roots {
        check_managed_backup_path(home, &root)?;
        let mut pending = vec![root];
        while let Some(dir) = pending.pop() {
            let Some(entries) = read_dir_if_present(&dir)? else {
                continue;
            };
            dirs.push(dir);
            for entry in entries {
                let entry = entry?;
                let path = entry.path();
                ensure!(
                    owned_root(home, id, &path).is_some(),
                    "生成文件路径无效：{}",
                    path.display()
                );
                check_managed_backup_path(home, &path)?;
                let kind = entry.file_type()?;
                if kind.is_dir() {
                    pending.push(path);
                } else if kind.is_file() {
                    files.push(BackupFileSource {
                        original_path: path.to_str().context("生成文件路径不是 UTF-8")?.to_owned(),
                        path,
                    });
                } else {
                    anyhow::bail!("生成目录包含不支持的文件类型：{}", path.display());
                }
            }
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok((files, dirs))
}

fn dated_children(
    home: &Path,
    parent: &Path,
    len: usize,
    min: u32,
    max: u32,
) -> Result<Vec<PathBuf>> {
    check_managed_backup_path(home, parent)?;
    let Some(entries) = read_dir_if_present(parent)? else {
        return Ok(Vec::new());
    };
    let mut children = Vec::new();
    for entry in entries {
        let entry = entry?;
        if entry.file_type()?.is_dir()
            && entry
                .file_name()
                .to_str()
                .is_some_and(|name| date_part(name, len, min, max))
        {
            children.push(entry.path());
        }
    }
    Ok(children)
}

fn read_dir_if_present(path: &Path) -> Result<Option<fs::ReadDir>> {
    match fs::read_dir(path) {
        Ok(entries) => Ok(Some(entries)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error).with_context(|| format!("无法读取生成目录 {}", path.display())),
    }
}

/// 只从已备份的文件向上移除空目录。运行中新增的文件不在备份里，绝不递归删除。
pub(super) fn prune_empty(home: &Path, mut dirs: Vec<PathBuf>) -> Vec<String> {
    dirs.sort_unstable_by_key(|p| std::cmp::Reverse(p.components().count()));
    let mut errors = Vec::new();
    for dir in dirs {
        let removed =
            check_managed_backup_path(home, &dir).and_then(|_| match fs::remove_dir(&dir) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
                Err(e) => Err(e.into()),
            });
        if let Err(error) = removed {
            errors.push(format!("生成目录未清空 {}：{error}", dir.display()));
        }
    }
    errors
}
