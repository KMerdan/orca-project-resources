// Bounded local evidence for cache snapshots. Never run a package manager or project code.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, opendir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { rootFor, type Catalog } from './catalog.ts'

export type Notice=(text:string)=>void
// Darwin's O_NOFOLLOW_ANY prevents symlinks in all components of the path.
const flags=constants.O_RDONLY | constants.O_NONBLOCK | 0x20000000
export async function small(path:string, limit:number, notice:Notice) {
  try {
    const f=await open(path,flags)
    try {
      const st=await f.stat()
      if (!st.isFile() || st.size>limit) {
        if (st.isFile()) notice('Some metadata files exceed the size limit')
        return ''
      }
      const data=Buffer.alloc(st.size)
      const {bytesRead}=await f.read(data,0,st.size,0)
      return data.toString('utf8',0,bytesRead)
    } finally { await f.close() }
  } catch (error) {
    if (!['ENOENT','ENOTDIR','ELOOP'].includes((error as NodeJS.ErrnoException).code??''))
      notice('Some metadata is unreadable')
    return ''
  }
}

export async function entries(path:string, max:number, notice:Notice) {
  const dirs:string[]=[], files:string[]=[]
  try {
    if ((await realpath(path)).normalize('NFC')!==path.normalize('NFC')) return {dirs,files}
    let count=0
    for await (const entry of await opendir(path)) {
      if (++count>max) {notice('Directory entry limit reached. Some links may be missing.');break}
      if (entry.name.includes('\uFFFD')) continue
      if (entry.isDirectory()) dirs.push(entry.name)
      else if (entry.isFile()) files.push(entry.name)
    }
  } catch(error) {
    if (!['ENOENT','ENOTDIR','ELOOP'].includes((error as NodeJS.ErrnoException).code??''))
      notice('Some directories could not be listed')
  }
  return {dirs:dirs.sort(),files:files.sort()}
}
const python=(name:string)=>name.toLowerCase().replace(/[-_.]+/g,'-')
const jsName=/^(?:@[A-Za-z0-9_.-]+\/)?[A-Za-z0-9_.-]+$/
const version=/^[0-9][a-zA-Z0-9.+_~-]{0,78}$/
const source=/\.(?:py|tsx?|jsx?|mjs|cjs|toml|ya?ml|json|rs|go|swift|ipynb)$/i
const manifest=/^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|bun\.lock|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|go\.(mod|sum)|uv\.lock|poetry\.lock|requirements[\w.-]*\.txt|Pipfile\.lock|pyproject\.toml|gradle\.lockfile|pom\.xml|Gemfile\.lock|pubspec\.lock|packages\.lock\.json|composer\.lock)$/
const interesting=/^(?:src|app|config|configs|packages|apps|services|tools|native|client|server|frontend|backend|models|scripts|lib|python|api|examples|web|ml|inference|ai|crates|model|core)$/

export class Evidence {
  readonly refs=new Map<string,Set<string>>()
  readonly models=new Map<string,Set<string>>()
  private remaining=48<<20
  private n=0
  constructor(readonly notice:Notice) {}
  get exhausted() {return this.remaining<=0 || this.n>=60000}
  remember(key:string,owner:string,table=this.refs) {
    if (this.n>=60000 || key.length>300) {this.notice('Reference limit reached. Some links could not be verified.');return}
    let owners=table.get(key)
    if (!owners) {owners=new Set();table.set(key,owners)}
    if (!owners.has(owner)) {owners.add(owner);this.n++}
  }
  private parse(owner:string,file:string,text:string) {
    const add=(key:string)=>this.remember(key,owner)
    function js(name:string,v:string) {
      if (jsName.test(name) && version.test(v)) add('js:'+name+'@'+v)
    }
    const py=(name:string,v:string)=>{if (version.test(v)) add('py:'+python(name)+'@'+v)}
    if (file==='package-lock.json' || file==='npm-shrinkwrap.json' || file==='yarn.lock' ||
        file==='pnpm-lock.yaml' || file==='bun.lock') {
      for (const m of text.matchAll(/\b(sha512|sha1|sha256)-([a-zA-Z0-9+/]{26,88}={0,2})/g)) {
        const hex=Buffer.from(m[2],'base64').toString('hex')
        if (hex.length===(m[1]==='sha512'?128:m[1]==='sha256'?64:40)) add('npm:'+m[1]+'/'+hex.slice(0,2)+'/'+hex.slice(2,4)+'/'+hex.slice(4))
      }
    }
    if (file==='package-lock.json'||file==='npm-shrinkwrap.json'||file==='package.json') {
      const doc=JSON.parse(text)
      for (const [key,val] of Object.entries(doc.packages??{})) {
        if (key.includes('node_modules/')) js(key.split('node_modules/').pop()!,String((val as {version?:unknown})?.version??''))
      }
      for (const group of [doc.dependencies,doc.devDependencies,doc.optionalDependencies])
        for (const [name,v] of Object.entries(group??{})) js(name,String(typeof v==='string'?v:(v as {version?:unknown})?.version??''))
    } else if (file==='pnpm-lock.yaml'||file==='bun.lock') {
      for (const m of text.matchAll(/(?:^\s{2}['"]?|\[\s*")((?:@[\w.-]+\/)?[\w.-]+)@([\w.+~-]+)(?=['":(])/gm)) js(m[1],m[2])
    } else if (file==='yarn.lock') {
      for (const m of text.matchAll(/^"?((?:@[\w.-]+\/)?[\w.-]+)@[^\n]*\n\s+version:?\s+"?([\w.+~-]+)/gm)) js(m[1],m[2])
    } else if (['Cargo.lock','uv.lock','poetry.lock'].includes(file)) {
      for (const block of text.split(/^\[\[package\]\]/m).slice(1)) {
        const name=/^name\s*=\s*"([\w.-]+)"/m.exec(block)?.[1]
        const v=/^version\s*=\s*"([\w.+~-]+)"/m.exec(block)?.[1]
        if (!name || !v || !version.test(v)) continue
        if (file==='Cargo.lock') {
          if (/^source\s*=\s*"registry\+https:\/\/github.com\/rust-lang\/crates.io-index"/m.test(block)) add('cargo:'+name+'-'+v)
        } else if (!/^(?:source\s*=\s*\{\s*(?:editable|virtual|path|git)|type\s*=\s*"git")/m.test(block)) py(name,v)
      }
    } else if (file==='go.mod'||file==='go.sum') {
      for (const m of text.matchAll(/^(?:require )?\s*([\w.~-]+(?:\/[\w.~-]+)+)\s+(v[\w.+~-]+)/gm)) {
        if (m[1].split('/').some(p=>p==='.'||p==='..')) continue
        add('go:'+m[1].replace(/[A-Z]/g,c=>'!'+c.toLowerCase())+'@'+m[2])
      }
    } else if (file==='packages.lock.json') {
      for(const libs of Object.values(JSON.parse(text).dependencies??{})) {
        for(const [name,data] of Object.entries(libs??{})) {
          const pin=String((data as {resolved?:string})?.resolved??'')
          if (/^[\w.-]+$/.test(name) && version.test(pin)) add('nuget:'+name.toLowerCase()+'/'+pin.toLowerCase())
        }
      }
    } else if (file==='composer.lock') {
      const doc=JSON.parse(text)
      for (const dep of [...(doc.packages??[]),...(doc['packages-dev']??[])]) {
        const url=dep?.dist?.url
        const type=dep?.dist?.type
        if (typeof type==='string' && /^[a-z0-9.]{1,16}$/.test(type) && typeof url==='string' && url.startsWith('https://') && !/[?#@]/.test(url) &&
            /^[a-z0-9_-]+\/[a-z0-9_.-]+$/.test(dep?.name)) {
          add('composer:'+dep.name+'/'+createHash('sha1').update(url).digest('hex')+'.'+type)
        }
      }
    } else if (file==='Gemfile.lock') {
      for(const m of text.matchAll(/^ {4}([\w.-]+) \(([\w.-]+)\)/gm)) add('gem:'+m[1]+'-'+m[2])
    } else if (file==='Pipfile.lock') {
      const doc=JSON.parse(text)
      for (const group of [doc.default,doc.develop])
        for (const [name,v] of Object.entries(group??{})) {
          const pin=String((v as {version?:unknown})?.version??'')
          if (pin.startsWith('==')) py(name,pin.slice(2))
        }
    } else if (file==='pom.xml'||file==='gradle.lockfile') {
      const pattern=file==='pom.xml'?/<groupId>([\w.-]+)<\/groupId>\s*<artifactId>([\w.-]+)<\/artifactId>\s*<version>([\w.+~-]+)<\/version>/g:/^([\w.-]+):([\w.-]+):([\w.+~-]+)=/gm
      for (const m of text.matchAll(pattern)) add('jvm:'+m[1]+':'+m[2]+':'+m[3])
    } else if (file==='pubspec.lock') {
      for (const m of text.matchAll(/^  (\w+):\r?\n((?:    [^\n]*\n){1,24})/gm)) {
        const v=/^    version: "?([\w.+~-]+)/m.exec(m[2])?.[1]
        if (v) add('dart:'+m[1]+'-'+v)
      }
    } else if (file==='pyproject.toml'||file.startsWith('requirements')) {
      for (const m of text.matchAll(/(?:^\s*|["'])([\w.-]+)(?:\[[^\]\n]+\])?\s*==\s*([\w.+~-]+)/gm)) py(m[1],m[2])
    }
  }
  private references(owner:string,text:string) {
    // Keep model identifiers only, never the source lines or config payload.
    for (const line of text.split('\n')) {
      if (line.length>1800 || /^\s*(?:#|\/\/)/.test(line) ||
          !/(?:model|from_pretrained|snapshot_download|hf_hub|repo_id|pipeline|ollama|tokenizer|load_model|\.gguf|huggingface\.co)/i.test(line)) continue
      for (const m of line.matchAll(/(?:\b(?:[\w-]*model(?:[_-]?(?:name|id|path))?|repo_id|tokenizer)["']?\s*[:=]\s*|\b(?:from_pretrained|snapshot_download|hf_hub_download|load_model)\s*\(\s*|huggingface\.co\/|\bollama\s+run\s+)["'`]?([a-zA-Z0-9_][\w.+-]{0,110}(?:\/[\w.+-]{1,120})?(?::[\w.-]{1,48})?)(?=["'`\s,)/}]|$)/gi)) {
        if (!/^(?:true|false|null|model|name|auto|none|cpu|cuda|model_id|secret|password|api_key|token)$/i.test(m[1]))
          this.remember(m[1],owner,this.models)
      }
      for (const m of line.matchAll(/["'`]([\w.+-]{1,180}\.(?:gguf|safetensors|onnx|pth|pt))["'`]/gi))
        this.remember(m[1],owner,this.models)
    }
  }
  async project(root:string,owner:string,catalog:Catalog,signal:AbortSignal) {
    const queue=[{dir:root,level:0}]
    let docs=0, bytes=0
    for (let cursor=0;cursor<queue.length;cursor++) {
      signal.throwIfAborted()
      if (this.remaining<=0 || cursor>=36 || docs>=60 || bytes>=8<<20) {
        this.notice('Workspace reference limit reached. Unverified caches are unassigned.');break
      }
      const {dir,level}=queue[cursor]
      if (dir!==root && rootFor(catalog.roots,dir)!==root.normalize('NFC')) continue
      const {dirs,files}=await entries(dir,600,this.notice)
      const workspace=/\/(?:apps|packages|services|crates)$/.test(dir)
      if (level<3) for (const next of dirs) {
        if ((interesting.test(next)||workspace) && next!=='node_modules' && !next.startsWith('.'))
          queue.push({dir:join(dir,next),level:level+1})
      }
      const docsHere=files.filter(f=>manifest.test(f))
      const hints=files.filter(f=>source.test(f) && !manifest.test(f) && !/secret|token|credential|private|\.min\.|^\./i.test(f))
      for (const file of [...docsHere,...hints]) {
        signal.throwIfAborted()
        if (docs>=60 || this.remaining<=0 || bytes>=8<<20) {this.notice('Only some project files were checked');return}
        const lock=manifest.test(file)
        const content=await small(join(dir,file),Math.min(this.remaining,(8<<20)-bytes,lock?4<<20:96<<10),lock?this.notice:()=>{})
        if (!content) continue
        const length=Buffer.byteLength(content)
        this.remaining-=length;bytes+=length;docs++
        if (lock) {
          try {this.parse(owner,file,content)} catch {this.notice('Some dependency declarations could not be parsed')}
        }
        if (!lock || file==='pyproject.toml'||file==='package.json') this.references(owner,content)
      }
      if (files.includes('package.json') && docs<60 && bytes<8<<20 && this.remaining>0) {
        const browsers=await small(join(dir,'node_modules/playwright-core/browsers.json'),Math.min(128<<10,this.remaining,(8<<20)-bytes),this.notice)
        if (browsers) {const n=Buffer.byteLength(browsers);this.remaining-=n;bytes+=n;docs++}
        if (browsers) try {
          for(const b of JSON.parse(browsers).browsers??[])
            if (/^[\w-]+$/.test(b.name)&&/^\d+$/.test(b.revision)) this.remember('pw:'+b.name.replaceAll('-','_')+'-'+b.revision,owner)
        } catch {this.notice('Browser manifest could not be parsed')}
      }
    }
  }
}
