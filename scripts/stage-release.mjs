// Stage only the byte sequences approved by the tagged plugin. The pin names
// the source commit that produced the pair, which predates the pin itself.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

const [tag,artifacts,output]=process.argv.slice(2)
const json=path=>JSON.parse(readFileSync(path,'utf8'))
const {version}=json('orca-plugin.json')
const pin=json('native/collector.json')
assert.match(version,/^\d+\.\d+\.\d+$/)
assert.equal(tag,'v'+version,'The tag must match the plugin version')
assert.equal(json('package.json').version,version,'Wrong package version')
assert.equal(pin.version,version,'Wrong collector version')
assert.match(pin.source,/^[0-9a-f]{40}$/)
execFileSync('git',['merge-base','--is-ancestor',pin.source,'HEAD'])
execFileSync('git',['diff','--exit-code',pin.source,'HEAD','--',
  'native',':!native/collector.json','scripts/native.sh','Makefile'],{stdio:'inherit'})

mkdirSync(output)
for(const platform of ['darwin-arm64','darwin-x64']) {
  const file='project-resources-probe-'+platform
  copyFileSync(join(artifacts,file),join(output,file))
}
execFileSync(process.execPath,['scripts/collector-index.mjs',output,pin.source],{stdio:'inherit'})
assert.deepEqual(json(join(output,'collector.json')),pin,'Rebuilt collectors differ from the plugin pins')
for(const file of ['LICENSE','NOTICE','third_party/Worktree-Load.LICENSE','third_party/Rust.LICENSES']) {
  copyFileSync(file,join(output,basename(file)))
}
