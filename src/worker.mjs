import { automated, registerWork } from './work.mjs'
import { registerNavigation } from './navigation.mjs'
import { activityFields, registerActivity } from './activity.mjs'
import { createApi, decodeResponse, sharedReads } from './requests.mjs'
import { registerGitlab } from './gitlab.mjs'
import {spawn} from 'node:child_process'
import { inboxReader } from './inbox-backend.mjs'
import { reviewBlock } from './inbox.mjs'
import queries from './inbox-queries.json' with {type:'json'}
import {executeTool,runtimeFor,registerEnvironment} from './runtime.mjs'
import {registerAssistant} from './assistant.mjs'
import {registerBrowser} from './browser.mjs'
import {decodePlan} from './terraform.mjs'

// Only the host's own settings and installation paths can select a CLI.
export async function execute(runtime,tool,args,signal) {
  const command=(await runtime.get())[tool]
  signal?.throwIfAborted()
  if (!command) throw Error(tool+' was not found. Open Setup to check the CLI environment.')
  const host = tool === 'gh' ? 'github.com' : 'gitlab.com'
  const trace=tool==='glab' && args.length===1 && /^projects\/[^/]+\/jobs\/[1-9]\d*\/trace$/.test(args[0])
  try {
    const {stdout} = await executeTool(command,['api','--hostname',host,'--include',...args], {
      timeout:35000,maxBuffer:(trace?8:24)*1024*1024,signal
    })
    return trace?decodePlan(stdout):decodeResponse(stdout)
  } catch (error) {
    if (['EACCES','ENOENT','EPERM'].includes(error.code)) throw Error('Could not start '+tool+'. Check Setup.')
    if (error.killed) throw Error('Request timed out. Retry refresh.')
    if (signal?.aborted) throw signal.reason
    if (error.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
      throw Error(trace?'This job log exceeds 8 MiB. Open the job on GitLab.':'This provider response exceeds 24 MiB.')
    if (trace) return decodePlan(error.stdout,error.stderr,true)
    const response=decodeResponse(error.stdout,error.stderr,true)
    // gh exits nonzero even for a field-level GraphQL denial. Only the
    // inbox query validates partial results and can discard a denied check.
    if (tool==='gh' && args[0]==='graphql' && response.status===200 && response.data?.data?.search &&
        response.data?.errors?.length) response.failed=false
    return response
  }
}

function card(provider, role, data) {
  const gl = provider === 'gitlab'
  const url = data.web_url || data.webUrl || data.url
  const match = (gl ? /^https:\/\/gitlab\.com\/(.+)\/-\/(merge_requests|work_items|issues|epics)\/(\d+)$/ :
    /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(pull|issues)\/(\d+)$/).exec(url)
  if (!match || new URL(url).hostname !== (gl ? 'gitlab.com' : 'github.com')) throw Error('Unexpected item URL.')
  const [,repo,path,number] = match
  const review = path==='merge_requests' || path==='pull'
  const kind = review ? 'reviews' : 'work'
  const type = review ? (gl?'MR':'PR') : data.workItemType?.name || 'Issue'
  const block=review?reviewBlock(gl,data):''
  const widgets = data.widgets || []
  const labels = data.labels?.nodes || widgets.find(w=>w.labels)?.labels.nodes || []
  const status = widgets.find(w=>w.status)?.status.name ||
    labels.map(l=>l.title || l.name).find(l=>/^status::/i.test(l))?.slice(8) || ''
  return {provider, kind, type, url, repo, ref:(gl && review?'!':'#')+number, status,
    ...activityFields(gl,review,data),
    ...(!gl && review ? {source:data.headRefName || '',target:data.baseRefName || '',decision:data.reviewDecision || '',
      ...(data.headRefOid?{headSha:data.headRefOid}:{})}:{}),
    title:data.title, author:(gl?data.author?.username:data.author?.login) || 'unknown',
    updated:data.updated_at || data.updatedAt, roles:[role],
    draft:Boolean(gl?data.draft || data.work_in_progress:data.isDraft), block,blocked:!!block}
}

function getLane(c,roles) {
  if (c.kind==='reviews') return c.draft?'draft':c.blocked?'blocked':roles.includes('review')?'review':'open'
  if (/block|阻塞/i.test(c.status)) return 'blocked'
  if (/review|test|验收|评审/i.test(c.status)) return 'checking'
  if (/in progress|doing|developing|进行中/i.test(c.status)) return 'open'
  return 'todo'
}

export function combine(cards) {
  const grouped = new Map()
  for (const c of cards) {
    const key = [c.provider,c.repo,c.kind,c.ref].join(':')
    const old = grouped.get(key)
    const roles = [...new Set([...(old?.roles || []),...c.roles])]
    const latest = old && Date.parse(old.updated)>=Date.parse(c.updated) ? old : c
    const item = {...latest,roles,status:old?.status || c.status}
    if (old && Date.parse(old.updated)===Date.parse(c.updated)) {
      if (!item.block && c.block) Object.assign(item,{block:c.block,blocked:true})
      for (const field of ['ci','headSha','commentCount','recent']) {
        if (item[field]==null && c[field]!=null) item[field]=c[field]
      }
    }
    const mention = old?.mentionAt && (!c.mentionAt || old.mentionAt>=c.mentionAt) ? old : c
    if (mention.mentionAt) Object.assign(item,{mentionAt:mention.mentionAt,mentionBy:mention.mentionBy,mentionUrl:mention.mentionUrl})
    grouped.set(key,{...item,lane:getLane(item,roles)})
  }
  return [...grouped.values()].sort((a,b)=>Date.parse(b.updated)-Date.parse(a.updated))
}

export async function gitlabWork(role,login,read) {
  const mentions = role==='mentioned'
  const query=queries[role]
  const rows = []
  let cursor
  do {
    const args = ['graphql','-f','query='+query]
    if (!mentions) args.push('-f','login='+login)
    if (cursor) args.push('-f','cursor='+cursor)
    const response = await read('glab',args)
    const connection = response.data?.currentUser?.[mentions?'todos':'workItems']
    if (!connection || response.errors?.length) throw Error('GitLab work item query failed.')
    for (const node of connection.nodes) {
      if (!mentions) {
        rows.push(card('gitlab',role,node))
        continue
      }
      const sender = node.author?.username
      const raw=node.target
      if (!raw || !sender || automated(sender)) continue
      const target={...raw,state:raw.state || raw.issueState || raw.mrState,webUrl:raw.webUrl || raw.issueUrl || raw.mrUrl,
        author:raw.author || raw.issueAuthor || raw.mrAuthor}
      if (target.state!=='opened') continue
      const item = card('gitlab',role,target)
      const note = /#note_\d+$/.exec(node.targetUrl)?.[0] || ''
      rows.push({...item,mentionAt:node.createdAt,mentionBy:sender,mentionUrl:item.url+note})
    }
    cursor = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null
  } while(cursor)
  return rows
}

export async function gitlab(role, id, read, onRows) {
  const filter = {assigned:'assignee_id',review:'reviewer_id',created:'author_id'}[role]
  const results = []
  for (let page=1; ;page++) {
    const rows = await read('glab',['merge_requests?scope=all&state=opened&'+filter+'='+id+'&order_by=created_at&sort=asc&per_page=100&page='+page])
    if (!Array.isArray(rows)) throw Error('Invalid GitLab response.')
    const cards=rows.map(row=>card('gitlab',role,row))
    if (cards.length) onRows?.(cards,rows)
    results.push(...cards)
    if (rows.length<100) return results
  }
}

const fields='url title updatedAt author{login} comments(last:5){totalCount nodes{createdAt author{login}}}'
const query = 'query($q:String!, $cursor:String){viewer{id login} search(query:$q,type:ISSUE,first:100,after:$cursor){'+
  'issueCount pageInfo{hasNextPage endCursor} nodes{... on Issue{'+fields+' labels(first:20){nodes{name}}} '+
  '... on PullRequest{'+fields+' isDraft mergeable reviewDecision headRefName baseRefName headRefOid '+
  'commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}}}'
export async function github(role, read) {
  const base = 'is:open '+{assigned:'assignee:@me',created:'author:@me',mentioned:'mentions:@me',review:'is:pr review-requested:@me'}[role]
  const iso = sec => new Date(sec*1000).toISOString().replace('.000Z','Z')
  let login,account
  async function collect(from,to,range='') {
    const results = []
    let cursor
    do {
      const args = ['graphql','-f','query='+query,'-f','q='+base+range]
      if (cursor) args.push('-f','cursor='+cursor)
      const response = await read('gh',args)
      const search = response.data?.search
      if (!search) throw Error('GitHub search failed. Check repository access.')
      for (const error of response.errors || []) {
        const path=error.path
        if (!Array.isArray(path) || path[0]!=='search' || path[1]!=='nodes' ||
            !Number.isSafeInteger(path[2]) || !search.nodes[path[2]] || !path.includes('statusCheckRollup')) {
          throw Error('GitHub search failed. Check repository access.')
        }
        search.nodes[path[2]].commits=null
      }
      const viewer=response.data.viewer
      if (login && (login!==viewer.login || account!==viewer.id)) throw Error('GitHub account changed. Refresh again.')
      login=viewer.login
      account=viewer.id
      // GitHub search exposes at most 1,000 matches per query.
      if (search.issueCount>1000) {
        if (from>=to) throw Error('Too many pull requests created in the same second.')
        const middle = Math.floor((from+to)/2)
        const part = (a,b)=>collect(a,b,' created:'+iso(a)+'..'+iso(b))
        return [...await part(from,middle),...await part(middle+1,to)]
      }
      results.push(...search.nodes.map(row=>card('github',role,row)))
      cursor = search.pageInfo.hasNextPage ? search.pageInfo.endCursor : null
      if (!cursor && results.length<search.issueCount) throw Error('Incomplete GitHub results. Retry refresh.')
    } while (cursor)
    return results
  }
  const rows = await collect(0,Math.ceil(Date.now()/1000)+86400)
  return {login,account,rows}
}


export async function load(provider,read,progress={}) {
  if (provider==='gitlab') {
    // Mentions use currentUser directly and can start before the account lookup.
    const account=read('glab',['user']).then(user=>{
      if (!Number.isSafeInteger(user.id) || !user.username) throw Error('Missing GitLab account.')
      progress.account?.(user.username,user.id)
      return user
    })
    // Let the first MR page reach the editor before long work/mention scans.
    const reviews=['assigned','review','created'].map(role=>account.then(user=>gitlab(role,user.id,read,progress.reviews)))
    const work=['assigned','created'].map(role=>account.then(user=>gitlabWork(role,user.username,read)))
    const roles=Promise.all(reviews).then(sets=>{
      progress.roles?.(sets)
      return sets.flat()
    })
    const sets=await Promise.all([...work,gitlabWork('mentioned',null,read),roles])
    const user=await account
    return {login:user.username,account:user.id,items:combine(sets.flat())}
  }
  const sets = await Promise.all(['assigned','review','created','mentioned'].map(role=>github(role,read)))
  if (sets.some(s=>s.login!==sets[0].login || s.account!==sets[0].account)) throw Error('GitHub account changed. Refresh again.')
  return {login:sets[0].login,account:sets[0].account,items:combine(sets.flatMap(s=>s.rows))}
}

export default function activate(orca) {
  const runtime=runtimeFor(orca)
  let reader
  const inbox=async()=>{
    const tools=await runtime.get()
    if (!tools.helper) return
    const {helper,glab}=tools
    reader??=inboxReader(mode=>spawn(helper.exe,[...helper.prefix,mode,glab.file],{
      shell:false,windowsHide:true,cwd:helper.cwd,stdio:['pipe','pipe','ignore']
    }))
    return reader()
  }
  const api=createApi((...args)=>execute(runtime,...args))
  const clear=register(orca,api,inbox,runtime)
  const reset=()=>{
    runtime.clear()
    reader?.close()
    reader=null
    clear()
    orca.panels.post?.('desk.environmentChanged',{})
  }
  orca.settings?.onDidChange?.(({key})=>{if (!['showSetup','agent','browser'].includes(key)) reset()})
  runtime.reset=reset
}
export function register(orca,api,inbox,runtime) {
  const lists=sharedReads(2,270000)
  let partial
  const snapshotFor=provider=>lists.get(provider) || (provider==='gitlab'?partial:null)
  const byUrl=url=>typeof url==='string' && snapshotFor(url.startsWith('https://github.com/')?'github':'gitlab')?.index.get(url)
  const preview=item=>{
    const saved=snapshotFor('gitlab')?.previews?.get(item.url)
    return saved?.updated===item.updated?saved:undefined
  }
  const reviews=new Map()
  const clearAssistant=registerAssistant(orca,byUrl,reviews,runtime)
  const clearBrowser=registerBrowser(orca,runtime)
  const clearReviews=registerGitlab(orca,byUrl,api,{inbox,preview,reviews})
  const clearWork=registerWork(orca,byUrl,api)
  const clearScope=registerNavigation(orca,byUrl,undefined,runtime)
  const activity=registerActivity(orca,api,snapshotFor,byUrl)
  const environment=runtime && registerEnvironment(orca,runtime,api,snapshotFor)
  let generation=0
  orca.panels.handle('reviews',async (input,{signal})=>{
    const started=generation
    const {provider,offset=0,stamp,force}=input
    if (!['gitlab','github'].includes(provider) || !Number.isSafeInteger(offset) || offset<0) throw Error('Invalid request')
    let snapshot=lists.get(provider)
    if (offset && (!snapshot || stamp!==snapshot.stamp)) return {error:'The inbox changed. Refresh to load the latest items.'}
    let error
    if (!offset) {
      try {
        snapshot=await lists.read(provider,async shared=>{
          activity.start()
          const transport=provider==='gitlab'?await inbox?.():undefined
          const previews=new Map()
          let login,viewerId,bytes=0,early
          const account=(name,id)=>{
            shared.throwIfAborted()
            login=name
            viewerId=id
            const previous=lists.get(provider)
            if (previous && (previous.login!==name || previous.account!==id)) {
              lists.forget(provider)
              clearReviews()
              clearWork()
            }
          }
          const publish=cards=>{
            shared.throwIfAborted()
            if (lists.get(provider) || !cards.length) return
            const items=combine(cards).slice(0,100)
            activity.preview({login,account:viewerId,items})
            const event={login,items}
            if (Buffer.byteLength(JSON.stringify(event))>=245760) return
            early??={index:new Map(),previews}
            for (const item of items) early.index.set(item.url,item)
            partial=early
            orca.panels.post?.('desk.partial',event)
          }
          const reviews=(cards,rows)=>{
            shared.throwIfAborted()
            // Reuse descriptions already returned by the list endpoint. They
            // stay in the worker until a user opens one specific MR.
            for (const [i,item] of cards.entries()) {
              const row=rows[i]
              if (typeof row.description!=='string' || row.description.length>60000 ||
                  previews.get(item.url)?.updated>=item.updated) continue
              const size=Buffer.byteLength(row.description)
              if (bytes+size>2_000_000 || previews.size>=500) continue
              bytes+=size
              previews.set(item.url,{updated:item.updated,description:row.description,comments:row.user_notes_count})
            }
            if (!early) publish(cards)
          }
          const roles=sets=>{
            if (!lists.get(provider) && sets.reduce((n,rows)=>n+rows.length,0)>(early?.index.size || 0)) {
              publish(sets.flat())
            }
          }
          try {
            const data=await load(provider,(tool,args)=>api(tool,args,shared,transport),{account,reviews,roles})
            account(data.login,data.account)
            const notice=await activity.decorate(data,shared)
            shared.throwIfAborted()
            return {...data,notice,previews,index:new Map(data.items.map(item=>[item.url,item])),stamp:Date.now()}
          } finally {
            if (early && partial===early) partial=null
          }
        },{signal,force})
        if (generation===started) environment?.record(provider)
      } catch (e) {
        if (generation!==started) return {reset:true,error:'CLI environment changed. Refresh the inbox.'}
        if (!signal?.aborted) environment?.record(provider,e.message)
        const previous=snapshot
        snapshot=lists.get(provider)
        if (!snapshot) return {error:e.message,reset:!!previous}
        error=e.message
      }
    }
    if (generation!==started) return {reset:true,error:'CLI environment changed. Refresh the inbox.'}
    const {login,items}=snapshot
    return {login,stamp:snapshot.stamp,total:items.length,items:items.slice(offset,offset+100),
      ...(error?{warning:error}:{}),...(snapshot.notice?{notice:snapshot.notice}:{})}
  })
  return ()=>{
    generation++
    environment?.clear()
    partial=null
    lists.clear()
    clearScope()
    clearAssistant()
    clearBrowser()
    clearReviews()
    clearWork()
  }
}
