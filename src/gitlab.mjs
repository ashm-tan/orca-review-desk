import { sharedReads } from './requests.mjs'
import { automated } from './work.mjs'
import { randomUUID } from 'node:crypto'
import {registerReports} from './pipelines.mjs'
function endpoint(url) {
  const m = /^https:\/\/gitlab\.com\/([a-z\d_.-]+(?:\/[a-z\d_.-]+)+)\/-\/merge_requests\/([1-9]\d*)$/i.exec(url)
  if (!m || new URL(url).href!==url || m[1].split('/').some(p=>p==='.'||p==='..')) throw Error('Invalid GitLab MR.')
  return 'projects/'+encodeURIComponent(m[1])+'/merge_requests/'+m[2]
}

function compact(text,limit=60000) {
  const value = String(text || '')
  return value.length>limit ? value.slice(0,limit)+'\n… (Preview truncated. Read the full text on GitLab.)' : value
}

function summary(mr, approvals) {
  const sha = mr.sha || ''
  const pipeline=mr.head_pipeline || mr.pipeline
  const ready = mr.state==='opened' && !mr.draft && !mr.work_in_progress &&
    /^[0-9a-f]{40,64}$/.test(sha) && mr.diff_refs?.head_sha===sha
  const approved = approvals?.user_has_approved===true
  const canApprove = ready && approvals?.user_can_approve===true && !approved
  const canMerge = ready && mr.user?.can_merge===true && mr.detailed_merge_status==='mergeable' &&
    !mr.has_conflicts && approvals?.approved!==false && !(approvals?.approvals_left>0)
  return {
    title:mr.title, author:mr.author?.username, authorName:mr.author?.name, created:mr.created_at, updated:mr.updated_at,
    source:mr.source_branch, target:mr.target_branch,
    assignees:(mr.assignees || []).map(a=>a.username).filter(Boolean),
    reviewers:(mr.reviewers || []).map(r=>r.username).filter(Boolean),
    labels:mr.labels || [], milestone:mr.milestone?.title || '',
    description:compact(mr.description), state:mr.state, sha, status:mr.detailed_merge_status,
    ready, approved, canApprove, canMerge, approvalsKnown:!!approvals,
    approvers:(approvals?.approved_by||[]).map(a=>a.user?.username).filter(Boolean),
    left:approvals?.approvals_left ?? null, approvalBlocked:approvals?.approved===false,
    pipeline:pipeline?.status, pipelineId:pipeline?.id, pipelineSha:pipeline?.sha, conflicts:mr.has_conflicts===true,
    comments:mr.user_notes_count, changes:mr.changes_count, draft:mr.draft || mr.work_in_progress || false
  }
}

function threads(rows) {
  const groups = []
  let remaining = 140000
  for (const thread of rows) {
    const notes = []
    for (const n of thread.notes || []) {
      if (n.system || automated(n.author?.username)) continue
      if (remaining<500 || notes.length>=100) throw Error('This page has too many comments. Open GitLab to read the full discussion.')
      const body = compact(n.body,Math.min(15000,remaining))
      remaining -= body.length
      const pos = n.position
      notes.push({id:n.id,author:n.author?.username,authorName:n.author?.name,body,created:n.created_at,
        resolved:n.resolvable ? !!n.resolved : null,path:pos?.new_path || pos?.old_path,line:pos?.new_line || pos?.old_line})
    }
    if (notes.length) groups.push(notes)
  }
  return groups
}

function version(mr) {
  return [mr.sha,mr.diff_refs?.head_sha,mr.diff_refs?.base_sha,mr.diff_refs?.start_sha,mr.target_branch,mr.source_branch].join(':')
}

export function registerGitlab(orca, lookup, api, {inbox,preview,reviews=new Map()}={}) {
  const tickets = new Map()
  const cache=sharedReads(20,20000)
  let nextWarm=0,accountVersion=0
  function evict(url) {
    const entry=reviews.get(url)
    if (!entry) return
    entry.disposed=true
    entry.pending.abort(Error('The review or account changed. Refresh the inbox.'))
    for (const [key,ticket] of tickets) if (ticket.entry===entry) tickets.delete(key)
    reviews.delete(url)
  }
  function register(name,fn) {
    orca.panels.handle('mr.'+name,async(input,{signal})=>{
      try {
        const account=accountVersion
        const item = lookup(input?.url)
        if (!item || item.kind!=='reviews' || item.provider!=='gitlab')
          return {stale:!item,error:'This merge request is no longer in the inbox. Go back and refresh.'}
        const base = endpoint(item.url)
        const entry=reviews.get(item.url)
        const key=JSON.stringify([base,name,item.updated,input.page,name==='discussions'?entry?.updated || item.updated:null])
        if (name==='detail' && input.preview && !input.force && !cache.fresh(key)) {
          const saved=preview?.(item)
          if (saved) return JSON.parse(JSON.stringify({preview:saved}))
        }
        const warm=name==='discussions' && input.warm===true
        if (warm) {
          if (input.page!==1 || input.force || !(entry?.comments>0) || cache.fresh(key) ||
              Date.now()<nextWarm || !api.canWarm?.('glab')) return {warmed:false}
          nextWarm=Date.now()+30000
        }
        const invoke=async signal=>{
          const reader=name==='detail' || name==='discussions'?await inbox?.():undefined
          const get=(suffix,transport=reader,requestSignal=signal)=>api('glab',[base+suffix],requestSignal,transport)
          const read=async()=>{
            const [mr,approvals]=await Promise.all([get(''),get('/approvals').catch(()=>null)])
            if (mr.web_url!==item.url) throw Error('The merge request URL changed. Refresh the inbox.')
            return {mr,info:summary(mr,approvals)}
          }
          return fn({input,get,read,base,signal,entry:reviews.get(item.url)})
        }
        // Cache compact read models only. Permission and revision checks always
        // go to GitLab, including checks on both sides of the confirmation.
        const response=name==='detail' || name==='discussions' ?
          await cache.read(key,invoke,{signal,force:input.force}):
          await invoke(signal)
        if (account!==accountVersion && (name==='detail' || name==='discussions')) {
          throw Error('The active account changed. Refresh the inbox.')
        }
        if (warm) return {warmed:true}
        if (name==='detail') {
          const {revision}=response
          const entry=reviews.get(item.url)
          if (entry?.revision!==revision) {
            evict(item.url)
            if (reviews.size>=8) evict(reviews.keys().next().value)
            reviews.set(item.url,{revision,pending:new AbortController()})
          }
          const current=reviews.get(item.url)
          if (current.pipelineId!==response.info.pipelineId || current.pipelineSha!==response.info.pipelineSha) {
            current.reports=null
            current.failedJob=false
          }
          current.sha=response.info.sha
          current.pipelineId=response.info.pipelineId
          current.pipelineSha=response.info.pipelineSha
          current.pipeline=response.info.pipeline
          current.comments=response.info.comments
          current.updated=response.info.updated || item.updated
        }
        // Orca rejects optional fields that contain undefined, even nested ones.
        return JSON.parse(JSON.stringify(response))
      } catch(error) {
        return {error:error.message}
      }
    })
  }

  register('detail',async({read})=>{
    const {mr,info}=await read()
    return {info,revision:version(mr)}
  })

  register('discussions',async({input,get})=>{
    const {page} = input
    if (!Number.isSafeInteger(page) || page<1) throw Error('Invalid page.')
    const rows = await get('/discussions?per_page=20&page='+page)
    return {threads:threads(rows),more:rows.length===20}
  })

  function check(entry,input) {
    if (!entry || entry.disposed || entry.revision!==input.revision) throw Error('This revision changed. Refresh the merge request.')
  }
  const clearReports=registerReports(register,api,check)

  async function verify({input,entry,read}) {
    check(entry,input)
    const {mr,info}=await read()
    check(entry,input)
    if (version(mr)!==entry.revision || info.sha!==input.sha) throw Error('The commit or target branch changed. Review the diff again.')
    if (input.action==='approve' && info.canApprove || input.action==='merge' && info.canMerge) return info
    throw Error('Permissions or merge request status changed. Refresh to check again.')
  }
  register('prepare',async ctx=>{
    const info=await verify(ctx)
    const {url,action,revision,sha}=ctx.input
    for (const [id,t] of tickets) if (t.expires<=Date.now() || t.url===url) tickets.delete(id)
    const token=randomUUID()
    tickets.set(token,{url,action,revision,sha,entry:ctx.entry,expires:Date.now()+60000})
    return {token,info}
  })
  register('confirm',async ctx=>{
    const {input,base,signal}=ctx
    const ticket=tickets.get(input.token)
    tickets.delete(input.token)
    if (!ticket || ticket.entry!==ctx.entry || ticket.expires<=Date.now() ||
        ['url','action','revision','sha'].some(k=>ticket[k]!==input[k]))
      throw Error('This confirmation expired or is invalid. Start the action again.')
    await verify(ctx)
    if (ticket.expires<=Date.now()) throw Error('This confirmation expired. Start the action again.')
    const pending=ctx.entry.pending.signal
    const request=signal?AbortSignal.any([signal,pending]):pending
    request.throwIfAborted()
    cache.clear()
    const merge = ticket.action==='merge'
    try {
      const result=await api('glab',[base+(merge?'/merge':'/approve'),'--method',merge?'PUT':'POST','--raw-field','sha='+ticket.sha],request)
      if (merge && result.state!=='merged') return {message:'GitLab received the request. Refresh to verify the merge status.'}
      return {message:merge?'Merged':'Approved'}
    } catch(error) {
      throw Error(error.message+' Check the result on GitLab before retrying. This action will not retry automatically.')
    } finally {cache.clear()}
  })
  return ()=>{
    accountVersion++
    clearReports()
    nextWarm=0
    cache.clear()
    for (const url of reviews.keys()) evict(url)
    tickets.clear()
  }
}
