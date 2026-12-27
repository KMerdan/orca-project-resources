// The libc crate doesn't describe Darwin's socket_fdinfo union. Ask the installed SDK for
// its exact layout instead of shipping private struct definitions or a C library.
use std::{env, fs, path::PathBuf, process::Command};
fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=SDKROOT");
    assert_eq!(
        env::var("HOST"),
        env::var("TARGET"),
        "build natively on the target Mac"
    );
    assert_eq!(env::var("CARGO_CFG_TARGET_OS").unwrap(), "macos");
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
#define CONST(k,x) printf("pub const " #k ": usize = %zu;\n",(size_t)(x))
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
    fs::write(out.join("layout.rs"), constants.stdout).unwrap();
}
