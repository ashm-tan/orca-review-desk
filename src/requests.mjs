import {setTimeout as delay} from 'node:timers/promises'

// Both CLI clients put the response headers before the JSON with --include.
// Keep only rate-limit metadata. Never send CLI output or headers to a frame.
export function decodeResponse(stdout='',stderr='',failed=false,now=Date.now()) {
  const split=/\r?\n\r?\n/.exec(stdout)
  const headers=split && /^HTTP\//.test(stdout)?stdout.slice(0,split.index):''
  const body=headers?stdout.slice(split.index+split[0].length):stdout
  let data
  try {data=JSON.parse(body)} catch { /* Non-JSON error pages are handled by status below. */ }
  return decodePayload(headers,data,failed,stderr,now)
}

export function decodePayload(headers,data,failed=false,stderr='',now=Date.now()) {
  const status=Number(headers.match(/^HTTP\/\S+ (\d+)/)?.[1])
  const header=name=>headers.match(new RegExp('^'+name+':\\s*([^\\r\\n]+)','im'))?.[1]?.trim()
  const errors=Array.isArray(data?.errors)?data.errors:[]
  const hint=[stderr,data?.message,...errors.map(e=>e.message+' '+e.type)].join(' ')
  const retry=header('retry-after')
  const until=retry && !isNaN(Number(retry)) ? now+Number(retry)*1000 : Date.parse(retry)
  const reset=Number(header('(?:x-)?ratelimit-reset'))*1000
  const remaining=Number(header('(?:x-)?ratelimit-remaining'))
  const empty=remaining===0
  const limited=status===429 || (status===403 && (empty || !!retry)) || /rate[ _-]?limit|\b429\b/i.test(hint)
  const deadline=Math.max(until || 0,empty && reset || 0)
  const retryAt=limited || empty ? (deadline>now?deadline:now+60000) : 0
  return {data,status,hint,failed:failed || status>=400 || !data,limited,retryAt,remaining}
}

function cooldown(tool,ms) {
  return Error((tool==='gh'?'GitHub':'GitLab')+' rate limit reached. Retry in about '+Math.ceil(ms/1000)+'s.')
}

// One queue per CLI for all open views. Do not retry writes or replay queued
// requests after a rate limit. A different provider remains usable.
export function createApi(execute,{concurrency=3,interval=140,now=Date.now}={}) {
  const states=new Map()
  // Pick the next job at dispatch time. Background pagination must not
  // reserve the next three start times before the user opens an MR.
  async function dispatch(s) {
    if (s.dispatching) return
    s.dispatching=true
    try {
      while (s.active<concurrency && s.queue.length) {
        const wait=s.next-now()
        if (wait>0 && s.until<=now()) await delay(wait)
        const job=s.queue.shift()
        s.active++
        if (!job.signal?.aborted && s.until<=now()) s.next=now()+interval
        job.resolve()
      }
    } finally {s.dispatching=false}
  }
  async function api(tool,args,signal,transport=execute) {
    let s=states.get(tool)
    if (!s) states.set(tool,s={active:0,next:0,until:0,queue:[]})
    signal?.throwIfAborted()
    if (s.until>now()) throw cooldown(tool,s.until-now())
    await new Promise(resolve=>{
      const foreground=tool==='glab' && args[0]?.startsWith('projects/')
      const index=foreground?s.queue.findIndex(job=>!job.foreground):-1
      s.queue.splice(index<0?s.queue.length:index,0,{foreground,resolve,signal})
      dispatch(s)
    })
    try {
      signal?.throwIfAborted()
      if (s.until>now()) throw cooldown(tool,s.until-now())
      const result=await transport(tool,args,signal)
      s.until=Math.max(s.until,result.retryAt || 0)
      s.remaining=result.failed?0:result.remaining
      signal?.throwIfAborted()
      if (result.limited) throw cooldown(tool,Math.max(1000,s.until-now()))
      if (!result.failed) return result.data
      const {status,hint}=result
      if (status===409 || /SHA does not match/i.test(hint)) throw Error('GitLab detected a new commit. Review the diff again.')
      if (tool==='glab' && [405,422].includes(status)) throw Error('GitLab blocked this action. Check the pipeline, conflicts, and approval rules.')
      if (status===401 || /authentication|log in|auth login/i.test(hint))
        throw Error('Sign in with '+tool+' auth login and refresh.')
      if (status===403) throw Error('Access denied. Check repository permissions and SSO access.')
      if (status===404) throw Error('This item was removed or you do not have access.')
      throw Error('Could not reach '+(tool==='gh'?'GitHub':'GitLab')+'. Check your connection and account permissions.')
    } finally {
      s.active--
      dispatch(s)
    }
  }
  api.canWarm=tool=>{
    const s=states.get(tool)
    return Number.isFinite(s?.remaining) && s.remaining>25 && !s.active && !s.queue.length && s.until<=now()
  }
  api.canCheck=tool=>{
    const remaining=states.get(tool)?.remaining
    return !Number.isFinite(remaining) || remaining>25
  }
  return api
}

// Share in-flight reads. One closing frame must not cancel another's request.
export function sharedReads(limit,ttl,now=Date.now) {
  const stored=new Map(),jobs=new Map()
  function read(key,load,{signal,force=false}={}) {
    signal?.throwIfAborted()
    const cached=stored.get(key)
    if (cached && now()-cached.stamp<(force?2000:ttl)) return Promise.resolve(cached.value)
    let job=jobs.get(key)
    if (!job) {
      const controller=new AbortController()
      job={controller,users:0}
      jobs.set(key,job)
      job.promise=Promise.resolve().then(()=>load(controller.signal)).then(value=>{
        if (!controller.signal.aborted && jobs.get(key)===job) {
          stored.delete(key)
          stored.set(key,{stamp:now(),value})
          if (stored.size>limit) stored.delete(stored.keys().next().value)
        }
        return value
      }).catch(error=>{
        controller.abort()
        throw error
      }).finally(()=>{if (jobs.get(key)===job) jobs.delete(key)})
    }
    job.users++
    const release=()=>{
      if (--job.users===0 && jobs.get(key)===job) {
        jobs.delete(key)
        job.controller.abort()
      }
    }
    signal?.addEventListener('abort',release,{once:true})
    return job.promise.finally(()=>{
      signal?.removeEventListener('abort',release)
      if (!signal?.aborted) release()
    })
  }
  function fresh(key) {
    const hit=stored.get(key)
    if (hit && now()-hit.stamp<ttl) return hit.value
  }
  return {read,fresh,get:key=>stored.get(key)?.value,forget:key=>stored.delete(key),
    clear:()=>{
      stored.clear()
      for (const job of jobs.values()) job.controller.abort()
      jobs.clear()
    }}
}
