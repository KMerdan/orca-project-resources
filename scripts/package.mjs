// Release from a fixed allow-list. Never include local audit data, test fixtures or dev dependencies.
import { stripTypeScriptTypes } from 'node:module'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, renameSync, rmSync, readFileSync, mkdirSync, writeFileSync, copyFileSync, chmodSync, lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { strict as assert } from 'node:assert'
const manifest = JSON.parse(readFileSync('orca-plugin.json'))
const name = manifest.id
const directory = join('dist',name)
const archive = name + '-' + manifest.version + '-darwin-' + process.arch + '.tar.gz'
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const skill='skills/project-resources'
const client=skill+'/scripts/project-resources'
const executable=path=>path==='bin/probe'||path===client||path==='bin/project-resources'
const folders=['images','src','bin','third_party','skills',skill,skill+'/scripts',skill+'/agents']
const allow = [
  skill+'/SKILL.md',skill+'/agents/openai.yaml',client,'bin/project-resources',
  'orca-plugin.json','images/icon.png','bin/probe',
  'LICENSE','NOTICE','third_party/Worktree-Load.LICENSE','third_party/Rust.LICENSES',
  ...['protocol.ts','main.ts','agent.ts','background.ts','inventory.ts','current.ts','pnpm.ts','cache.ts','evidence.ts','catalog.ts','docker.ts','disk.ts','metrics.ts','native-id.ts','collector.ts','panel.css','panel.html','panel.ts','language.ts','visuals.ts','draw.ts','processes.ts',
    'probe.ts','scope.ts','transport.ts','worker.ts','worktree-load.ts'].map(f => 'src/'+f.replace(/\.ts$/,'.mjs'))
]
const digest = sha('bin/probe')
assert.equal(readFileSync('bin/probe.sha256','utf8').trim(),digest,'hash mismatch')
execFileSync('/usr/bin/codesign',['--verify','--strict','bin/probe'])
for (const sub of ['dist',directory,...folders.map(f => join(directory,f))]) {
  try { mkdirSync(sub) } catch (e) { if (e.code !== 'EEXIST') throw e }
  assert(lstatSync(sub).isDirectory(),sub)
}
for (const path of readdirSync(directory,{recursive:true})) {
  const st = lstatSync(join(directory,path))
  if (path === '.orca' || path.startsWith('.orca/')) continue
  if (st.isDirectory() && folders.includes(path)) continue
  assert(allow.includes(path) && st.isFile() && st.nlink === 1,'unexpected file in package: '+path)
}
for (const path of allow) {
  const source = path==='bin/project-resources'?client:path.replace(/\.mjs$/,'.ts')
  assert(lstatSync(source).isFile(),source)
  const target = join(directory,path)
  if (path === 'src/native-id.mjs') {
    writeFileSync(target,`export const bundled = '${digest}'\nexport const release = null\n`)
  } else if (path.endsWith('.mjs')) {
    const js = stripTypeScriptTypes(readFileSync(source,'utf8'),{mode:'transform'})
    writeFileSync(target,js.replace(/(from ['"]\.\/[\w-]+)\.ts(['"])/g,'$1.mjs$2'))
  } else if (path === 'orca-plugin.json') {
    // Git hosts the listing gallery. The local installation only needs the icon.
    const {cover, screenshots, ...runtime} = manifest
    assert.equal(runtime.icon,'images/icon.png')
    runtime.main=runtime.main.replace(/\.ts$/,'.mjs')
    writeFileSync(target,JSON.stringify(runtime,null,2)+'\n')
  } else if (path === 'src/panel.html') {
    writeFileSync(target,readFileSync(source,'utf8').replace('panel.ts','panel.mjs'))
  } else if (path === 'bin/probe') {
    // A running worker can still map the previous executable. Publish a new
    // inode only after validation instead of rewriting signed pages in place.
    const stage=mkdtempSync(join('dist','.probe-'))
    try {
      const ready=join(stage,'probe')
      copyFileSync(source,ready)
      chmodSync(ready,0o755)
      assert.equal(sha(ready),sha(source))
      execFileSync('/usr/bin/codesign',['--verify','--strict',ready])
      renameSync(ready,target)
    } finally { rmSync(stage,{recursive:true,force:true}) }
  } else {
    copyFileSync(source,target)
    assert.equal(sha(target),sha(source))
  }
  chmodSync(target,executable(path) ? 0o755 : 0o644)

}
execFileSync('/usr/bin/tar',['-czf',archive,...allow.map(f => join(name,f))],{
  cwd:'dist',env:{COPYFILE_DISABLE:'1',PATH:'/usr/bin:/bin'}
})
const names = [archive,...allow.map(f => join(name,f))]
writeFileSync('dist/SHA256SUMS',names.map(f => sha(join('dist',f))+'  '+f+'\n').join(''))
console.log(archive,lstatSync('dist/'+archive).size+' bytes',allow.length+' runtime files')
