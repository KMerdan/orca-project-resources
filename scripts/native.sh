#!/bin/sh
# No persistent target directory by default. An explicit CARGO_TARGET_DIR enables reuse.
set -eu
cd "$(dirname "$0")/.."
export MACOSX_DEPLOYMENT_TARGET=13.0
if [ -z "${CARGO_TARGET_DIR:-}" ]; then
  scratch=$(mktemp -d "${TMPDIR:-/tmp}/project-resources-build.XXXXXX")
  export CARGO_TARGET_DIR="$scratch/target"
  cleanup_build() {
    cargo clean --quiet --manifest-path native/Cargo.toml --target-dir "$scratch/target"
    rmdir "$scratch"
  }
  trap cleanup_build EXIT
fi
case "$1" in
  build)
    shift
    output="$CARGO_TARGET_DIR"
    if [ "$#" -gt 0 ]; then
      target="$1"
      case "$target" in
        aarch64-apple-darwin|x86_64-apple-darwin) ;;
        *) exit 2 ;;
      esac
      output="$output/$target"
      set -- --target "$target"
    fi
    cargo build --locked --release --manifest-path native/Cargo.toml "$@"
    mkdir -p bin
    /usr/bin/install -m 755 "$output/release/probe" bin/probe
    /usr/bin/codesign --force --sign - --timestamp=none bin/probe
    ;;
  test)
    cargo test --locked --release --manifest-path native/Cargo.toml
    ;;
  lint)
    cargo fmt --manifest-path native/Cargo.toml --check
    cargo clippy --locked --release --manifest-path native/Cargo.toml --all-targets -- -D warnings
    ;;
  *) exit 2 ;;
esac
