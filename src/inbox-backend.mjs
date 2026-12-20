import {createInterface} from 'node:readline'
import {decodePayload} from './requests.mjs'

const failure=()=>Error('The GitLab request was interrupted. Refresh and try again.')

// The worker starts at most three CLI calls across all GitLab surfaces.
// Responses can arrive out of order. Keep a cancelled read in its slot until
// the helper returns, so that a late 429 still reaches the shared limiter.
export async function connectInbox(start) {
  const child=start('--inbox')
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})
  const pending=new Map()
  let idle,sequence=0
  function close() {
    if (!send.active) return
    send.active=false
    clearTimeout(idle)
    for (const job of pending.values()) {
      clearTimeout(job.timer)
      job.reject(failure())
    }
    if (pending.size) child.kill()
    pending.clear()
    lines.close()
    child.stdin.end()
  }
  function receive(id,timeout) {
    clearTimeout(idle)
    return new Promise((resolve,reject)=>{
      pending.set(id,{resolve,reject,timer:setTimeout(close,timeout)})
    })
  }
  async function send(tool,args,signal) {
    signal?.throwIfAborted()
    if (!send.active || tool!=='glab' || pending.size>=3) throw failure()
    const id=++sequence
    const line=JSON.stringify([id,args])
    if (Buffer.byteLength(line)>65536) throw failure()
    const reply=receive(id,35000)
    child.stdin.write(line+'\n')
    const {error,headers,data,failed}=await reply
    if (error==='size') throw Error('The GitLab response exceeded 24 MiB.')
    if (error==='timeout') throw Error('The GitLab request timed out. Refresh and try again.')
    if (error || typeof headers!=='string' || typeof failed!=='boolean') throw failure()
    return decodePayload(headers,data,failed)
  }
  send.active=true
  send.close=close
  child.on('error',close)
  child.stdin.on('error',close)
  lines.on('close',close)
  lines.on('error',close)
  lines.on('line',line=>{
    let answer
    try {answer=JSON.parse(line)} catch {return close()}
    const job=pending.get(answer?.id)
    if (!job) return close()
    clearTimeout(job.timer)
    pending.delete(answer.id)
    job.resolve(answer)
    if (!pending.size) {
      idle=setTimeout(close,90000)
      idle.unref()
    }
  })
  const hello=await receive(0,5000)
  if (hello.inbox!==1) {close();throw failure()}
  return send
}

// One startup per worker. Choose the direct CLI fallback before any read is
// dispatched. Never replay a request when a running helper fails.
export function inboxReader(start) {
  let transport,opening,retryAt=0
  const open=async()=>{
    if (transport?.active) return transport
    if (Date.now()<retryAt) return
    opening??=connectInbox(start).then(value=>transport=value).catch(()=>{
      retryAt=Date.now()+60000
      console.warn('Review Desk inbox helper unavailable. Using direct GitLab reads.')
    }).finally(()=>{opening=null})
    return opening
  }
  open.close=()=>{transport?.close();opening?.then(value=>value?.close())}
  return open
}
