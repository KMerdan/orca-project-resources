// Orca loads this file directly from Git. The release record is pinned by
// the plugin commit. A developer build has an ignored probe and checksum.
// The local package replaces this module with a literal digest and no release.
import { existsSync, readFileSync } from 'node:fs'

const checksum = new URL('../bin/probe.sha256', import.meta.url)
export const bundled = existsSync(checksum) ? readFileSync(checksum,'utf8').trim() : undefined
export const release:unknown = bundled === undefined
  ? JSON.parse(readFileSync(new URL('../native/collector.json',import.meta.url),'utf8')) : null
