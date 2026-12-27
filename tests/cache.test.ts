import { assert, test } from 'orca/testing'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { cacheFrames, type CacheSnapshot } from '../src/cache.ts'
import { discover, type Catalog } from '../src/catalog.ts'
import { modelKey, readLinks } from '../src/scope.ts'
import { connect } from '../src/transport.ts'
import type { Disk } from '../src/disk.ts'

const host=(...paths:string[])=>paths.map(path=>({kind:'folder' as const,hostId:'local',path}))
async function sample(home:string,catalog:Catalog,root?:string,modelBindings='') {
  let out:CacheSnapshot|undefined
  for await(const event of cacheFrames(catalog,new AbortController().signal,home,root?{root,modelBindings}:undefined)) {
    if (event.result) out=event.result
    else assert(event.message.length)
  }
  assert(out)
  assert.equal(out.files,out.items.reduce((n,i)=>n+i.files,0))
  assert.equal(out.allocated,out.items.reduce((n,i)=>n+i.allocated,0))
  assert.equal(out.exclusive,out.items.reduce((n,i)=>n+i.exclusive,0))
  return out
}
async function file(path:string,data='payload') {
  await mkdir(dirname(path),{recursive:true})
  await writeFile(path,data)
}
async function fixture(run:(home:string,a:string,b:string,c:Catalog)=>Promise<void>) {
  const home=await mkdtemp(join(await realpath(tmpdir()),'orca-cache-test-'))
  try {
    const a=join(home,'one'), b=join(home,'two')
    await mkdir(a);await mkdir(b)
    await run(home,a,b,await discover(host(a,b)))
  } finally { await rm(home,{recursive:true,force:true}) }
}

test('one APFS walk partitions shared integrity, versioned packages, ignored ranges and unrelated files',()=>
  fixture(async(home,a,b,c)=>{
    const integrity='sha512-'+Buffer.alloc(64,7).toString('base64')
    for (const root of [a,b]) await file(join(root,'package-lock.json'),
      JSON.stringify({packages:{'node_modules/fast':{version:'1.2.3',integrity}}}))
    await file(join(home,'.npm/_cacache/content-v2/sha512/07/07/','07'.repeat(62)))
    await file(join(home,'.npm/_cacache/other'))
    await file(join(home,'.bun/install/cache/fast@1.2.3@@@1/package.json'))
    await file(join(home,'.bun/install/cache/fast@1.2.4@@@1/package.json'))
    await file(join(a,'native/Cargo.lock'),'[[package]]\nname = "demo"\nversion = "0.5.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n')
    await file(join(home,'.cargo/registry/cache/index.crates.io-abc/demo-0.5.0.crate'))
    await file(join(home,'.cargo/registry/src/index.crates.io-abc/demo-0.5.0/lib.rs'))
    await file(join(home,'.cargo/registry/src/index.crates.io-abc/demo-0.5.1/lib.rs'))
    await file(join(b,'uv.lock'),'[[package]]\nname = "Some-pkg"\nversion = "1.2.3"\n')
    await file(join(home,'.cache/uv/archive-v0/xyz/some_pkg-1.2.3.dist-info/METADATA'))
    await file(join(home,'.cache/uv/archive-v0/xyz/some_pkg/a.py'))
    await file(join(home,'.cache/uv/archive-v0/y/some_pkg-1.2.4.dist-info/METADATA'))
    await file(join(a,'requirements.txt'),'Some-pkg>=1.2.0\n')
    await file(join(home,'Library/Caches/pip/wheels/ab/cd/some_pkg-1.2.3-py3-none-any.whl'))
    await file(join(b,'go.mod'),'require github.com/Foo/demo v1.2.0\n')
    await file(join(home,'go/pkg/mod/github.com/!foo/demo@v1.2.0/go.mod'))
    await file(join(home,'go/pkg/mod/cache/download/github.com/!foo/demo/@v/v1.2.0.zip'))
    const d=await sample(home,c)
    assert.equal(d.files,13)
    assert.deepEqual(d.warnings,[])
    for (const store of ['npm','Bun','Cargo registry','uv','pip','Go modules']) {
      const hit=d.items.find(i=>i.store===store && i.owners.length)!
      assert.deepEqual(hit.owners,store==='Cargo registry'?[a]:['uv','pip','Go modules'].includes(store)?[b]:[a,b])
      assert.equal(hit.files,['uv','Cargo registry','Go modules'].includes(store)?2:1)
    }
    assert.equal(d.items.filter(i=>!i.owners.length).length,4)
    for (const owner of [a,b]) {
      const focused=await sample(home,c,owner)
      assert.deepEqual(focused.items,d.items.filter(i=>i.owners.includes(owner)))
    }
  }))

test('Hugging Face identifiers and Ollama manifest references count a common layer once, including manual model links',()=>
  fixture(async(home,a,b,c)=>{
    await file(join(a,'src/infer.py'),'x = AutoModel.from_pretrained("team/model-a")\nmodel = "light:7b"\n')
    await file(join(b,'config.json'),'{"model":"vision:4b","secret":"never-forward"}')
    await file(join(b,'.env'),'MODEL="team/other"')
    await file(join(b,'secret.json'),'{"model":"team/other"}')
    await file(join(home,'.cache/huggingface/hub/models--team--model-a/blobs/one'))
    await file(join(home,'.cache/huggingface/hub/models--team--other/blobs/two'))
    const ollama=join(home,'.ollama/models')
    const sha=(s:string)=>'sha256:'+s.repeat(64)
    for (const [name,tag,hash] of [['light','7b','b'],['vision','4b','c']]) {
      await file(join(ollama,'manifests/example.org/library',name,tag),
        JSON.stringify({config:{digest:sha(hash)},layers:[{digest:sha('a')},{digest:'../../outside'}]}))
    }
    for(const hash of ['a','b','c']) await file(join(ollama,'blobs',sha(hash).replace(':','-')))
    const d=await sample(home,c)
    assert.equal(d.files,7)
    assert.equal(d.items.length,5)
    assert.deepEqual(d.items.find(i=>i.label==='team/model-a')!.owners,[a])
    assert.deepEqual(d.items.find(i=>i.label==='team/other')!.owners,[])
    const shared=d.items.find(i=>i.units)!
    assert.deepEqual(shared.owners,[a,b])
    assert.equal(shared.files,1)
    assert.equal(shared.units?.length,2)
    assert(!JSON.stringify(d).includes('never-forward'))
    const lone=d.items.find(i=>i.label==='light:7b')!
    const mapped=await sample(home,c,b,JSON.stringify({[modelKey(lone)]:[b,home]}))
    assert.deepEqual(mapped.items.find(i=>i.label==='light:7b')!.owners,[a,b])
    assert.deepEqual(mapped.items.find(i=>i.units)!.manual,[b])
    assert.deepEqual(lone.owners,[a])
    assert.throws(()=>readLinks('{"__proto__":[]}',true))
  }))

test('Xcode paths match nested projects, unknown files stay unowned, no symlink or registered root double count',()=>
  fixture(async(home,a,b)=>{
    const nested=join(a,'child'), registered=join(home,'.cache/uv/archive-v0/sub')
    await file(join(nested,'foo'))
    await file(join(registered,'file'))
    await file(join(home,'.cache/uv/unmatched'))
    await file(join(home,'Library/Developer/Xcode/DerivedData/App-id/info.plist'),
      '<key>WorkspacePath</key><string>'+nested+'/App.xcodeproj</string>')
    await file(join(home,'Library/Caches/ms-playwright/chromium-123/chrome'))
    await file(join(b,'package.json'),'{}')
    await file(join(b,'node_modules/playwright-core/browsers.json'),'{"browsers":[{"name":"chromium","revision":"123"}]}')
    await symlink(a,join(home,'.cache/torch'))
    await symlink(b,join(home,'.cache/uv/linked'))
    await mkdir(join(home,'.cache/whisper'))
    await file(join(home,'.cache/whisper/other.pt'))
    const d=await sample(home,await discover(host(a,b,nested,registered,join(home,'.cache/whisper'))))
    assert.equal(d.files,3)
    assert.deepEqual(d.items.find(i=>i.store==='Xcode DerivedData')!.owners,[nested])
    assert.deepEqual(d.items.find(i=>i.store==='Playwright')!.owners,[b])
    assert.deepEqual(d.items.find(i=>i.store==='uv')!.owners,[])
    const empty=await sample(home,await discover([]))
    assert.equal(empty.stores,0)
    const stop=new AbortController()
    const stream=cacheFrames(await discover(host(a)),stop.signal,home)
    await stream.next()
    stop.abort()
    await assert.rejects(stream.next())
  }))

test('pnpm store indexes are read only, file digests require matching lock integrity and a known record format',()=>
  fixture(async(home,a,b,c)=>{
    const root=join(home,'Library/pnpm/store')
    const digest=(value:number)=>'sha512-'+Buffer.alloc(64,value).toString('base64')
    for(const dir of [a,b]) await file(join(dir,'pnpm-lock.yaml'),'packages:\n  demo@1.0.0:\n    resolution: {integrity: '+digest(7)+'}\n')
    await file(join(root,'v10/index/07','07'.repeat(31)+'-demo@1.0.0.json'),
      JSON.stringify({files:{hello:{integrity:digest(9),mode:493,size:8}}}))
    await file(join(root,'v10/files/09','09'.repeat(63)+'-exec'))
    for (const hex of ['02','03','04']) await file(join(root,'v11/files',hex,hex.repeat(63)))
    const db=join(root,'v11/index.db')
    const schema='d4724294a6646967657374a46d6f6465a473697a65a9636865636b65644174'
    const record=(hash:string)=>'d980'+Buffer.from(hash.repeat(63)+hash,'utf8').toString('hex')+'cd01a408'
    execFileSync('/usr/bin/sqlite3',['-batch','-init','/dev/null',db],
      {input:"create table package_index (key text primary key,data blob not null) without rowid;"+
        "insert into package_index values ('"+digest(7)+"\tdemo@1',x'"+schema+record('02')+"'),"+
        "('"+digest(7)+"\tunexpected@1',x'"+record('03')+"'),"+
        "('"+digest(8)+"\tunknown@1',x'"+schema+record('04')+"');"})
    const before=await readFile(db)
    const d=await sample(home,c)
    assert.deepEqual(d.warnings,[])
    const hit=d.items.find(i=>i.owners.length)!
    assert.equal(hit.files,2)
    assert.deepEqual(hit.owners,[a,b])
    assert.equal(d.files,6)
    assert.deepEqual((await sample(home,c,a)).items,[hit])
    assert.deepEqual(await readFile(db),before)
  }))

test('focused reads skip unrelated stores, yet include manual-only models and shared references',()=>
  fixture(async(home,a,b,c)=>{
    await file(join(b,'src/models.py'),'model = "org/vision"\n')
    await file(join(home,'.cache/huggingface/hub/models--org--vision/blobs/w'))
    await file(join(home,'.cache/huggingface/hub/models--org--other/blobs/w'))
    await file(join(home,'.cache/huggingface/hub/unrelated'))
    const selected=await sample(home,c,a)
    assert.equal(selected.stores,0)
    assert.equal(selected.files,0)
    const linked=await sample(home,c,a,JSON.stringify({'~/.cache/huggingface/hub#org%2Fvision':[a]}))
    assert.equal(linked.files,1)
    assert.deepEqual(linked.items[0].owners,[b,a])
    assert.deepEqual(linked.items[0].manual,[a])
  }))

test('native scoped scan handles nested route overrides, ancestor files and symlinks',()=>
  fixture(async(home,a,b)=>{
    await file(join(a,'tree/assigned/match'))
    await file(join(a,'tree/assigned/skip/files/unrelated'))
    await file(join(a,'tree/assigned/skip/one'))
    await file(join(a,'tree/root'))
    await file(join(b,'elsewhere'))
    await symlink(b,join(a,'tree/assigned/alias'))
    const channel=await connect<Disk>('scan',{roots:[a],exclude:[],selected:[1],
      routes:[['tree/assigned',1],['tree/assigned/skip',2],['tree/assigned/skip/one',1]]})
    try {
      const d=await channel.read()
      assert.equal(d.total[0],2)
      assert.equal(d.symlinks,1)
      assert.deepEqual(d.groups.map(g=>g[0]),[0,2,0])
    } finally {channel.close()}
  }))

test('matching an exact Java, Gradle, Dart and Yarn version never claims the entire user cache',()=>
  fixture(async(home,a,b,c)=>{
    await file(join(a,'gradle.lockfile'),'org.demo:tool:2.3.1=compileClasspath')
    await file(join(b,'pom.xml'),'<groupId>org.demo</groupId><artifactId>lib</artifactId><version>2.0</version>')
    await file(join(b,'pubspec.lock'),'  dart_example:\n    dependency: transitive\n    version: "1.1.1"\n')
    await file(join(a,'yarn.lock'),'"example@npm:^2":\n  version: 2.0.0\n')
    await file(join(home,'.m2/repository/org/demo/lib/2.0/lib.jar'))
    await file(join(home,'.gradle/caches/modules-2/files-2.1/org.demo/tool/2.3.1/hash/lib.jar'))
    await file(join(home,'.pub-cache/hosted/pub.dev/dart_example-1.1.1/package'))
    await file(join(home,'.yarn/berry/cache/example-npm-2.0.0-deadbeef.zip'))
    await file(join(home,'.yarn/berry/cache/example-npm-2.1.0-feedd00d.zip'))
    const d=await sample(home,c)
    assert.equal(d.files,5)
    assert.equal(d.items.filter(i=>i.owners.length).length,4)
    for(const item of d.items.filter(i=>i.owners.length)) assert.deepEqual(item.owners,
      ['Gradle','Yarn Berry'].includes(item.store)?[a]:[b])
  }))

test('development tool and dependency caches only claim items with exact versions or a matching download cache key',()=>
  fixture(async(home,a,b,c)=>{
    await file(join(a,'package.json'),JSON.stringify({devDependencies:{electron:'31.0.1',cypress:'14.2.1'}}))
    await file(join(a,'packages.lock.json'),JSON.stringify({dependencies:{net8:{Client:{resolved:'3.1.2'}}}}))
    await file(join(b,'Gemfile.lock'),'GEM\n  specs:\n    demo (2.1.0)\n')
    const url='https://example.invalid/archive.zip'
    await file(join(b,'composer.lock'),JSON.stringify({packages:[{name:'team/sdk',dist:{type:'zip',url}}]}))
    await file(join(home,'Library/Caches/electron/abcd/electron-v31.0.1-darwin-arm64.zip'))
    await file(join(home,'Library/Caches/Cypress/14.2.1/app'))
    await file(join(home,'.nuget/packages/client/3.1.2/client'))
    await file(join(home,'.bundle/cache/demo-2.1.0.gem'))
    await file(join(home,'.cache/composer/files/team/sdk/fa9a4f553e6089f7efe4bc44fce58d3c080234cc.zip'))
    const d=await sample(home,c)
    assert.equal(d.files,5)
    for (const item of d.items) assert.deepEqual(item.owners,['Composer','Bundler'].includes(item.store)?[b]:[a])
  }))
