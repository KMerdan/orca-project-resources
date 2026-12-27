// Run only on the two raw executables produced by the same CI run.
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [directory,source]=process.argv.slice(2)
assert(directory && /^[a-f0-9]{40}$/.test(source),'Missing output directory or commit')
const version=JSON.parse(readFileSync('orca-plugin.json')).version
assert.match(version,/^\d+\.\d+\.\d+$/)
const cpus={'darwin-arm64':0x0100000c,'darwin-x64':0x01000007}
const targets={}
const sums=[]
assert.deepEqual(readdirSync(directory).sort(),Object.keys(cpus).map(key=>'project-resources-probe-'+key))
for (const [key,cpu] of Object.entries(cpus)) {
  const name='project-resources-probe-'+key
  const path=join(directory,name)
  const file=lstatSync(path)
  assert(file.isFile() && file.size>=32 && file.size<=1024*1024,name)
  const data=readFileSync(path)
  assert.equal(data.readUInt32LE(0),0xfeedfacf,'Expected a 64-bit Mach-O')
  assert.equal(data.readUInt32LE(4),cpu,'Wrong CPU for '+name)
  assert.equal(data.readUInt32LE(12),2,'Expected an executable')
  const sha256=createHash('sha256').update(data).digest('hex')
  targets[key]={size:data.length,sha256}
  sums.push(sha256+'  '+name)
}
writeFileSync(join(directory,'collector.json'),JSON.stringify({version,source,targets},null,2)+'\n')
writeFileSync(join(directory,'SHA256SUMS'),sums.join('\n')+'\n')
console.log({version,source,targets})
