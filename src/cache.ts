// The panel can ask for a snapshot, never supply a filesystem location. Only these
// known stores and paths already indexed from the local Orca host are considered.
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { lstat, realpath } from 'node:fs/promises'
import { rootFor, inside, type Catalog } from './catalog.ts'
import { Evidence, entries, small, type Notice } from './evidence.ts'
import { matchPnpm } from './pnpm.ts'
import { linkModel, readLinks, type DockerLinks } from './scope.ts'
import { connect } from './transport.ts'
import type { Disk } from './disk.ts'

export type CacheKind='model'|'package'|'tool'
type Store=[kind:CacheKind,name:string,subdir:string,adapter?:string]
const stores:Store[]=[
  ['model','Hugging Face','.cache/huggingface/hub','hf'],
  ['model','Hugging Face Xet','.cache/huggingface/xet'],
  ['model','Hugging Face datasets','.cache/huggingface/datasets'],
  ['model','Ollama','.ollama/models','ollama'],
  ['model','LM Studio','.lmstudio/models','models'],
  ['model','LM Studio','.cache/lm-studio/models','models'],
  ['model','ModelScope','.cache/modelscope/hub/models','models'],
  ['model','PyTorch','.cache/torch/hub','torch'],
  ['model','Whisper','.cache/whisper','files'],
  ['model','llama.cpp','Library/Caches/llama.cpp','files'],
  ['model','llama.cpp','.cache/llama.cpp','files'],
  ['model','Keras','.keras/models','files'],
  ['model','Hugging Face modules','.cache/huggingface/modules'],
  ['model','MLX','.cache/mlx'],['model','TensorFlow Hub','.cache/tfhub_modules'],
  ['model','ONNX','.cache/onnx'],['model','Tesseract','.cache/tesseract'],
  ['model','PaddleOCR','.paddleocr'],
  ['model','Sentence Transformers','.cache/torch/sentence_transformers','hf'],
  ['model','transformers','.cache/huggingface/transformers'],
  ['package','npm','.npm/_cacache','npm'],
  ['package','npx','.npm/_npx'],['package','node-gyp','Library/Caches/node-gyp'],
  ['package','pnpm','Library/pnpm/store','pnpm'],['package','pnpm','Library/Caches/pnpm'],
  ['package','pnpm','.local/share/pnpm/store','pnpm'],['package','pnpm','.pnpm-store','pnpm'],
  ['package','Yarn','Library/Caches/Yarn','yarn1'],['package','Yarn','.cache/yarn','yarn1'],
  ['package','Yarn Berry','.yarn/berry/cache','yarn'],
  ['package','Bun','.bun/install/cache','bun'],
  ['package','Deno','Library/Caches/deno'],['package','Deno','.cache/deno'],
  ['package','pip','Library/Caches/pip','pip'],['package','pip','.cache/pip','pip'],
  ['package','uv','.cache/uv','uv'],['package','uv','Library/Caches/uv','uv'],
  ['package','Poetry','Library/Caches/pypoetry'],['package','Poetry','.cache/pypoetry'],
  ['package','Conda','miniconda3/pkgs'],['package','Conda','anaconda3/pkgs'],
  ['package','Conda','.conda/pkgs'],['package','Conda','miniforge3/pkgs'],
  ['package','Cargo registry','.cargo/registry','cargo'],['package','Cargo Git','.cargo/git'],
  ['package','Go modules','go/pkg/mod','go'],['package','Gradle','.gradle/caches','gradle'],
  ['package','Maven','.m2/repository','maven'],['package','NuGet','.nuget/packages','nuget'],
  ['package','Pub','.pub-cache','pub'],['package','CocoaPods','Library/Caches/CocoaPods'],
  ['package','SwiftPM','Library/Caches/org.swift.swiftpm'],
  ['package','Composer','Library/Caches/composer','composer'],['package','Composer','.cache/composer','composer'],
  ['package','RubyGems','.gem/specs'],['package','Bundler','.bundle/cache','gems'],
  ['package','Homebrew downloads','Library/Caches/Homebrew/downloads'],
  ['tool','Xcode DerivedData','Library/Developer/Xcode/DerivedData','xcode'],
  ['tool','Go build','Library/Caches/go-build'],['tool','Go build','.cache/go-build'],
  ['tool','Playwright','Library/Caches/ms-playwright','playwright'],
  ['tool','Playwright Go','Library/Caches/ms-playwright-go'],
  ['tool','Puppeteer','.cache/puppeteer'],['tool','Cypress','Library/Caches/Cypress','cypress'],
  ['tool','Electron','Library/Caches/electron','electron'],['tool','electron-builder','Library/Caches/electron-builder'],
  ['tool','sccache','Library/Caches/Mozilla.sccache'],['tool','sccache','.cache/sccache'],
  ['tool','ccache','Library/Caches/ccache'],['tool','ccache','.cache/ccache'],
  ['tool','Zig','.cache/zig'],['tool','Bazel','Library/Caches/bazel'],
  ['tool','Swift compiler','Library/Caches/swift-frontend'],['tool','pre-commit','.cache/pre-commit'],
  ['tool','Gradle build','.gradle/nodejs'],['tool','Turborepo','Library/Caches/turborepo'],
  ['tool','Vitest','Library/Caches/vitest'],['tool','Selenium','.cache/selenium'],
  ['tool','pnpm tools','Library/pnpm/tools'],['tool','Tauri','Library/Caches/tauri'],
  ['tool','ESLint','.cache/eslint'],['tool','Jest','.cache/jest'],
  ['tool','Prisma','Library/Caches/prisma'],['tool','node','.cache/node']
]
type Attribution={owners:string[]; evidence:string; label:string; unit:string; units?:string[]; manual?:string[]}
export type CacheItem=Attribution & {sharedWithOthers?:boolean; kind:CacheKind; store:string; location:string; files:number;
  allocated:number; exclusive:number; linked:number; unknown:number; latest:number; partial:boolean}
export type CacheSnapshot={at:number;items:CacheItem[];warnings:string[];files:number;stores:number;
  allocated:number;exclusive:number;partial:boolean}
export type CacheFrame={message:string;result?:CacheSnapshot;ticket?:string}

function sorted(values:Iterable<string>) { return [...new Set(values)].sort() }
const empty:Attribution={owners:[],label:'',evidence:'',unit:''}

// Bucket zero is always the unmatched remainder. Distinct owner sets stay separate.
// Known files or directories are matched by exact path during one native walk.
class Partition {
  keys=new Map<string,number>()
  labels:Attribution[]=[empty]
  routes=new Map<string,number>()
  bytes=0
  constructor(readonly notice:Notice) {}
  mark(path:string,owners:Iterable<string>|undefined,evidence:string,label='',unit='',units?:string[]) {
    if (!path || path.startsWith('/') || path.split('/').some(x=>!x || x==='.'||x==='..') || path.includes('\0')) return
    const ids=sorted(owners??[])
    if (!ids.length && !unit) return
    const key=JSON.stringify([ids,evidence,label,unit,units])
    const current=this.routes.get(path)
    if (current!==undefined) {
      if (current!==this.keys.get(key)) {
        // No first-claim-wins. A shared file is measured once against the union of references.
        const earlier=this.labels[current]
        this.routes.delete(path)
        const names=unit ? sorted([...(earlier.units??[earlier.unit]),unit]) : undefined
        this.mark(path,[...earlier.owners,...ids],evidence,unit?'Shared model file':label,unit?'shared-blobs':'',names)
      }
      return
    }
    if (this.routes.size>=18000 || this.bytes>3000000 || this.labels.length>2000) {
      this.notice('Cache match limit reached. Remaining bytes are unassigned.');return
    }
    let id=this.keys.get(key)
    if (id===undefined) {
      id=this.labels.length
      this.keys.set(key,id)
      this.labels.push({owners:ids,evidence:ids.length?evidence:'',label,unit,units})
    }
    this.bytes+=Buffer.byteLength(JSON.stringify(path))+12
    this.routes.set(path,id)
  }
}

async function matchModels(base:string, mode:string, evidence:Evidence, part:Partition, signal:AbortSignal) {
  const {notice,models}=evidence
  const owners=(...aliases:string[])=>sorted(aliases.flatMap(alias=>[...(models.get(alias)??[])]))
  const model=(rel:string,name:string,...aliases:string[])=>part.mark(rel,owners(name,...aliases),'Model ID',name,name)
  const folders=async (path:string)=>{signal.throwIfAborted();return entries(path,1024,notice)}
  const {dirs,files}=await folders(base)
  if (mode==='hf') {
    for (const dir of dirs) {
      if (dir.startsWith('models--')) model(dir,dir.slice(8).replace('--','/'))
      else if (dir.startsWith('datasets--')||dir.startsWith('spaces--')) model(dir,dir.replace('--',':').replace('--','/'))
    }
  } else if (mode==='models') {
    for (const org of dirs.slice(0,256)) for (const repo of (await folders(join(base,org))).dirs)
      model(org+'/'+repo,org+'/'+repo)
  } else if (mode==='ollama') {
    // Only parse local manifests. Do not start the model server or read weights.
    let remaining=1024
    outer:for (const registry of (await folders(join(base,'manifests'))).dirs) {
      for (const namespace of (await folders(join(base,'manifests',registry))).dirs) {
        for (const name of (await folders(join(base,'manifests',registry,namespace))).dirs) {
          const prefix=['manifests',registry,namespace,name].join('/')
          for (const tag of (await folders(join(base,prefix))).files) {
            if (--remaining<0) {notice('Ollama manifest limit reached');break outer}
            const repo=namespace==='library'?name:namespace+'/'+name
            const title=repo+':'+tag
            const matched=owners(title,...(tag==='latest'?[repo]:[]))
            const link=(path:string)=>part.mark(path,matched,'Ollama manifest and model ID',title,registry+'/'+namespace+'/'+title)
            link(prefix+'/'+tag)
            try {
              const meta=JSON.parse(await small(join(base,prefix,tag),256<<10,notice))
              for (const layer of [meta.config,...(meta.layers??[])])
                if (/^sha256:[a-f0-9]{64}$/.test(layer?.digest)) link('blobs/'+layer.digest.replace(':','-'))
            } catch {notice('Some Ollama manifests could not be verified')}
          }
        }
      }
    }
  } else if (mode==='torch') {
    for (const file of (await folders(join(base,'checkpoints'))).files) model('checkpoints/'+file,file)
    for (const dir of dirs) if (dir!=='checkpoints') model(dir,dir)
  } else if (mode==='files') {
    for (const file of files) if (/\.(gguf|bin|safetensors|pt|pth|onnx|h5|mlmodel)$/i.test(file))
      model(file,file,file.replace(/\.[^.]+$/,''))
  }
}

async function matchDependencies(base:string,mode:string,refs:Evidence,part:Partition,catalog:Catalog,signal:AbortSignal) {
  const {notice}=refs
  const list=(sub:string,max=4096)=>{signal.throwIfAborted();return entries(join(base,sub),max,notice)}
  if (mode==='pnpm') {
    await matchPnpm(base,refs,signal,(path,owners)=>part.mark(path,owners,'pnpm lockfile and content index'))
    return
  }
  if (mode==='xcode') {
    for (const sub of (await list('',512)).dirs) {
      signal.throwIfAborted()
      const meta=await small(join(base,sub,'info.plist'),128<<10,notice)
      const path=/<key>WorkspacePath<\/key>\s*<string>([^<]+)<\/string>/.exec(meta)?.[1]?.replaceAll('&amp;','&')
      const root=path&&rootFor(catalog.roots,path)
      if (root) part.mark(sub,[catalog.roots.get(root)!],'Xcode WorkspacePath',sub)
    }
    return
  }
  if (mode==='electron' || mode==='yarn1' || mode==='gems') {
    if (mode==='electron') {
      for(const dir of (await list('',512)).dirs) {
        for(const file of (await list(dir,128)).files) {
          const m=/^electron-v([\w.+-]+?)-(?:darwin|linux|win32)-[\w-]+\.zip$/.exec(file)
          if (m) part.mark(dir+'/'+file,refs.refs.get('js:electron@'+m[1]),'Electron exact version')
        }
      }
    } else if (mode==='yarn1') {
      for (const dir of (await list('v6',8000)).dirs) {
        const m=/^npm-(.+)-(\d+\.\d+\.\d+(?:-[\w.]+)?)-[a-f0-9]{40}(?:-integrity)?$/.exec(dir)
        if (m) part.mark('v6/'+dir,refs.refs.get('js:'+m[1].replace(/^(@[^-]+)-/,'$1/')+'@'+m[2]),'Yarn exact version')
      }
    } else {
      for (const file of (await list('')).files) if (file.endsWith('.gem'))
        part.mark(file,refs.refs.get('gem:'+file.slice(0,-4)),'Gemfile.lock exact version')
    }
    return
  }
  if (mode==='playwright') {
    for(const browser of (await list('')).dirs)
      part.mark(browser,refs.refs.get('pw:'+browser),'Playwright browser version',browser)
    return
  }
  if (mode==='uv'||mode==='pip') {
    const match=(path:string,name:string,v:string)=>part.mark(path,
      refs.refs.get('py:'+name.toLowerCase().replace(/[-_.]+/g,'-')+'@'+v),'Python exact version')
    if (![...refs.refs.keys()].some(k=>k.startsWith('py:'))) return
    if (mode==='uv') {
      let budget=2500
      for (const dir of (await list('')).dirs.filter(d=>/^archive-v\d+$/.test(d))) {
        for (const hash of (await list(dir)).dirs) {
          if (--budget<0) {notice('uv match limit reached');return}
          const path=dir+'/'+hash
          for (const info of (await list(path,200)).dirs) {
            const m=/^([\w.]+)-([\w.+]+)\.dist-info$/.exec(info)
            if (m) match(path,m[1],m[2])
          }
        }
      }
    } else {
      const queue=['wheels']
      for (let i=0;i<queue.length && i<1500;i++) {
        const {dirs,files}=await list(queue[i],256)
        for (const file of files) {
          const m=/^([\w.]+)-([\w.+]+)-.*\.whl$/.exec(file)
          if (m) match(queue[i]+'/'+file,m[1],m[2])
        }
        if (queue.length<1500) for (const dir of dirs) queue.push(queue[i]+'/'+dir)
      }
      if (queue.length>=1500) notice('pip wheel match limit reached')
    }
    return
  }
  const cargo=mode==='cargo'?(await list('cache',32)).dirs.filter(n=>/^index\.crates\.io-[0-9a-f]+$/.test(n)):[]
  if (mode==='bun' || mode==='yarn') {
    const {dirs,files}=await list('',12000)
    if (mode==='bun') {
      const visit=(name:string)=>{
        const m=/^(.+)@(\d[^@]*)@@@\d+$/.exec(name)
        if (m) part.mark(name,refs.refs.get('js:'+m[1]+'@'+m[2]),'JavaScript exact version')
      }
      for (const dir of dirs) {
        if (dir.startsWith('@')&&!dir.includes('/')) {
          for(const scoped of (await list(dir,1024)).dirs) visit(dir+'/'+scoped)
        } else visit(dir)
      }
    } else {
      for (const file of files) {
        const m=/^(.+)-npm-(.+)-[a-f0-9]+\.zip$/.exec(file)
        if (m) part.mark(file,refs.refs.get('js:'+m[1].replace(/^(@[^-]+)-/,'$1/')+'@'+m[2]),'Yarn exact version')
      }
    }
    return
  }
  for (const [key,ids] of refs.refs) {
    if (mode==='npm' && key.startsWith('npm:'))
      part.mark('content-v2/'+key.slice(4),ids,'Lockfile integrity')
    if (mode==='cargo' && key.startsWith('cargo:')) for (const index of cargo) {
      const name=key.slice(6)
      part.mark('cache/'+index+'/'+name+'.crate',ids,'Cargo.lock exact version')
      part.mark('src/'+index+'/'+name,ids,'Cargo.lock exact version')
    }
    if (mode==='go' && key.startsWith('go:')) {
      const name=key.slice(3)
      part.mark(name,ids,'Go module version')
      for (const ext of ['.zip','.mod','.info','.ziphash'])
        part.mark('cache/download/'+name.replace('@','/@v/')+ext,ids,'Go module version')
    }
    if ((mode==='gradle'||mode==='maven') && key.startsWith('jvm:')) {
      const [group,pkg,v]=key.slice(4).split(':')
      const prefix=mode==='gradle'?'modules-2/files-2.1/'+group:group.replaceAll('.','/')
      part.mark([prefix,pkg,v].join('/'),ids,'JVM dependency exact version')
    }
    if (mode==='nuget' && key.startsWith('nuget:')) part.mark(key.slice(6),ids,'NuGet lockfile exact version')
    if (mode==='composer' && key.startsWith('composer:')) part.mark('files/'+key.slice(9),ids,'Composer download key')
    if (mode==='cypress' && key.startsWith('js:cypress@')) part.mark(key.slice(11),ids,'Cypress exact version')
    if (mode==='pub' && key.startsWith('dart:')) part.mark('hosted/pub.dev/'+key.slice(5),ids,'pubspec.lock exact version')
  }
}

type Focus={root:string;modelBindings:string}
// The sidebar has no use for unassigned bytes. Skip unrelated package indexes
// before opening them. Xcode carries its own direct workspace path evidence.
const family:Record<string,string>={
  pnpm:'npm',yarn:'js',yarn1:'js',bun:'js',electron:'js',cypress:'js',playwright:'pw',
  pip:'py',uv:'py',maven:'jvm',gradle:'jvm',gems:'gem',pub:'dart'
}
// The caller pulls one frame at a time. Dropping the cursor closes its native pipe.
export async function* cacheFrames(catalog:Catalog,signal:AbortSignal,home=homedir(),focus?:Focus):AsyncGenerator<CacheFrame,void> {
  signal.throwIfAborted()
  const warnings=new Set<string>()
  const notice:Notice=s=>warnings.add(s)
  const result:CacheSnapshot={at:0,items:[],warnings:[],stores:0,files:0,allocated:0,exclusive:0,partial:false}
  if (!catalog.projects.size) {
    yield {message:'',result:{...result,at:Date.now(),warnings:['Open a local project in Orca']}}
    return
  }
  let last=performance.now(), done=0
  const refs=new Evidence(notice)
  let links:DockerLinks=Object.create(null)
  if (focus) {
    if (!catalog.projects.has(focus.root)) throw Error('Workspace is no longer registered')
    try {links=readLinks(focus.modelBindings,true)}
    catch {notice('Invalid model links')}
  }
  const manual=focus && Object.keys(links).filter(k=>links[k].includes(focus.root))
  const families=new Set<string>()
  let models=false
  const roots=[...catalog.projects.values()].flatMap(p=>p.roots.map((r,i)=>({owner:p.id,root:r,i})))
    .sort((a,b)=>Number(b.owner===focus?.root)-Number(a.owner===focus?.root)||a.i-b.i)
  for(const {owner,root} of roots) {
    signal.throwIfAborted()
    if (root.kind==='binding') continue
    if (focus && owner!==focus.root && !families.size && !models && !manual?.length) break
    if (refs.exhausted) {notice('Workspace reference limit reached. Unverified caches are unassigned.');break}
    await refs.project(root.path,owner,catalog,signal)
    if (owner===focus?.root) {
      for (const key of refs.refs.keys()) families.add(key.split(':',1)[0])
      models=refs.models.size>0
    }
    done++
    if (performance.now()-last>320) {
      yield {message:'Checking references · '+done+'/'+roots.length}
      last=performance.now()
    }
  }
  yield {message:'Checked '+done+' directories · locating caches'}
  const visited=new Set<string>()
  const base=await realpath(home)
  const custom:Store[]=[]
  if (home===homedir()) {
    // Only standard cache subpaths and purpose-specific variables. Do not use
    // repository .env, .npmrc, shell startup files, remote URLs or shell expansion.
    const overrides: Array<[string,string,string,string,CacheKind]>=[
      ['HF_HOME','hub','Hugging Face','hf', 'model'],
      ['HF_HUB_CACHE','','Hugging Face','hf', 'model'],
      ['OLLAMA_MODELS','','Ollama','ollama', 'model'],
      ['TORCH_HOME','hub','PyTorch','torch', 'model'],
      ['CARGO_HOME','registry','Cargo registry','cargo', 'package'],
      ['GOMODCACHE','','Go modules','go', 'package'],
      ['UV_CACHE_DIR','','uv','uv', 'package'],
      ['PIP_CACHE_DIR','','pip','pip', 'package'],
      ['npm_config_cache','_cacache','npm','npm', 'package'],
      ['GRADLE_USER_HOME','caches','Gradle','gradle', 'package'],
      ['GOCACHE','','Go build','','tool']
    ]
    for(const [key,suffix,name,adapter,kind] of overrides) {
      const path=process.env[key]
      if (!path?.startsWith('/')) continue
      const dir=resolve(path,suffix)
      if (dir.startsWith(base+'/') && relative(base,dir).split('/').length>=2)
        custom.push([kind,name,relative(base,dir),adapter])
    }
  }
  for (const [kind,store,subdir,adapter] of [...stores,...custom]) {
    signal.throwIfAborted()
    if (focus && (!adapter || (kind==='model'
      ? !models && !manual?.some(k=>k.startsWith('~/'+subdir+'#'))
      : adapter!=='xcode' && !families.has(family[adapter]??adapter)))) continue
    const dir=join(base,subdir)
    if (rootFor(catalog.roots,dir) || [...visited].some(path=>inside(dir,path)||inside(path,dir))) continue
    try {
      const st=await lstat(dir)
      if (!st.isDirectory() || (await realpath(dir)).normalize('NFC')!==dir.normalize('NFC')) continue
      const identity=st.dev+'/'+st.ino
      if (visited.has(identity)) continue
      visited.add(identity);visited.add(dir)
    } catch (error) {
      if (!['ENOENT','ENOTDIR','ELOOP'].includes((error as NodeJS.ErrnoException).code??''))
        {result.partial=true;notice(store+' cache directory is inaccessible')}
      continue
    }
    const exclude=roots.filter(r=>inside(r.root.path.normalize('NFC'),dir.normalize('NFC'))).map(r=>r.root.path)
    const partition=new Partition(notice)
    yield {message:'Scanning '+store+' · Completed '+result.stores+' stores'}
    if (adapter && !exclude.length) {
      if (kind==='model') await matchModels(dir,adapter,refs,partition,signal)
      else await matchDependencies(dir,adapter,refs,partition,catalog,signal)
    }
    signal.throwIfAborted()
    // Resolve shared blobs and explicit links before pruning. Filtering only
    // after the walk would traverse the entire machine's cache on each visit.
    let selected:number[]|undefined
    if (focus) {
      if (kind==='model') partition.labels=partition.labels.map(a=>linkModel(a,'~/'+subdir,links,catalog.projects))
      const assigned=new Set(partition.routes.values())
      selected=partition.labels.flatMap((a,id)=>assigned.has(id) && a.owners.includes(focus.root)?[id]:[])
      if (!selected.length) continue
    }
    let pipe
    try {
      pipe=await connect<Disk>('scan',{roots:[dir],exclude,routes:[...partition.routes],selected})
      for (;;) {
        const frame:Disk=await pipe.read(signal)
        if (frame.pending) {
          yield {message:store+' · Scanned '+frame.total[0].toLocaleString()+' files'}
          continue
        }
        if (!frame.visited || frame.groups.reduce((n,g)=>n+g[1],0)!==frame.total[1] ||
          frame.groups.reduce((n,g)=>n+g[2],0)!==frame.total[2]) throw Error('Inconsistent group totals')
        const partial=!!(frame.errors||frame.mounts||frame.total[4])
        if (partial) {result.partial=true;notice(store+' has unreadable content or unknown private size')}
        result.stores++
        result.files+=frame.total[0]
        result.allocated+=frame.total[1]
        result.exclusive+=frame.total[2]
        for (const [id,group] of frame.groups.entries()) {
          const [files,allocated,exclusive,linked,unknown,latest]=group
          if (!files) continue
          const info=partition.labels[id]??empty
          result.items.push({...info,kind,store,location:'~/'+subdir,files,allocated,exclusive,linked,unknown,latest,partial})
        }
        break
      }
    } catch {
      signal.throwIfAborted()
      result.partial=true
      notice(store+' scan incomplete, skipped')
    } finally {pipe?.close()}
  }
  result.items.sort((a,b)=>Number(!!b.owners.length)-Number(!!a.owners.length) || b.allocated-a.allocated)
  let wire=0
  result.items=result.items.filter(item=>{
    const n=Buffer.byteLength(JSON.stringify(item))+1
    if (n+wire>896000) {result.partial=true;notice('Details truncated. Store totals include all measurements.');return false}
    wire+=n
    return true
  })
  result.at=Date.now()
  result.warnings=[...warnings]
  yield {message:'',result}
}
