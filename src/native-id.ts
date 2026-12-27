// Orca loads this file directly from Git. The release record is pinned by
// the plugin commit. A developer build has an ignored probe and checksum.
// The local package replaces this module with a literal digest and no release.
import { existsSync, readFileSync } from 'node:fs'

const checksum = new URL('../bin/probe.sha256', import.meta.url)
export const bundled = existsSync(checksum) ? readFileSync(checksum,'utf8').trim() : undefined
function pinnedRelease():unknown {
  if (bundled!==undefined) return null
  const index=JSON.parse(readFileSync(new URL('../native/collector.json',import.meta.url),'utf8'))
  const manifest=JSON.parse(readFileSync(new URL('../orca-plugin.json',import.meta.url),'utf8'))
  // A mismatched record must fail validation before the first request.
  return index===null || index.version===manifest.version ? index : {}
}
export const release = pinnedRelease()
