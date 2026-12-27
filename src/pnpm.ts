// The store is content-addressed. Link a file only when both the tarball
// integrity in a local lockfile and its per-file digest are known.
import { spawn } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { entries, small, type Evidence } from './evidence.ts'
type Mark=(path:string,ids:Set<string>)=>void

export async function matchPnpm(base:string,refs:Evidence,signal:AbortSignal,mark:Mark) {
  const wanted=new Map<string,Set<string>>()
  const v10=new Map<string,Set<string>>()
  for(const [key,owners] of refs.refs) {
    if (!key.startsWith('npm:sha512/')) continue
    const hex=key.slice(11).replaceAll('/','')
    if (!/^[a-f0-9]{128}$/.test(hex)) continue
    wanted.set('sha512-'+Buffer.from(hex,'hex').toString('base64'),owners)
    v10.set(hex.slice(0,64),owners)
  }
  if (!wanted.size) return
  // Keep larger file references first within the native plan's wire limit.
  // Only the full inventory also measures the unattributed remainder.
  const buckets=Array.from({length:33},()=>[] as Array<[string,Set<string>]>)
  let floor=0, pending=0
  const file=(v:string,hash:string,mode:number,size:number,owners:Set<string>)=>{
    const rank=32-Math.clz32(size)
    if (rank<floor || !/^[a-f0-9]{128}$/.test(hash)) return
    const path=v+'/files/'+hash.slice(0,2)+'/'+hash.slice(2)+(mode&0o111?'-exec':'')
    buckets[rank].push([path,owners])
    if (++pending>17500) {
      refs.notice('Prioritizing larger pnpm files')
      while (!buckets[floor].length) floor++
      pending-=buckets[floor].length
      buckets[floor++]=[]
    }
  }
  const db=join(base,'v11/index.db')
  try {
    const stat=await lstat(db)
    if (!stat.isFile() || (await realpath(db))!==db) throw Error()
    // Immutable mode also prevents journal/lock creation. Don't use a live WAL.
    if (await lstat(db+'-wal').catch(()=>null)) throw Error()
    // Input is regenerated Base64, never SQL from a manifest. No .sqliterc,
    // user environment, CLI arguments with project data, or network lookups.
    const hashes=JSON.stringify([...wanted.keys()])
    const sql="SELECT substr(key,1,95),hex(data) FROM package_index WHERE length(data)<=1048576 AND "+
      "substr(key,1,95) IN (SELECT value FROM json_each('"+hashes+"')) LIMIT 12001;\n"
    const cli=spawn('/usr/bin/sqlite3',['-safe','-batch','-bail','-noheader','-init','/dev/null','-readonly',
      pathToFileURL(db).href+'?immutable=1'],{stdio:['pipe','pipe','ignore'],cwd:'/',env:{LC_ALL:'C',HOME:'/var/empty'},
      signal,timeout:4500})
    const done=new Promise<boolean>(resolve=>cli.on('error',()=>resolve(false)).on('close',code=>resolve(code===0)))
    cli.stdin.on('error',()=>{}).end(sql)
    // Current msgpackr file records start with this literal schema. Unknown
    // formats stay unmatched instead of interpreting arbitrary strings as IDs.
    const marker=Buffer.from('94a6646967657374a46d6f6465a473697a65a9636865636b65644174','hex')
    const lines=createInterface({input:cli.stdout,crlfDelay:Infinity})
    let consumed=0,count=0
    for await(const line of lines) {
      if ((consumed+=line.length)>64<<20 || ++count>12000) {
        refs.notice('pnpm index limit reached');cli.stdout.destroy();break
      }
      const owners=wanted.get(line.slice(0,95))
      if (!owners || line[95]!=='|') continue
      const buf=Buffer.from(line.slice(96),'hex')
      const start=buf.indexOf(marker)
      if (start<0 || start<2 || buf[start-2]!==0x72) continue
      const code=buf[start-1]
      for(let i=start+marker.length;i+133<=buf.length;i++) {
        if (buf[i]!==0xd9 || buf[i+1]!==128 || buf[i+130]!==0xcd ||
          (i!==start+marker.length && buf[i-1]!==code)) continue
        const pos=i+133
        const t=buf[pos]
        const size=t<128?t:t===0xcc?buf[pos+1]:t===0xcd && pos+3<=buf.length?buf.readUInt16BE(pos+1):
          t===0xce && pos+5<=buf.length?buf.readUInt32BE(pos+1):undefined
        if (size!==undefined) file('v11',buf.toString('latin1',i+2,i+130),buf.readUInt16BE(i+131),size,owners)
        i+=132
      }
    }
    if (!await done) refs.notice('Some pnpm indexes are unavailable')
  } catch (error) {
    signal.throwIfAborted()
    if ((error as NodeJS.ErrnoException).code!=='ENOENT') refs.notice('pnpm index unavailable')
  }
  signal.throwIfAborted()
  const dir=join(base,'v10/index')
  try {
    if ((await realpath(dir))!==dir) throw Error()
    let left=512
    outer:for (const prefix of (await entries(dir,257,refs.notice)).dirs) {
      if (!/^[a-f0-9]{2}$/.test(prefix)) continue
      signal.throwIfAborted()
      for (const key of (await entries(join(dir,prefix),512,refs.notice)).files) {
        const owners=v10.get(prefix+key.slice(0,62))
        if (!owners || key[62]!=='-' || !key.endsWith('.json')) continue
        if (--left<0) {refs.notice('pnpm v10 index limit reached');break outer}
        const text=await small(join(dir,prefix,key),512<<10,refs.notice)
        if (!text) continue
        const doc=JSON.parse(text)
        for (const entry of Object.values(doc.files??{}) as Array<{integrity:string;mode:number;size:number}>) {
          if (typeof entry?.integrity==='string' && entry.integrity.startsWith('sha512-'))
            file('v10',Buffer.from(entry.integrity.slice(7),'base64').toString('hex'),entry.mode,entry.size,owners)
        }
      }
    }
  } catch(error) {
    signal.throwIfAborted()
    if ((error as NodeJS.ErrnoException).code!=='ENOENT') refs.notice('pnpm v10 index unavailable')
  }
  signal.throwIfAborted()
  for (const bucket of buckets.reverse()) for (const [path,owners] of bucket) mark(path,owners)
}
