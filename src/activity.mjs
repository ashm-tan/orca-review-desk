import {createHash} from 'node:crypto'
import {automated} from './work.mjs'
import {sharedReads} from './requests.mjs'
import {batchSize} from './inbox.mjs'

const storageKey='read-markers-v1'
const limit=1200
const storageWarning='Read markers are available for this session only.'

function keyFor(provider,account,url) {
  const canonical=url.replace(/\/-\/(?:issues|epics)\//,'/-/work_items/').toLowerCase()
  return createHash('sha256').update(JSON.stringify([provider,account,canonical])).digest('base64url').slice(0,22)
}

function counter(value) {
  return Number.isSafeInteger(value) && value>=0
}

const ghStates={SUCCESS:'success',FAILURE:'failed',ERROR:'failed',PENDING:'pending',EXPECTED:'pending'}

// Keep a small author/time sample only until the count delta is resolved.
// Do not put comment bodies or additional participant lists in the inbox.
export function activityFields(gl,review,data) {
  const fields={}
  const comments=gl?data.notes || data.widgets?.find(w=>w.notes)?.notes:data.comments
  const count=gl?data.user_notes_count ?? data.userNotesCount ?? comments?.count:comments?.totalCount
  if (counter(count)) fields.commentCount=count
  if (Array.isArray(comments?.nodes)) fields.recent=comments.nodes
  if (review && gl) {
    const sha=data.sha || data.diffHeadSha
    if (sha) fields.headSha=sha
    const status=data.head_pipeline?.status || data.pipeline?.status
    if (status) fields.ci=status.toLowerCase()
  } else if (review) {
    const checks=data.commits?.nodes?.at(-1)?.commit?.statusCheckRollup
    fields.ci=checks===null?'none':ghStates[checks?.state] || 'unknown'
  }
  return fields
}

function refine(item,nodes,login) {
  if (!item.unread || !nodes?.length) return
  const authors=nodes.filter(n=>Date.parse(n?.createdAt)>item.readAt)
    .sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)).slice(0,item.unread)
  for (const note of authors) {
    const name=note.author?.username || note.author?.login
    if (automated(name) || name?.toLowerCase()===login.toLowerCase()) item.unread--
  }
}

function reader(orca) {
  const markers=new Map()
  let startup,writes=Promise.resolve(),unavailable=false,dirty=false
  async function restore() {
    if (!orca.host) return
    try {
      const {value}=await orca.host.call('storage.get',{key:storageKey})
      if (value===null) return
      for (const row of value.slice(-limit)) {
        if (Array.isArray(row) && /^[\w-]{22}$/.test(row[0]) && counter(row[1]) && counter(row[2])) {
          markers.set(row[0],[row[1],row[2]])
        }
      }
    } catch {
      // Never replace a store that could not be read with an empty snapshot.
      unavailable=true
    }
  }
  function save() {
    while (markers.size>limit) markers.delete(markers.keys().next().value)
    if (unavailable) return storageWarning
    if (!orca.host) return
    writes=writes.then(async()=>{
      if (!dirty) return
      dirty=false
      const value=Array.from(markers,([key,[count,time]])=>[key,count,time])
      try {await orca.host.call('storage.set',{key:storageKey,value})}
      catch {dirty=true;return storageWarning}
    })
    return writes
  }
  function mark(item) {
    const key=item.readKey
    item.unread=0
    item.readAt=Math.max(item.readAt || 0,Date.parse(item.updated) || Date.now())
    markers.delete(key)
    markers.set(key,[item.commentCount,item.readAt])
    dirty=true
  }
  function start() {
    return startup??=restore()
  }
  function apply({login,account,items},preview=false) {
    // The list is newest-first. Keep the most recent entries when a single
    // account has more results than the bounded private store can retain.
    for (let i=items.length-1;i>=0;i--) {
      const item=items[i]
      const {recent}=item
      delete item.recent
      if (!counter(item.commentCount)) continue
      const key=keyFor(item.provider,account || login.toLowerCase(),item.url)
      const entry=markers.get(key)
      if (preview && (!entry || item.commentCount<=entry[0])) continue
      item.readKey=key
      item.viewer=login
      if (!entry || item.commentCount<entry[0]) {
        mark(item)
        continue
      }
      if (!preview) {
        markers.delete(key)
        markers.set(key,entry)
      }
      item.readAt=entry[1]
      item.unread=item.commentCount-entry[0]
      if (item.unread) {
        refine(item,recent,login)
        if (!item.unread && !preview) mark(item)
      }
    }
  }
  async function decorate(data,signal) {
    await start()
    signal?.throwIfAborted()
    apply(data)
    return save()
  }
  return {start,preview:data=>apply(data,true),decorate,mark,save}
}

// Every project and IID is from a verified worker snapshot. Group aliases by
// project, bound both query size and result size, and never trust a frame URL.
export function pipelineBatch(items) {
  const groups=new Map(),records=[]
  for (const [index,item] of items.entries()) {
    const m=/^https:\/\/gitlab\.com\/([\w.-]+(?:\/[\w.-]+)+)\/-\/merge_requests\/([1-9]\d*)$/.exec(item.url)
    if (!m || m[1].length>512 || m[2].length>18 || new URL(item.url).href!==item.url) continue
    const path=m[1]
    if (!groups.has(path)) groups.set(path,{alias:'p'+groups.size,requests:[]})
    const {alias,requests}=groups.get(path)
    const tag='r'+index
    const sample=item.unread?' userNotesCount notes(last:5,filter:ONLY_COMMENTS){nodes{createdAt author{username}}}':''
    requests.push(tag+':mergeRequest(iid:"'+m[2]+'"){webUrl diffHeadSha headPipeline{status}'+sample+'}')
    records.push({item,alias,tag})
  }
  const parts=Array.from(groups,([path,{alias,requests}])=>
    alias+':project(fullPath:'+JSON.stringify(path)+'){'+requests.join(' ')+'}')
  return {records,query:'query DeskPipelines{currentUser{username} '+parts.join(' ')+'}'}
}

export function registerActivity(orca,api,snapshotFor,byUrl) {
  const read=reader(orca)
  orca.panels.handle('desk.read',async input=>{
    const item=byUrl(input?.url)
    if (!item?.readKey || item.readKey!==input.readKey || item.commentCount!==input.commentCount ||
        item.updated!==input.updated) return {stale:true}
    const changed=!!item.unread
    if (changed) read.mark(item)
    const update={url:item.url,readKey:item.readKey,commentCount:item.commentCount,readAt:item.readAt,unread:0}
    if (changed) orca.panels.post?.('desk.read',update)
    const warning=await read.save()
    return warning?{update,warning}:{update}
  })
  orca.panels.handle('desk.ci',async(input,{signal})=>{
    const snapshot=snapshotFor('gitlab')
    const offset=input?.offset
    if (!snapshot?.stamp || input.stamp!==snapshot.stamp || !Number.isSafeInteger(offset) ||
        offset<0 || offset%batchSize) return {stale:true}
    snapshot.reviews??=snapshot.items.filter(item=>item.kind==='reviews')
    const items=snapshot.reviews.slice(offset,offset+batchSize)
    if (!items.length) return {updates:[],next:null}
    snapshot.batches??=sharedReads(Math.ceil(snapshot.reviews.length/batchSize),270000)
    try {
      const warning=await snapshot.batches.read(offset,async shared=>{
        const {records,query}=pipelineBatch(items)
        if (api.canCheck?.('glab')===false) throw Error('Background checks paused to conserve the remaining GitLab quota.')
        const reply=records.length?await api('glab',['graphql','-f','query='+query],shared):null
        shared.throwIfAborted()
        if (snapshot!==snapshotFor('gitlab')) return
        if (reply && reply.data?.currentUser?.username!==snapshot.login) throw Error('Refresh the inbox to check pipelines again.')
        for (const item of items) item.ci='unknown'
        for (const {item,alias,tag} of records) {
          const row=reply?.data?.[alias]?.[tag]
          if (row?.webUrl!==item.url || (item.headSha && row.diffHeadSha!==item.headSha)) continue
          if (row.headPipeline?.status) item.ci=row.headPipeline.status.toLowerCase()
          else if (row.headPipeline===null && !reply.errors?.length) item.ci='none'
          if (item.unread && row.userNotesCount===item.commentCount) {
            refine(item,row.notes?.nodes,snapshot.login)
            if (!item.unread) read.mark(item)
          }
        }
        return read.save()
      },{signal})
      if (snapshot!==snapshotFor('gitlab')) return {stale:true}
      const updates=items.map(item=>({url:item.url,ci:item.ci,...(item.readKey?
        {readKey:item.readKey,commentCount:item.commentCount,unread:item.unread,readAt:item.readAt}:{})}))
      const next=offset+items.length<snapshot.reviews.length?offset+items.length:null
      return {updates,next,...(warning?{warning}:{})}
    } catch (error) {return {error:error.message}}
  })
  return {start:read.start,preview:read.preview,decorate:read.decorate}
}
