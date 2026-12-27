//! A depth-first APFS walk. A checkpoint yields to the panel, without losing the
//! directory cursors or counting a partially visited root twice.
use crate::darwin;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    ffi::{CStr, OsStr, OsString},
    fs::{self, File},
    io,
    os::unix::{ffi::OsStrExt, fs::MetadataExt},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const MAX_DEPTH: usize = 96;
const BLOCK: usize = 32 * 1024;
const OTHER: usize = 0;
const GIT: usize = 1;
const DEPS: usize = 2;
const BUILD: usize = 3;
const CACHE: usize = 4;
const MODEL: usize = 5;
fn file_category(name: &[u8]) -> usize {
    if name == b".eslintcache" || name.ends_with(b".tsbuildinfo") || name.ends_with(b".pyc") {
        return CACHE;
    }
    let ext = name.rsplit(|&c| c == b'.').next().unwrap_or_default();
    if name.len() > ext.len()
        && matches!(
            ext,
            b"gguf" | b"safetensors" | b"onnx" | b"mlmodel" | b"tflite" | b"ggml"
        )
    {
        return MODEL;
    }
    OTHER
}
fn category(name: &[u8]) -> usize {
    match name {
        b".git" => GIT,
        b"node_modules" | b".venv" | b"venv" | b"Pods" | b".pnpm" | b".yarn" | b".bundle"
        | b"bower_components" | b".tox" | b".nox" | b".dart_tool" => DEPS,
        b".next"
        | b"target"
        | b"dist"
        | b"out"
        | b"coverage"
        | b"CMakeFiles"
        | b"TestResults"
        | b".output-cache"
        | b".gradle-build"
        | b".build"
        | b"build"
        | b"DerivedData"
        | b".nuxt"
        | b".output"
        | b".svelte-kit"
        | b".angular"
        | b".gradle"
        | b".cxx"
        | b".zig-cache"
        | b"zig-out"
        | b"bazel-out"
        | b".terraform"
        | b".serverless"
        | b".vercel"
        | b"cmake-build-debug"
        | b"cmake-build-release"
        | b".docusaurus" => BUILD,
        b".cache"
        | b".turbo"
        | b".pytest_cache"
        | b"__pycache__"
        | b".vite"
        | b".parcel-cache"
        | b".nx"
        | b".rollup.cache"
        | b".swc"
        | b".webpack"
        | b".mypy_cache"
        | b".ruff_cache"
        | b".hypothesis"
        | b".ipynb_checkpoints"
        | b".pytype"
        | b".pytest-cache"
        | b".pyre"
        | b".pnpm-store"
        | b".npm"
        | b".huggingface"
        | b".uv-cache"
        | b".torch"
        | b".cpcache"
        | b".bloop"
        | b".metals"
        | b".sass-cache"
        | b".m2"
        | b".yarn-cache"
        | b".expo"
        | b".parcel"
        | b".nyc_output"
        | b".stylelintcache"
        | b".vitepress-cache"
        | b".angular-cache"
        | b".pylint.d"
        | b".jupyter_cache"
        | b".nltk_data"
        | b".pnpm-cache"
        | b".eslintcache"
        | b".pytest_tmp"
        | b".deno" => CACHE,
        _ => OTHER,
    }
}
// Darwin's variable sized attribute records are packed at 4-byte alignment.
// Decode unaligned values from checked byte slices, never from typed pointers.
fn num<const N: usize>(buf: &[u8], at: usize) -> Option<[u8; N]> {
    buf.get(at..at.checked_add(N)?)?.try_into().ok()
}
fn u32at(b: &[u8], i: usize) -> Option<u32> {
    Some(u32::from_ne_bytes(num(b, i)?))
}
fn u64at(b: &[u8], i: usize) -> Option<u64> {
    Some(u64::from_ne_bytes(num(b, i)?))
}
fn record<'a>(remaining: &mut &'a [u8]) -> Option<&'a [u8]> {
    let n = u32at(remaining, 0)? as usize;
    if n < 64 || !n.is_multiple_of(4) {
        return None;
    }
    let (e, rest) = remaining.split_at_checked(n)?;
    *remaining = rest;
    Some(e)
}
#[derive(Debug)]
enum Data<'a> {
    Directory(&'a CStr, u64),
    File {
        links: u32,
        bytes: u64,
        private: Option<u64>,
    },
    Link,
    Mount,
    Other,
}
fn entry_name(e: &[u8]) -> Option<&CStr> {
    let start = 24usize.checked_add(u32at(e, 24)? as usize)?;
    if start < 64 {
        return None;
    }
    let end = start.checked_add(u32at(e, 28)? as usize)?;
    CStr::from_bytes_with_nul(e.get(start..end)?).ok()
}
fn decode(e: &[u8], dev: u64) -> Option<(Data<'_>, u64)> {
    if u32at(e, 4)? & darwin::COMMON != darwin::COMMON {
        return None;
    }
    if u32at(e, 32)? != dev as u32 {
        return Some((Data::Mount, 0));
    }
    let mt = (u64at(e, 40)? as i64).max(0) as u64;
    let data = match u32at(e, 36)? {
        2 => {
            let name = entry_name(e)?;
            Data::Directory(name, u64at(e, 56)?)
        }
        1 => {
            if u32at(e, 16)? & darwin::FILE_ATTRS != darwin::FILE_ATTRS {
                return None;
            }
            let links = u32at(e, 64)?;
            let bytes = u64at(e, 68)?;
            if links == 0 || bytes > i64::MAX as u64 {
                return None;
            }
            let private = if u32at(e, 20)? & darwin::PRIVATE != 0 {
                let p = u64at(e, 76)?;
                (p <= i64::MAX as u64).then_some(p)
            } else {
                None
            };
            Data::File {
                links,
                bytes,
                private,
            }
        }
        5 => Data::Link,
        _ => Data::Other,
    };
    Some((data, mt))
}

// Files, allocated, private, multi-link allocated, unknown allocated, latest mtime.
type Group = [u64; 6];
type Hotspot = (u64, u64, String);
#[derive(Debug, Default, Serialize)]
pub struct Disk {
    errors: usize,
    symlinks: usize,
    mounts: usize,
    stopped: usize,
    groups: Vec<Group>,
    top: Vec<Hotspot>,
    total: Group,
    visited: usize,
    expected: usize,
    at: u64,
    pending: bool,
}
impl Disk {
    fn add(&mut self, group: usize, links: u32, bytes: u64, private: Option<u64>, mt: u64) {
        for g in [&mut self.groups[group], &mut self.total] {
            g[0] += 1;
            g[1] = g[1].saturating_add(bytes);
            if links > 1 {
                g[3] = g[3].saturating_add(bytes)
            } else if let Some(p) = private {
                g[2] = g[2].saturating_add(p)
            } else {
                g[4] = g[4].saturating_add(bytes)
            }
            g[5] = g[5].max(mt);
        }
    }
    fn consider(&mut self, path: &Path, size: u64, mt: u64) {
        if size == 0 || (self.top.len() == 8 && self.top[7].0 >= size) {
            return;
        }
        self.top
            .push((size, mt, path.to_string_lossy().into_owned()));
        self.top.sort_by_key(|x| std::cmp::Reverse(x.0));
        self.top.truncate(8);
    }
}

#[derive(Deserialize)]
pub struct Plan {
    pub roots: Vec<PathBuf>,
    pub exclude: Vec<PathBuf>,
    /// Optional exact relative paths partition *one* store during the ordinary APFS walk.
    /// These keys are never opened. Only the verified directory descriptors drive IO.
    #[serde(default)]
    pub routes: Option<Vec<(PathBuf, usize)>>,
    /// Scoped cache reads omit the unmatched remainder and other workspaces.
    #[serde(default)]
    pub selected: Option<Vec<usize>>,
}
type Routes = HashMap<PathBuf, HashMap<OsString, usize>>;
fn routing(plan: &Plan) -> io::Result<(Option<Routes>, usize)> {
    let Some(paths) = &plan.routes else {
        return Ok((None, MODEL + 1));
    };
    if plan.roots.len() != 1 || paths.len() > 20000 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut routes = Routes::new();
    let mut n = 1;
    for (path, id) in paths {
        if *id == 0
            || *id > 4096
            || !path
                .components()
                .all(|part| matches!(part, std::path::Component::Normal(_)))
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let Some(name) = path.file_name() else {
            return Err(io::ErrorKind::InvalidInput.into());
        };
        let parent = plan.roots[0].join(path.parent().unwrap_or(Path::new("")));
        if routes
            .entry(parent)
            .or_default()
            .insert(name.into(), *id)
            .is_some()
        {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        n = n.max(id + 1);
    }
    Ok((Some(routes), n))
}
struct Selection {
    groups: Vec<bool>,
    parents: HashSet<PathBuf>,
}
impl Selection {
    fn new(plan: &Plan, n: usize) -> io::Result<Option<Self>> {
        let Some(ids) = &plan.selected else {
            return Ok(None);
        };
        let Some(paths) = &plan.routes else {
            return Err(io::ErrorKind::InvalidInput.into());
        };
        let mut groups = vec![false; n];
        for &id in ids {
            if id == 0 || id >= n {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            groups[id] = true;
        }
        let mut parents = HashSet::new();
        // These validated route prefixes are filters only. A traversed name must
        // still come from the parent descriptor, with its inode and device checked.
        for (path, id) in paths {
            if groups[*id] {
                for prefix in path.ancestors().skip(1) {
                    if prefix.as_os_str().is_empty() || !parents.insert(plan.roots[0].join(prefix))
                    {
                        break;
                    }
                }
            }
        }
        Ok(Some(Self { groups, parents }))
    }
}
type Progress<'a> = dyn FnMut(&Disk) -> io::Result<()> + 'a;
struct Walk<'a> {
    stats: Disk,
    routes: Option<&'a Routes>,
    selection: Option<Selection>,
    dev: u64,
    excluded: HashSet<u64>,
    last: Instant,
    progress: &'a mut Progress<'a>,
}
impl Walk<'_> {
    fn checkpoint(&mut self) -> io::Result<()> {
        self.stats.at = crate::timestamp();
        (self.progress)(&self.stats)?;
        self.last = Instant::now();
        Ok(())
    }
    fn visit(
        &mut self,
        dir: &File,
        path: &mut PathBuf,
        group: usize,
        buffers: &mut [Vec<u8>],
    ) -> io::Result<u64> {
        let Some((buf, rest)) = buffers.split_first_mut() else {
            self.stats.errors += 1;
            return Ok(0);
        };
        let targets = self.routes.and_then(|t| t.get(path));
        let target = |name: &CStr| {
            targets
                .and_then(|map| map.get(OsStr::from_bytes(name.to_bytes())))
                .copied()
                .unwrap_or(group)
        };
        buf.resize(BLOCK, 0);
        let mut latest = 0;
        loop {
            if self.last.elapsed() >= Duration::from_millis(900) {
                self.checkpoint()?
            }
            let count = match darwin::batch(dir, buf) {
                Ok(0) => break,
                Err(_) => {
                    self.stats.errors += 1;
                    break;
                }
                Ok(n) => n,
            };
            let mut remaining = buf.as_slice();
            for _ in 0..count {
                let Some(e) = record(&mut remaining) else {
                    self.stats.errors += 1;
                    break;
                };
                let Some((data, mut mt)) = decode(e, self.dev) else {
                    self.stats.errors += 1;
                    continue;
                };
                match data {
                    Data::Mount => {
                        self.stats.mounts += 1;
                        continue;
                    }
                    Data::Link => {
                        self.stats.symlinks += 1;
                        continue;
                    }
                    Data::Directory(name, ino) => {
                        if self.excluded.contains(&ino) {
                            continue;
                        }
                        let next = if self.routes.is_some() {
                            target(name)
                        } else if group == OTHER {
                            category(name.to_bytes())
                        } else {
                            group
                        };
                        path.push(OsStr::from_bytes(name.to_bytes()));
                        if self
                            .selection
                            .as_ref()
                            .is_some_and(|s| !s.groups[next] && !s.parents.contains(path))
                        {
                            path.pop();
                            continue;
                        }
                        let Ok(child) = darwin::open_child(dir, name, self.dev, ino) else {
                            path.pop();
                            self.stats.errors += 1;
                            continue;
                        };
                        let before = self.stats.groups[next][2];
                        mt = mt.max(self.visit(&child, path, next, rest)?);
                        if self.routes.is_none() && group == OTHER && next >= DEPS {
                            self.stats
                                .consider(path, self.stats.groups[next][2] - before, mt)
                        }
                        path.pop();
                    }
                    Data::File {
                        links,
                        bytes,
                        private,
                    } => {
                        let bucket = if targets.is_some() {
                            let Some(name) = entry_name(e) else {
                                self.stats.errors += 1;
                                continue;
                            };
                            target(name)
                        } else if self.routes.is_none() && group == OTHER {
                            entry_name(e).map_or(OTHER, |n| file_category(n.to_bytes()))
                        } else {
                            group
                        };
                        if self.selection.as_ref().is_none_or(|s| s.groups[bucket]) {
                            self.stats.add(bucket, links, bytes, private, mt)
                        }
                    }
                    Data::Other => (),
                }
                latest = latest.max(mt);
            }
        }
        Ok(latest)
    }
    fn prepare(&mut self, root: &Path, exclude: &[PathBuf]) -> io::Result<File> {
        let dir = darwin::open_root(root)?;
        self.dev = dir.metadata()?.dev();
        self.excluded.clear();
        for path in exclude {
            if root == path || !path.starts_with(root) {
                continue;
            }
            let st = fs::symlink_metadata(path)?;
            if !st.is_dir() {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            if st.dev() == self.dev {
                self.excluded.insert(st.ino());
            }
        }
        Ok(dir)
    }
}
pub fn scan(plan: Plan, progress: &mut Progress<'_>) -> io::Result<Disk> {
    if plan.roots.is_empty()
        || plan.roots.len() > 2048
        || plan.exclude.len() > 2048
        || plan.roots.iter().collect::<HashSet<_>>().len() != plan.roots.len()
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    darwin::low_priority();
    let (routes, n) = routing(&plan)?;
    let mut walk = Walk {
        routes: routes.as_ref(),
        selection: Selection::new(&plan, n)?,
        stats: Disk {
            groups: vec![[0; 6]; n],
            expected: plan.roots.len(),
            pending: true,
            ..Default::default()
        },
        dev: 0,
        excluded: HashSet::new(),
        last: Instant::now(),
        progress,
    };
    let mut buffers = vec![Vec::new(); MAX_DEPTH];
    for (i, mut path) in plan.roots.into_iter().enumerate() {
        match walk.prepare(&path, &plan.exclude) {
            Ok(root) => {
                walk.visit(&root, &mut path, OTHER, &mut buffers)?;
                walk.stats.visited += 1;
            }
            Err(e) if walk.stats.expected == 1 => return Err(e),
            Err(_) => walk.stats.errors += 1,
        }
        if i + 1 < walk.stats.expected {
            walk.checkpoint()?
        }
    }
    walk.stats.at = crate::timestamp();
    walk.stats.pending = false;
    Ok(walk.stats)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_short_misaligned_and_truncated_records() {
        for length in [0, 12, 63, 65, 200, u32::MAX] {
            let mut b = [0u8; 84];
            b[..4].copy_from_slice(&u32::to_ne_bytes(length));
            assert!(record(&mut &b[..]).is_none());
        }
        let mut b = [0u8; 84];
        b[4..8].copy_from_slice(&darwin::COMMON.to_ne_bytes());
        b[36..40].copy_from_slice(&2u32.to_ne_bytes());
        b[24..28].copy_from_slice(&u32::MAX.to_ne_bytes());
        assert!(decode(&b, 0).is_none());
        b[36..40].copy_from_slice(&1u32.to_ne_bytes());
        b[16..20].copy_from_slice(&darwin::FILE_ATTRS.to_ne_bytes());
        for i in 0..68 {
            assert!(decode(&b[..i], 0).is_none())
        }
    }
    #[test]
    fn cache_lookup_cannot_redirect_a_walk() {
        let mut plan = Plan {
            roots: vec!["/a".into()],
            exclude: vec![],
            routes: Some(vec![]),
            selected: None,
        };
        for path in ["/a/b", "../x", "foo/../x", ""] {
            plan.routes = Some(vec![(path.into(), 1)]);
            assert!(routing(&plan).is_err())
        }
        plan.routes = Some(vec![("lib/x".into(), 1), ("lib/x".into(), 2)]);
        assert!(routing(&plan).is_err());
        assert_eq!(category(b".ruff_cache"), CACHE);
        assert_eq!(file_category(b"model.gguf"), MODEL);
        assert_eq!(file_category(b".eslintcache"), CACHE);
        assert_eq!(file_category(b"file.gguf.json"), OTHER);
    }
    #[test]
    fn focused_cache_walk_keeps_only_needed_ancestors() {
        let mut plan = Plan {
            roots: vec!["/store".into()],
            exclude: vec![],
            routes: Some(vec![("cache/a/b/one".into(), 1), ("cache/c/two".into(), 2)]),
            selected: Some(vec![1]),
        };
        let (_, n) = routing(&plan).unwrap();
        let scope = Selection::new(&plan, n).unwrap().unwrap();
        assert_eq!(scope.groups, [false, true, false]);
        assert_eq!(
            scope.parents,
            HashSet::from([
                "/store/cache".into(),
                "/store/cache/a".into(),
                "/store/cache/a/b".into()
            ])
        );
        for id in [0, n] {
            plan.selected = Some(vec![id]);
            assert!(Selection::new(&plan, n).is_err());
        }
    }
    #[test]
    fn conservative_accounting() {
        let mut d = Disk {
            groups: vec![[0; 6]; 5],
            ..Disk::default()
        };
        d.add(DEPS, 2, 16, Some(16), 1);
        d.add(CACHE, 1, 64, None, 2);
        d.add(BUILD, 1, 128, Some(8), 3);
        assert_eq!(d.total, [3, 208, 8, 16, 64, 3]);
        assert_eq!(d.groups[DEPS][2], 0);
    }
}
