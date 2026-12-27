//! Bounded project discovery. Only reciprocal gitdir/commondir registrations can
//! claim a second checkout. No git processes, repository hooks or recursive searches.
use crate::darwin;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, OpenOptions},
    io::{self, Read},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
pub struct Options {
    home: PathBuf,
    host: Vec<PathBuf>,
    bindings: Vec<(PathBuf, PathBuf)>,
}
#[derive(Serialize)]
struct Scope {
    path: PathBuf,
    owner: PathBuf,
    kind: &'static str,
    orca: bool,
}
#[derive(Serialize)]
pub struct Catalog {
    entries: Vec<Scope>,
    warnings: Warnings,
}
type Warnings = BTreeSet<String>;

fn dirs(base: &Path, limit: usize, warnings: &mut Warnings) -> Vec<PathBuf> {
    let mut result = vec![];
    let Ok(entries) = fs::read_dir(base) else {
        warnings.insert("Some directories could not be indexed".into());
        return result;
    };
    for (i, item) in entries.enumerate() {
        if i >= limit {
            warnings.insert("Directory limit reached. Index incomplete.".into());
            break;
        }
        let Ok(entry) = item else {
            warnings.insert("Some directories could not be indexed".into());
            continue;
        };
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            if entry.path().to_str().is_none() {
                warnings.insert("Could not decode some directory names".into());
                continue;
            }
            result.push(entry.path());
        }
    }
    result.sort_unstable();
    result
}

fn path_line(file: &Path) -> Option<String> {
    let src = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK)
        .open(file)
        .ok()?;
    let st = src.metadata().ok()?;
    if !st.is_file() || st.len() > 4096 {
        return None;
    }
    let mut value = String::new();
    src.take(4097).read_to_string(&mut value).ok()?;
    if value.len() > 4096 {
        return None;
    }
    let line = value
        .strip_suffix("\r\n")
        .or_else(|| value.strip_suffix('\n'))
        .unwrap_or(&value);
    if line.is_empty() || line.contains(['\r', '\n', '\0']) {
        return None;
    }
    Some(line.to_owned())
}

fn checked(path: &Path, home: &Path) -> Option<PathBuf> {
    darwin::open_root(path).ok()?;
    let path = fs::canonicalize(path).ok()?;
    // Never treat a home directory, its ancestors or the root of a mounted volume as a project.
    if home.starts_with(&path) || path.to_str().is_none() || volume_root(&path) {
        return None;
    }
    Some(path)
}
fn volume_root(path: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let Some(parent) = path.parent() else {
        return true;
    };
    match (path.metadata(), parent.metadata()) {
        (Ok(a), Ok(b)) => a.dev() != b.dev(),
        _ => true,
    }
}
fn registration(common: &Path, admin: &Path, home: &Path) -> Option<PathBuf> {
    let marker = admin.join(path_line(&admin.join("gitdir"))?);
    if marker.file_name()? != ".git" {
        return None;
    }
    let path = checked(marker.parent()?, home)?;
    if common.starts_with(&path) {
        return None;
    }
    let link = path_line(&path.join(".git"))?;
    let back = path.join(link.strip_prefix("gitdir: ")?);
    let common_dir = admin.join(path_line(&admin.join("commondir"))?);
    if fs::canonicalize(back).ok()? != admin || fs::canonicalize(common_dir).ok()? != common {
        return None;
    }
    Some(path)
}
fn insert(
    entries: &mut BTreeMap<PathBuf, Scope>,
    path: PathBuf,
    owner: PathBuf,
    kind: &'static str,
    host: &BTreeSet<PathBuf>,
    warnings: &mut Warnings,
) {
    if entries.len() >= 2048 && !entries.contains_key(&path) {
        warnings.insert("Worktree limit reached".into());
        return;
    }
    let orca = host.contains(&path);
    entries.insert(
        path.clone(),
        Scope {
            path,
            owner,
            kind,
            orca,
        },
    );
}

pub fn discover(input: Options) -> io::Result<Catalog> {
    let home = fs::canonicalize(&input.home).unwrap_or(input.home);
    let mut warnings = Warnings::new();
    // Only Orca can introduce a project. External paths can only belong to an existing project.
    let mut host = BTreeSet::new();
    for path in input.host {
        if let Some(root) = checked(&path, &home) {
            if host.len() >= 2048 {
                warnings.insert("Orca project limit reached".into());
                break;
            }
            host.insert(root);
        } else {
            warnings.insert("Some Orca paths are missing, too broad or inaccessible".into());
        }
    }
    let mut entries = BTreeMap::new();
    let mut mains = Vec::new();
    for root in host.iter().cloned() {
        let kind = if root
            .join(".git")
            .symlink_metadata()
            .is_ok_and(|s| s.is_dir())
        {
            mains.push(root.clone());
            "git"
        } else {
            "folder"
        };
        insert(&mut entries, root.clone(), root, kind, &host, &mut warnings)
    }
    for root in mains {
        let common = root.join(".git");
        let registrations = common.join("worktrees");
        if darwin::open_root(&registrations).is_err() {
            continue;
        }
        for admin in dirs(&registrations, 256, &mut warnings) {
            if let Some(path) = registration(&common, &admin, &home) {
                insert(
                    &mut entries,
                    path,
                    root.clone(),
                    "worktree",
                    &host,
                    &mut warnings,
                );
            } else {
                warnings.insert("Some Git registrations are stale or unverified".into());
            }
        }
    }
    let aliases: BTreeSet<_> = input
        .bindings
        .iter()
        .filter_map(|(p, _)| fs::canonicalize(p).ok())
        .collect();
    for (path, target) in input.bindings.into_iter().take(64) {
        let owner = fs::canonicalize(target)
            .ok()
            .and_then(|p| entries.get(&p))
            .map(|s| s.owner.clone());
        if let (Some(path), Some(owner)) = (checked(&path, &home), owner)
            && !entries.contains_key(&path)
            && !entries
                .keys()
                .any(|root| root != &path && root.starts_with(&path))
            && !aliases.contains(&owner)
        {
            insert(&mut entries, path, owner, "binding", &host, &mut warnings)
        } else {
            warnings.insert("Some extra paths are missing, conflicting or unassigned".into());
        }
    }
    Ok(Catalog {
        entries: entries.into_values().collect(),
        warnings,
    })
}
