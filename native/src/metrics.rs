//! Current-user counters and project ownership. No argv or environment inspection.
//! Ownership order adapted from Worktree Load (third_party/Worktree-Load.LICENSE).
use crate::darwin::{self, System};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    io,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
pub struct Config {
    pub volume: PathBuf,
    // Accepted spelling, canonical display root, owning project.
    pub paths: Vec<(String, String, String)>,
}
struct Index {
    names: HashMap<String, usize>,
    roots: Vec<(String, String)>,
}
impl Index {
    fn new(paths: Vec<(String, String, String)>) -> Self {
        let mut names = HashMap::new();
        let mut roots = Vec::new();
        for (path, root, id) in paths {
            let idx = *names.entry(root.clone()).or_insert_with(|| {
                roots.push((root, id));
                roots.len() - 1
            });
            names.insert(path, idx);
        }
        Self { names, roots }
    }
    fn lookup(&self, path: &str) -> Option<usize> {
        let mut p = path;
        while !p.is_empty() && p != "/" {
            if let Some(&idx) = self.names.get(p) {
                return Some(idx);
            }
            p = p.rsplit_once('/')?.0;
        }
        None
    }
}

#[derive(Clone, Copy, Default)]
struct Counters {
    start: u64,
    cpu: u64,
    bytes: u64,
    read: u64,
    write: u64,
}
#[derive(Clone, Copy, PartialEq, Debug)]
enum Place {
    Unknown,
    Outside,
    Direct(usize),
    Inherited(usize),
}
impl Place {
    fn root(self) -> Option<usize> {
        match self {
            Self::Direct(i) | Self::Inherited(i) => Some(i),
            _ => None,
        }
    }
}
struct Record {
    pid: i32,
    ppid: i32,
    name: [i8; 32],
    usage: Counters,
    place: Place,
}
impl Record {
    fn name(&self) -> &[u8] {
        darwin::text(&self.name)
    }
}
fn read(pid: i32, index: &Index, no_cwd: &mut usize) -> Option<Record> {
    let (b, u) = darwin::process(pid)?;
    let v = darwin::cwd(pid);
    let cwd = v
        .as_ref()
        .map(|info| darwin::text(info.vip_path.as_flattened()))
        .unwrap_or_default();
    let place = match cwd {
        b"" => {
            *no_cwd += 1;
            Place::Unknown
        }
        b"/" => Place::Unknown,
        _ => std::str::from_utf8(cwd)
            .ok()
            .and_then(|s| index.lookup(s))
            .map_or(Place::Outside, Place::Direct),
    };
    let mut name = b.pbi_name;
    if name[0] == 0 {
        name[..b.pbi_comm.len()].copy_from_slice(&b.pbi_comm)
    }
    Some(Record {
        pid,
        ppid: b.pbi_ppid as i32,
        name,
        place,
        usage: Counters {
            start: u.ri_proc_start_abstime,
            cpu: u.ri_user_time.saturating_add(u.ri_system_time),
            bytes: u.ri_phys_footprint,
            read: u.ri_diskio_bytesread,
            write: u.ri_diskio_byteswritten,
        },
    })
}
fn shared(name: &[u8]) -> bool {
    [
        b"Orca".as_slice(),
        b"OrbStack",
        b"Docker",
        b"tmux",
        b"watchman",
        b"launchd",
    ]
    .iter()
    .any(|prefix| {
        name.get(..prefix.len())
            .is_some_and(|s| s.eq_ignore_ascii_case(prefix))
    })
}
fn attribute(rows: &mut [Record], i: usize, depth: usize) -> Place {
    if rows[i].place != Place::Unknown {
        return rows[i].place;
    }
    let pid = rows[i].ppid;
    rows[i].place = Place::Outside; // Cycle guard before following the parent.
    if depth < 48
        && pid > 1
        && !shared(rows[i].name())
        && let Ok(parent) = rows.binary_search_by_key(&pid, |r| r.pid)
        && rows[parent].usage.start <= rows[i].usage.start
        && let Some(root) = attribute(rows, parent, depth + 1).root()
    {
        rows[i].place = Place::Inherited(root)
    }
    rows[i].place
}

#[derive(Default, Serialize)]
pub struct Load {
    memory: u64,
    cpu: Option<f64>,
    read: Option<f64>,
    write: Option<f64>,
    count: usize,
    inherited: usize,
    warming: usize,
}
#[derive(Serialize)]
struct Task {
    pid: i32,
    ppid: i32,
    #[serde(rename = "parentStart", skip_serializing_if = "Option::is_none")]
    parent_start: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sid: Option<i32>,
    start: String,
    name: String,
    root: String,
    inherited: bool,
    memory: u64,
    cpu: Option<f64>,
    read: Option<f64>,
    write: Option<f64>,
}
impl Load {
    fn add(&mut self, t: &Task) {
        self.memory = self.memory.saturating_add(t.memory);
        self.count += 1;
        self.inherited += usize::from(t.inherited);
        if let (Some(cpu), Some(read), Some(write)) = (t.cpu, t.read, t.write) {
            *self.cpu.get_or_insert(0.) += cpu;
            *self.read.get_or_insert(0.) += read;
            *self.write.get_or_insert(0.) += write;
        } else {
            self.warming += 1
        }
    }
}
#[derive(Default, Serialize)]
struct Group {
    load: Load,
    tasks: Vec<Task>,
}
#[derive(Default, Serialize)]
struct Ignored {
    count: usize,
    memory: u64,
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    free: i64,
    swap: i64,
    pressure: u32,
    no_cwd: usize,
    skipped: usize,
    truncated: bool,
    ignored: Ignored,
    all: Load,
    groups: BTreeMap<String, Group>,
}
struct Baseline {
    place: Place,
    ppid: i32,
    usage: Counters,
}
pub struct Sampler {
    volume: PathBuf,
    index: Index,
    last: HashMap<i32, Baseline>,
    ticks: u64,
}
impl Sampler {
    pub fn new(config: Config) -> Self {
        Self {
            volume: config.volume,
            index: Index::new(config.paths),
            last: HashMap::new(),
            ticks: 0,
        }
    }
    pub fn sample(&mut self) -> io::Result<Frame> {
        let system = darwin::system(&self.volume)?;
        if self.index.roots.is_empty() {
            return Ok(Frame {
                free: system.free,
                swap: system.swap,
                pressure: system.pressure,
                ..Frame::default()
            });
        }
        let (pids, truncated) = darwin::pids()?;
        let mut frame = Frame {
            truncated,
            ..Frame::default()
        };
        let mut rows = Vec::with_capacity(pids.len());
        let this = std::process::id() as i32;
        for pid in pids {
            if pid <= 1 || pid == this {
                continue;
            }
            if let Some(row) = read(pid, &self.index, &mut frame.no_cwd) {
                rows.push(row)
            } else {
                frame.skipped += 1
            }
        }
        self.aggregate(system, &mut rows, &mut frame);
        Ok(frame)
    }
    fn aggregate(&mut self, system: System, rows: &mut [Record], out: &mut Frame) {
        out.free = system.free;
        out.swap = system.swap;
        out.pressure = system.pressure;
        let ticks = system.ticks.saturating_sub(self.ticks) as f64;
        let seconds = ticks * system.ns / 1e9;
        let mut next = HashMap::with_capacity(self.last.len());
        rows.sort_unstable_by_key(|r| r.pid);
        for i in 0..rows.len() {
            let place = attribute(rows, i, 0);
            let r = &rows[i];
            let u = r.usage;
            let Some(idx) = place.root() else {
                out.ignored.count += 1;
                out.ignored.memory = out.ignored.memory.saturating_add(u.bytes);
                continue;
            };
            let (root, id) = &self.index.roots[idx];
            let parent = rows
                .binary_search_by_key(&r.ppid, |p| p.pid)
                .ok()
                .map(|j| &rows[j]);
            let mut task = Task {
                pid: r.pid,
                ppid: r.ppid,
                // Login may own the PTY under another uid. Query the
                // matched child's session id without inspecting that parent.
                parent_start: parent
                    .filter(|parent| parent.usage.start <= u.start && !shared(parent.name()))
                    .map(|parent| parent.usage.start.to_string()),
                sid: if r.ppid > 1 && parent.is_none() {
                    darwin::session_id(r.pid)
                } else {
                    None
                },
                start: u.start.to_string(),
                name: String::from_utf8_lossy(r.name()).into_owned(),
                root: root.clone(),
                inherited: matches!(place, Place::Inherited(_)),
                memory: u.bytes,
                cpu: None,
                read: None,
                write: None,
            };
            if (0.15..=30.).contains(&seconds)
                && let Some(old) = self.last.get(&r.pid)
                && old.place == place
                && old.usage.start == u.start
                && (!task.inherited || old.ppid == r.ppid)
                && u.cpu >= old.usage.cpu
                && u.read >= old.usage.read
                && u.write >= old.usage.write
            {
                task.cpu = Some(100. * (u.cpu - old.usage.cpu) as f64 / ticks);
                task.read = Some((u.read - old.usage.read) as f64 / seconds);
                task.write = Some((u.write - old.usage.write) as f64 / seconds);
            }
            next.insert(
                r.pid,
                Baseline {
                    place,
                    ppid: r.ppid,
                    usage: u,
                },
            );
            let group = out.groups.entry(id.clone()).or_default();
            group.load.add(&task);
            out.all.add(&task);
            group.tasks.push(task);
        }
        for g in out.groups.values_mut() {
            g.tasks
                .sort_unstable_by_key(|t| (std::cmp::Reverse(t.memory), t.pid));
            g.tasks.truncate(128);
        }
        self.ticks = system.ticks;
        self.last = next;
    }
}
pub fn standalone(volume: &str, paths: &[String]) -> Sampler {
    let dirs = if paths.is_empty() {
        vec![volume.to_string()]
    } else {
        paths.to_vec()
    };
    Sampler::new(Config {
        volume: Path::new(volume).into(),
        paths: dirs
            .into_iter()
            .map(|s| (s.clone(), s.clone(), s))
            .collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn row(pid: i32, ppid: i32, place: Place, start: u64, cpu: u64) -> Record {
        Record {
            pid,
            ppid,
            place,
            name: [0; 32],
            usage: Counters {
                start,
                cpu,
                bytes: 500,
                read: 2 * cpu,
                write: 3 * cpu,
            },
        }
    }
    fn system(ticks: u64) -> System {
        System {
            ticks,
            ns: 1e6,
            free: 0,
            swap: 0,
            pressure: 0,
        }
    }
    #[test]
    fn owners_and_deltas() {
        use Place::*;
        let mut s = standalone("/", &["/p".into(), "/p/b".into()]);
        assert_eq!(s.index.lookup("/p/b/test"), Some(1));
        assert_eq!(s.index.lookup("/p2"), None);
        let mut first = Frame::default();
        s.aggregate(
            system(0),
            &mut [
                row(2, 1, Direct(0), 10, 100),
                row(3, 2, Unknown, 10, 100),
                row(4, 2, Direct(1), 1, 100),
            ],
            &mut first,
        );
        assert_eq!(first.all.cpu, None);
        let mut next = Frame::default();
        s.aggregate(
            system(1000),
            &mut [
                row(2, 1, Direct(0), 10, 600),
                row(3, 2, Unknown, 10, 200),
                row(4, 2, Direct(1), 10, 100),
                row(5, 2, Outside, 10, 100),
                row(6, 7, Unknown, 10, 100),
                row(7, 6, Unknown, 10, 100),
                row(8, 2, Unknown, 1, 100),
            ],
            &mut next,
        );
        assert_eq!(next.groups["/p"].load.cpu, Some(60.));
        assert_eq!(next.groups["/p/b"].load.cpu, None);
        assert_eq!((next.all.read, next.all.write), (Some(1200.), Some(1800.)));
        assert_eq!(
            (next.all.memory, next.all.inherited, next.ignored.count),
            (1500, 1, 4)
        );
        let mut switched = Frame::default();
        s.aggregate(
            system(2000),
            &mut [row(2, 1, Direct(1), 10, 900), row(3, 2, Unknown, 10, 500)],
            &mut switched,
        );
        assert_eq!(switched.all.warming, 2);
        let mut wake = Frame::default();
        s.aggregate(
            system(33000),
            &mut [row(2, 1, Direct(1), 10, 1100)],
            &mut wake,
        );
        assert_eq!(wake.all.cpu, None);
    }
}
