// The libc crate doesn't describe Darwin's socket_fdinfo union. Ask the installed SDK for
// its exact layout instead of shipping private struct definitions or a C library.
use std::{env, fs, path::PathBuf, process::Command};
fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=SDKROOT");
    assert_eq!(env::var("CARGO_CFG_TARGET_OS").unwrap(), "macos");
    let target_cpu = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        _ => panic!("unsupported macOS architecture"),
    };
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let source = out.join("layout.c");
    let tool = out.join("layout");
    fs::write(
        &source,
        r#"
#include <stddef.h>
#include <stdio.h>
#include <libproc.h>
#include <sys/vnode.h>
#ifdef CHECK_LAYOUT
#define CONST(k,x) _Static_assert((size_t)(x) == EXPECT_##k, #k " differs on target")
#else
#define CONST(k,x) printf(#k " %zu\n",(size_t)(x))
#endif
#define FIELD(k,f) CONST(k,offsetof(struct socket_fdinfo,psi.f))
int main(void) {
    CONST(SOCKET_SIZE, sizeof(struct socket_fdinfo));
    CONST(SOCKET_INFO, PROC_PIDFDSOCKETINFO);
    CONST(TCP, SOCKINFO_TCP);
    CONST(LISTEN, TSI_S_LISTEN);
    CONST(UID_ONLY, PROC_UID_ONLY);
    FIELD(KIND,soi_kind);
    FIELD(STATE,soi_proto.pri_tcp.tcpsi_state);
    FIELD(PORT,soi_proto.pri_tcp.tcpsi_ini.insi_lport);
    _Static_assert(VDIR==2 && VREG==1 && VLNK==5,"unexpected vnode layout");
    return 0;
}
"#,
    )
    .unwrap();
    assert!(
        Command::new("/usr/bin/clang")
            .arg(&source)
            .arg("-o")
            .arg(&tool)
            .status()
            .unwrap()
            .success()
    );
    let constants = Command::new(tool).output().unwrap();
    assert!(constants.status.success());
    // The tool runs on the build host. Compile the same expressions as static
    // assertions for the target CPU before using any value in the Rust binary.
    let mut check = Command::new("/usr/bin/clang");
    check.args(["-arch", target_cpu, "-fsyntax-only", "-DCHECK_LAYOUT"]);
    let mut rust = String::new();
    for line in String::from_utf8(constants.stdout).unwrap().lines() {
        let (name, value) = line.split_once(' ').unwrap();
        let value: usize = value.parse().unwrap();
        check.arg(format!("-DEXPECT_{name}={value}"));
        rust.push_str(&format!("pub const {name}: usize = {value};\n"));
    }
    assert!(check.arg(&source).status().unwrap().success());
    fs::write(out.join("layout.rs"), rust).unwrap();
}
