//! The only unsafe code in the collector. All pointers passed to Darwin point at live,
//! sized buffers for the duration of the call. The kernel never owns these allocations.
use std::{
    ffi::{CStr, CString},
    fs::{File, OpenOptions},
    io,
    mem::{size_of, size_of_val, zeroed},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
    path::Path,
    ptr,
};

mod sdk {
    include!(concat!(env!("OUT_DIR"), "/layout.rs"));
}

pub fn request_ready() -> bool {
    let mut input = libc::pollfd {
        fd: 0,
        events: libc::POLLIN,
        revents: 0,
    };
    // SAFETY: exactly one valid pollfd.
    unsafe { libc::poll(&mut input, 1, 4500) == 1 && input.revents & libc::POLLIN != 0 }
}

pub fn low_priority() {
    // SAFETY: applies only to the current, separate disk helper.
    unsafe {
        libc::setpriority(libc::PRIO_PROCESS, 0, 15);
    }
}

pub fn open_root(path: &Path) -> io::Result<File> {
    if !path.is_absolute() || path.parent().is_none() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW_ANY)
        .open(path)
}
pub fn open_child(parent: &File, name: &CStr, dev: u64, ino: u64) -> io::Result<File> {
    let bytes = name.to_bytes();
    if bytes.is_empty() || bytes == b"." || bytes == b".." || bytes.contains(&b'/') {
        return Err(io::ErrorKind::InvalidData.into());
    }
    // SAFETY: single NUL-terminated component, parent FD remains open.
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: freshly opened descriptor, transferred exactly once.
    let file = unsafe { File::from_raw_fd(fd) };
    let st = file.metadata()?;
    if st.dev() != dev || st.ino() != ino {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(file)
}
pub const COMMON: u32 = libc::ATTR_CMN_NAME
    | libc::ATTR_CMN_DEVID
    | libc::ATTR_CMN_OBJTYPE
    | libc::ATTR_CMN_MODTIME
    | libc::ATTR_CMN_FILEID;
pub const FILE_ATTRS: u32 = libc::ATTR_FILE_ALLOCSIZE | libc::ATTR_FILE_LINKCOUNT;
pub const PRIVATE: u32 = libc::ATTR_CMNEXT_PRIVATESIZE;
pub fn batch(dir: &File, buf: &mut [u8]) -> io::Result<usize> {
    let mut attr = libc::attrlist {
        bitmapcount: libc::ATTR_BIT_MAP_COUNT,
        reserved: 0,
        commonattr: libc::ATTR_CMN_RETURNED_ATTRS | COMMON,
        volattr: 0,
        dirattr: 0,
        fileattr: FILE_ATTRS,
        forkattr: PRIVATE,
    };
    loop {
        // SAFETY: private attrlist and mutable output slice; no borrowed kernel data escapes.
        let n = unsafe {
            libc::getattrlistbulk(
                dir.as_raw_fd(),
                ptr::from_mut(&mut attr).cast(),
                buf.as_mut_ptr().cast(),
                buf.len(),
                (libc::FSOPT_PACK_INVAL_ATTRS | libc::FSOPT_ATTR_CMN_EXTENDED) as u64,
            )
        };
        if n >= 0 {
            return Ok(n as usize);
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

// Mach CPU counters use absolute ticks. Bind the two stable SDK calls directly.
#[repr(C)]
struct Timebase {
    numer: u32,
    denom: u32,
}
unsafe extern "C" {
    fn mach_timebase_info(info: *mut Timebase) -> i32;
    fn mach_absolute_time() -> u64;
}
pub fn advance() -> bool {
    let mut byte = 0u8;
    // SAFETY: exactly one byte, no read-ahead into a buffered stdin handle.
    request_ready()
        && unsafe { libc::read(0, ptr::from_mut(&mut byte).cast(), 1) == 1 && byte == b's' }
}
pub struct System {
    pub ticks: u64,
    pub ns: f64,
    pub pressure: u32,
    pub swap: i64,
    pub free: i64,
}
pub fn system(volume: &Path) -> io::Result<System> {
    let path = CString::new(volume.as_os_str().as_encoded_bytes())?;
    // SAFETY: Mach, swap and statfs records are plain C data. Each call receives
    // the exact buffer type and capacity, and no record is read after a failed call.
    unsafe {
        let mut tb: Timebase = zeroed();
        if mach_timebase_info(&mut tb) != 0 || tb.denom == 0 {
            return Err(io::ErrorKind::Unsupported.into());
        }
        let mut sw: libc::xsw_usage = zeroed();
        let mut p = 0u32;
        let mut fs: libc::statfs = zeroed();
        let mut len = size_of_val(&sw);
        let swap = if libc::sysctlbyname(
            c"vm.swapusage".as_ptr(),
            ptr::from_mut(&mut sw).cast(),
            &mut len,
            ptr::null_mut(),
            0,
        ) == 0
        {
            sw.xsu_used as i64
        } else {
            -1
        };
        len = size_of_val(&p);
        if libc::sysctlbyname(
            c"kern.memorystatus_vm_pressure_level".as_ptr(),
            ptr::from_mut(&mut p).cast(),
            &mut len,
            ptr::null_mut(),
            0,
        ) != 0
        {
            p = 0
        }
        let free = if libc::statfs(path.as_ptr(), &mut fs) == 0 {
            fs.f_bavail.saturating_mul(fs.f_bsize as u64) as i64
        } else {
            -1
        };
        Ok(System {
            ticks: mach_absolute_time(),
            ns: tb.numer as f64 / tb.denom as f64,
            pressure: p,
            swap,
            free,
        })
    }
}

pub fn pids() -> io::Result<(Vec<i32>, bool)> {
    // SAFETY: query the byte count before passing a bounded pid_t array.
    unsafe {
        let uid = libc::getuid();
        let hint = libc::proc_listpids(sdk::UID_ONLY as u32, uid, ptr::null_mut(), 0);
        if !(1..=1048576).contains(&hint) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut pids = vec![0i32; (hint as usize / size_of::<i32>()) + 256];
        let bytes = size_of_val(pids.as_slice()) as i32;
        let n = libc::proc_listpids(sdk::UID_ONLY as u32, uid, pids.as_mut_ptr().cast(), bytes);
        if n <= 0 || n > bytes {
            return Err(io::ErrorKind::InvalidData.into());
        }
        pids.truncate(n as usize / size_of::<i32>());
        Ok((pids, n == bytes))
    }
}
pub fn process(pid: i32) -> Option<(libc::proc_bsdinfo, libc::rusage_info_v2)> {
    if pid <= 1 {
        return None;
    }
    // SAFETY: Darwin writes the specified BSD info and rusage v2 structures inline.
    unsafe {
        let mut b: libc::proc_bsdinfo = zeroed();
        let mut u: libc::rusage_info_v2 = zeroed();
        let len = size_of_val(&b) as i32;
        if libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            ptr::from_mut(&mut b).cast(),
            len,
        ) != len
            || b.pbi_uid != libc::getuid()
            || b.pbi_pid != pid as u32
            || libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V2, ptr::from_mut(&mut u).cast()) != 0
        {
            return None;
        }
        Some((b, u))
    }
}
pub fn session_id(pid: i32) -> Option<i32> {
    // SAFETY: getsid takes a scalar PID. Only queried for an already
    // attributed current-user process whose parent was not sampled.
    let sid = unsafe { libc::getsid(pid) };
    (sid > 1).then_some(sid)
}

pub fn cwd(pid: i32) -> Option<libc::vnode_info_path> {
    // SAFETY: fixed-size output matching PROC_PIDVNODEPATHINFO.
    unsafe {
        let mut v: libc::proc_vnodepathinfo = zeroed();
        let len = size_of_val(&v) as i32;
        if libc::proc_pidinfo(
            pid,
            libc::PROC_PIDVNODEPATHINFO,
            0,
            ptr::from_mut(&mut v).cast(),
            len,
        ) != len
        {
            return None;
        }
        Some(v.pvi_cdir)
    }
}
pub fn text(raw: &[libc::c_char]) -> &[u8] {
    // SAFETY: c_char is one byte. The returned slice is bounded by, and borrows, the input.
    let bytes = unsafe { std::slice::from_raw_parts(raw.as_ptr().cast::<u8>(), raw.len()) };
    &bytes[..bytes.iter().position(|b| *b == 0).unwrap_or(bytes.len())]
}

pub fn listeners(pid: i32, start: u64, out: &mut Vec<(i32, u16)>) -> usize {
    if process(pid).is_none_or(|(_, u)| u.ri_proc_start_abstime != start) {
        return 1;
    }
    let mut fds = vec![
        libc::proc_fdinfo {
            proc_fd: 0,
            proc_fdtype: 0
        };
        4096
    ];
    let bytes = size_of_val(fds.as_slice()) as i32;
    // SAFETY: the output is an array of proc_fdinfo records; the kernel returns a byte count.
    let n = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDLISTFDS,
            0,
            fds.as_mut_ptr().cast(),
            bytes,
        )
    };
    if n <= 0 || n > bytes {
        return 1;
    }
    let mut partial = usize::from(n == bytes);
    let mut sockets = Vec::new();
    for ent in fds.iter().take(n as usize / size_of::<libc::proc_fdinfo>()) {
        if ent.proc_fdtype != libc::PROX_FDTYPE_SOCKET as u32 {
            continue;
        }
        let mut info = [0u8; sdk::SOCKET_SIZE];
        // SAFETY: size, selector and field offsets come from the local SDK at build time.
        let result = unsafe {
            libc::proc_pidfdinfo(
                pid,
                ent.proc_fd,
                sdk::SOCKET_INFO as i32,
                info.as_mut_ptr().cast(),
                info.len() as i32,
            )
        };
        if result != info.len() as i32 {
            partial += 1;
            continue;
        }
        let read = |offset: usize| {
            u32::from_ne_bytes(info[offset..offset + 4].try_into().unwrap()) as usize
        };
        if read(sdk::KIND) == sdk::TCP && read(sdk::STATE) == sdk::LISTEN {
            sockets.push((pid, u16::from_be(read(sdk::PORT) as u16)));
        }
    }
    if process(pid).is_none_or(|(_, u)| u.ri_proc_start_abstime != start) {
        return partial + 1;
    }
    out.extend(sockets);
    partial
}
