SHELL := /bin/sh
.PHONY: all check test types typecheck package bench ui gallery lint disk-bench cache-bench
all: src/native-id.ts

bin/probe: native/Cargo.toml native/Cargo.lock native/build.rs $(wildcard native/src/*.rs) scripts/native.sh
	sh scripts/native.sh build

lint:
	sh scripts/native.sh lint

src/native-id.ts: bin/probe
	@printf "export const expected = '%s'\n" "$$(shasum -a 256 $< | cut -d' ' -f1)" > $@

types:
	orca plugin types . --json

typecheck: all
	node_modules/.bin/tsc -p .

test: all
	sh scripts/native.sh test
	orca plugin test . --json

check: test package
	orca plugin inspect dist/project-resources --json
	orca plugin check dist/project-resources --json
	cd dist && shasum -a 256 -c SHA256SUMS
	node scripts/check-archive.mjs
	orca plugin validate . --json
	orca plugin check . --json

package: all
	node scripts/package.mjs
	orca plugin validate dist/project-resources --json

bench: package
	node scripts/bench.mjs

gallery:
	node scripts/gallery.mjs

ui: package
	node scripts/panel-check.mjs

disk-bench: package
	node scripts/disk-bench.mjs

cache-bench: package
	node scripts/cache-bench.mjs
