#![deny(unsafe_code)]
mod catalog;
#[allow(unsafe_code)]
mod darwin;
mod disk;
mod metrics;

use serde::Serialize;
use std::{
    io::{self, BufRead, Read, Write},
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};
fn timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn emit(value: &impl Serialize) -> io::Result<()> {
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, value)?;
    out.write_all(b"\n")?;
    out.flush()
}
fn input<T: serde::de::DeserializeOwned>() -> io::Result<T> {
    if !darwin::request_ready() {
        return Err(io::ErrorKind::TimedOut.into());
    }
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take(4 << 20)
        .read_until(b'\n', &mut bytes)?;
    if bytes.last() != Some(&b'\n') {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(serde_json::from_slice(&bytes)?)
}
fn run() -> io::Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("catalog") => emit(&catalog::discover(input()?)?),
        Some("live") => {
            let mut sampler = metrics::Sampler::new(input()?);
            loop {
                emit(&sampler.sample()?)?;
                if !darwin::advance() {
                    break;
                }
            }
            Ok(())
        }
        Some("sample" | "serve") if args.len() >= 2 => {
            let mut sampler = metrics::standalone(&args[1], &args[2..]);
            if args[0] == "sample" {
                return emit(&sampler.sample()?);
            }
            while darwin::advance() {
                emit(&sampler.sample()?)?
            }
            Ok(())
        }
        Some("ports") if args.len() <= 257 && args.len() % 2 == 1 => {
            let mut items = Vec::new();
            let mut partial = 0;
            for pair in args[1..].as_chunks::<2>().0 {
                let (Ok(pid), Ok(start)) = (pair[0].parse(), pair[1].parse()) else {
                    return Err(io::ErrorKind::InvalidInput.into());
                };
                partial += darwin::listeners(pid, start, &mut items);
            }
            emit(&serde_json::json!({"items":items,"partial":partial}))
        }
        Some("disk") if args.len() >= 2 => {
            let plan = disk::Plan {
                roots: vec![PathBuf::from(&args[1])],
                exclude: args[2..].iter().map(PathBuf::from).collect(),
                routes: None,
                selected: None,
            };
            emit(&disk::scan(plan, &mut |_| Ok(()))?)
        }
        Some("scan") => {
            let disk = disk::scan(input()?, &mut |progress| {
                emit(progress)?;
                if darwin::advance() {
                    Ok(())
                } else {
                    Err(io::ErrorKind::Interrupted.into())
                }
            })?;
            emit(&disk)
        }
        _ => Err(io::ErrorKind::InvalidInput.into()),
    }
}
fn main() {
    if let Err(e) = run() {
        if matches!(
            e.kind(),
            io::ErrorKind::BrokenPipe | io::ErrorKind::Interrupted
        ) {
            return;
        }
        eprintln!("project-resources: {}", e.kind());
        std::process::exit(1)
    }
}
