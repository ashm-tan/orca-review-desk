import test from 'node:test'
import assert from 'node:assert/strict'
import {activityFields,pipelineBatch,registerActivity} from './activity.mjs'
import {register,gitlabWork,github} from './worker.mjs'
import {createApi} from './requests.mjs'
import {batchSize,createInbox,filterInbox,pipelinePages} from './inbox.mjs'

const stamp=n=>'2026-12-20T09:'+String(n).padStart(2,'0')+':00Z'
const url=n=>'https://gitlab.com/company/private/desk/-/merge_requests/'+n
const head='a'.repeat(40)
const mr=(id,count=0)=>({web_url:url(id),sha:head,title:'Confidential review',description:'private-text',
  updated_at:stamp(count),user_notes_count:count,author:{username:'colleague'}})
const conn=nodes=>({nodes,pageInfo:{hasNextPage:false}})
const sample=(username,index)=>({author:{username},createdAt:stamp(index)})
const page=(rows,errors=[])=>({data:{viewer:{login:'reader',id:'gh-23'},
  search:{...conn(rows),issueCount:rows.length}},errors})
const gh=(count,nodes=[],state='SUCCESS')=>({
  url:'https://github.com/company/desk/pull/29',updatedAt:stamp(count),title:'Title',
  comments:{totalCount:count,nodes},commits:{nodes:[{commit:{statusCheckRollup:state?{state}:null}}]}
})
function fixture(state={}) {
  const handlers={},events=[],queries=[]
  const store=state.store ||= {}
  const host={call:async(op,{key,value})=>{
    assert.equal(key,'read-markers-v1')
    if (op==='storage.get') {
      if (state.denyRead) throw Error('unavailable')
      return {value:structuredClone(store[key] ?? null)}
    }
    assert.equal(op,'storage.set')
    if (state.denyWrite) throw Error('unavailable')
    store[key]=structuredClone(value)
    return {ok:true}
  }}
  const execute=async(tool,args)=>{
    const [path,,query]=args
    assert.ok(!args.includes('--method'))
    const reply=data=>({data,remaining:state.remaining ?? 100})
    if (tool==='gh') return reply(page(state.github || []))
    if (path==='user') return reply({username:state.login || 'reader',id:state.account || 12})
    if (path.startsWith('merge_requests?')) return reply(state.rows || [])
    assert.equal(path,'graphql')
    if (!query.includes('DeskPipelines')) return reply({data:{currentUser:{
      todos:conn([]),workItems:conn(state.work || [])
    }}})
    queries.push(query)
    if (state.error) throw Error(state.error)
    if (state.gate) await state.gate
    const rows={}
    for (const [,alias,id] of query.matchAll(/(r\d+):mergeRequest\(iid:"(\d+)"\)/g)) {
      rows[alias]={webUrl:url(id),diffHeadSha:head,headPipeline:{status:'SUCCESS'},...state.ci?.[id]}
    }
    return reply({data:{currentUser:{username:state.as || 'reader'},p0:rows}})
  }
  const api=createApi(execute,{interval:0})
  register({host,panels:{handle:(key,fn)=>handlers[key]=fn,post:(key,value)=>events.push({key,value})}},api)
  const call=(key,input)=>handlers[key](input,{}).then(result=>structuredClone(result))
  return {store,events,queries,
    list:(provider='gitlab',force=false)=>call('reviews',{provider,force}),
    read:item=>call('desk.read',item),
    ci:(stamp,offset=0)=>call('desk.ci',{stamp,offset})}
}

test('first sync is quiet, content never persists, and only the current account can acknowledge its own delta',async()=>{
  const state={rows:[mr(1,6)]}
  let h=fixture(state)
  const first=(await h.list()).items[0]
  assert.equal(first.unread,0)
  assert.equal(first.readAt,Date.parse(stamp(6)))
  assert.deepEqual(Object.keys(h.store),['read-markers-v1'])
  assert.match(JSON.stringify(h.store['read-markers-v1']),/^\[\["[\w-]{22}",6,\d+\]\]$/)
  assert.doesNotMatch(JSON.stringify(h.store),/company|reader|private|colleague|gitlab|Confidential/)
  state.rows=[mr(1,9)]
  h=fixture(state)
  const next=(await h.list()).items[0]
  assert.equal(next.unread,3)
  assert.equal(h.events.find(e=>e.key==='desk.partial').value.items[0].unread,3)
  assert.equal(next.readKey,first.readKey)
  assert.ok((await h.read(first)).stale)
  assert.ok((await h.read({...next,commentCount:999})).stale)
  assert.equal((await h.list()).items[0].unread,3)
  state.account=24
  const other=fixture(state)
  const second=(await other.list()).items[0]
  assert.equal(second.unread,0)
  assert.notEqual(second.readKey,next.readKey)
  assert.ok((await other.read(next)).stale)
  state.account=12
  h=fixture(state)
  assert.equal((await h.list()).items[0].unread,3)
  const result=await h.read(next)
  assert.equal(result.update.unread,0)
  await h.read(next)
  assert.equal(h.events.filter(e=>e.key==='desk.read').length,1)
  assert.equal((await fixture(state).list()).items[0].unread,0)
  state.rows=[mr(1,3)]
  assert.equal((await fixture(state).list()).items[0].unread,0)
  state.rows=[mr(1,4)]
  assert.equal((await fixture(state).list()).items[0].unread,1)
})

test('overflow keeps a stable working set and does not silently clear all unread counts on refresh',async()=>{
  let saved=null
  const host={call:async(op,{value})=>{
    if (op==='storage.get') return {value:saved}
    saved=structuredClone(value)
    return {ok:true}
  }}
  async function sync(count) {
    const activity=registerActivity({host,panels:{handle(){}}})
    const items=Array.from({length:1250},(_,i)=>({provider:'gitlab',url:url(i+1),commentCount:count,updated:stamp(count)}))
    await activity.decorate({login:'reader',items})
    return items
  }
  const rows=await sync(1)
  assert.equal(saved.length,1200)
  assert.equal(saved.at(-1)[0],rows[0].readKey)
  const next=await sync(3)
  assert.equal(next[0].unread,2)
  assert.equal(next.filter(item=>item.unread===2).length,1200)
})

test('an unreadable private store is never overwritten and storage failures leave the inbox usable',async()=>{
  for (const fail of ['denyRead','denyWrite']) {
    const state={rows:[mr(1,7)],[fail]:true,store:{'read-markers-v1':[]}}
    const h=fixture(state)
    const result=await h.list()
    assert.match(result.notice,/this session only/)
    assert.equal(result.items.length,1)
    assert.deepEqual(h.store['read-markers-v1'],[])
  }
})

test('GitLab work item and GitHub comment deltas exclude known automation and the viewer, including across restarts',async()=>{
  const wi={webUrl:'https://gitlab.com/company/desk/-/work_items/11',updatedAt:stamp(1),
    workItemType:{name:'Task'},widgets:[{notes:{count:1,nodes:[]}}]}
  const state={work:[wi],github:[gh(1)]}
  const a=fixture(state)
  await Promise.all([a.list(),a.list('github')])
  wi.updatedAt=stamp(4)
  wi.widgets[0].notes={count:4,nodes:[sample('auto-timer',2),sample('READER',3),sample('other',4)]}
  state.github=[gh(3,[{createdAt:stamp(2),author:{login:'reader'}},{createdAt:stamp(3),author:{login:'dev'}}])]
  const b=fixture(state)
  const [gl,hub]=await Promise.all([b.list(),b.list('github')])
  for (const row of [gl.items[0],hub.items[0]]) {
    assert.equal(row.unread,1)
    assert.equal(row.recent,undefined)
  }
  await Promise.all([b.read(gl.items[0]),b.read(hub.items[0])])
  assert.deepEqual(state.store['read-markers-v1'].map(row=>row[1]).sort(),[3,4])
  wi.updatedAt=stamp(5)
  wi.widgets[0].notes={count:5,nodes:[sample('auto-tt',5)]}
  assert.equal((await fixture(state).list()).items[0].unread,0)
})

test('followed projects use only relevant pages with the same offsets as global reviews',()=>{
  const reviews=Array.from({length:batchSize},()=>({kind:'reviews',repo:'second/App'}))
  const pages=pipelinePages([{kind:'work'},...reviews,{kind:'work'},{kind:'reviews',repo:'First/App'}])
  assert.deepEqual(pages.map(p=>p.offset),[0,batchSize])
  assert.deepEqual(pages.filter(p=>p.projects.has('first/app')).map(p=>p.offset),[batchSize])
  assert.deepEqual(pipelinePages([{kind:'work'}]),[])
})

test('GitLab pipeline reads are deferred, batched once across both views and bound to verified head, account and URL',async()=>{
  const state={rows:Array.from({length:batchSize+2},(_,i)=>mr(i+1)),ci:{
    1:{headPipeline:{status:'FAILED'}},2:{headPipeline:null},3:{diffHeadSha:'b'.repeat(40)},4:{webUrl:url(5)}
  }}
  const h=fixture(state)
  const {stamp}=await h.list()
  assert.equal(h.queries.length,0)
  assert.ok((await h.ci(stamp+1)).stale)
  assert.ok((await h.ci(stamp,1)).stale)
  assert.ok((await h.ci(stamp,-batchSize)).stale)
  assert.equal(h.queries.length,0)
  const [a,b]=await Promise.all([h.ci(stamp),h.ci(stamp)])
  assert.deepEqual(a,b)
  assert.equal(h.queries.length,1)
  assert.equal(a.next,batchSize)
  assert.equal(a.updates.length,batchSize)
  assert.deepEqual(a.updates.slice(0,5).map(item=>item.ci),['failed','none','unknown','unknown','success'])
  assert.equal((h.queries[0].match(/:project\(/g) || []).length,1)
  assert.ok(!h.queries[0].includes('notes('))
  const final=await h.ci(stamp,a.next)
  assert.equal(final.next,null)
  assert.equal(final.updates.length,2)
  await h.ci(stamp)
  assert.equal(h.queries.length,2)
  assert.equal((await h.list()).items[0].ci,'failed')
  const bad=pipelineBatch([{url:'https://gitlab.com/group/"{mutation}/-/merge_requests/2'},
    {url:'https://gitlab.com/group/../../x/-/merge_requests/5'},{url:'https://github.com/a/b/pull/1'}])
  assert.equal(bad.records.length,0)
  assert.doesNotMatch(bad.query,/mutation/)
})

test('late replies cannot overwrite a newer list or resurrect an acknowledged count',async t=>{
  let now=200000
  t.mock.method(Date,'now',()=>now)
  const state={rows:[mr(1,1)]}
  const h=fixture(state)
  const before=await h.list()
  const gate=Promise.withResolvers()
  state.gate=gate.promise
  const work=h.ci(before.stamp)
  await new Promise(resolve=>setImmediate(resolve))
  now+=4000
  state.rows=[mr(1,2)]
  const after=await h.list('gitlab',true)
  gate.resolve()
  assert.ok((await work).stale)
  assert.equal(after.items[0].unread,1)
  const run=h.ci(after.stamp)
  await h.read(after.items[0])
  assert.equal((await run).updates[0].unread,0)
})

test('a recent automatic MR note is discounted without a per-MR request',async()=>{
  const state={rows:[mr(1,2)]}
  await fixture(state).list()
  state.rows=[mr(1,4)]
  state.ci={1:{userNotesCount:4,notes:{nodes:[sample('reader',3),sample('auto-time-tracker',4)]}}}
  const h=fixture(state)
  const data=await h.list()
  assert.equal(data.items[0].unread,2)
  const result=await h.ci(data.stamp)
  assert.equal(result.updates[0].unread,0)
  assert.equal(h.queries.length,1)
  assert.match(h.queries[0],/notes\(last:5,filter:ONLY_COMMENTS\)/)
  assert.equal((await fixture(state).list()).items[0].unread,0)
})

test('a CI quota reserve, mismatched viewer or failed request preserves the successful list',async()=>{
  for (const opts of [{remaining:21},{as:'new-reader'},{error:'limit'}]) {
    const h=fixture({rows:[mr(1,1)],...opts})
    const data=await h.list()
    assert.ok((await h.ci(data.stamp)).error)
    if (opts.remaining) assert.equal(h.queries.length,0)
    assert.equal((await h.list()).items[0].url,url(1))
  }
})

test('GitHub rolls up the last commit in the same request and degrades only denied checks',async()=>{
  assert.equal(activityFields(false,true,gh(1,[],'ERROR')).ci,'failed')
  assert.equal(activityFields(false,true,gh(1,[],'EXPECTED')).ci,'pending')
  assert.equal(activityFields(false,true,gh(1,[],null)).ci,'none')
  assert.equal(activityFields(false,false,gh(1)).ci,undefined)
  const rows=[gh(3),gh(1,[],'PENDING')]
  const response=await github('review',async(_,args)=>{
    assert.match(args[2],/commits\(last:1\).*statusCheckRollup/)
    return page(rows,[{path:['search','nodes',0,'commits','nodes',0,'commit','statusCheckRollup']}])
  })
  assert.deepEqual(response.rows.map(row=>row.ci),['unknown','pending'])
  await assert.rejects(github('review',async()=>page(rows,[{path:['search','nodes',1,'title']}])),/search failed/)
})

test('mention aliases keep issue and MR identity and counts',async()=>{
  const todos=conn([{mrState:'opened',mrUrl:url(2),mrAuthor:{username:'dev'},userNotesCount:4},
    {issueState:'opened',issueUrl:'https://gitlab.com/team/demo/-/issues/5',notes:{count:3}}]
    .map(target=>({target,author:{username:'user'}})))
  const rows=await gitlabWork('mentioned',null,async()=>({data:{currentUser:{todos}}}))
  assert.deepEqual(rows.map(item=>[item.kind,item.commentCount]),[['reviews',4],['work',3]])
  assert.equal(rows[0].author,'dev')
})

test('project, role, search, unread and pipeline filters are composable and summaries are scoped',()=>{
  const base={provider:'gitlab',repo:'org/team/app',kind:'reviews',type:'MR',title:'Deploy',roles:['assigned'],updated:stamp(1)}
  const items=[{...base,ci:'failed',unread:2},{...base,ci:'running'},{...base,ci:'success',unread:3},
    {...base,ci:'pending'},{...base,ci:'manual'},{...base,ci:'unknown'},{...base,ci:'skipped'},
    {...base,repo:'org/other/app',ci:'failed',unread:9},{...base,roles:['created'],ci:'success',unread:3},
    {...base,provider:'github',ci:'success',unread:5}]
  const view=createInbox(true)
  view.project='Org/Team/App'
  view.reviews.role='assigned'
  const apply=()=>filterInbox(items,'gitlab',view)
  assert.deepEqual(apply().activity,{threads:2,unread:5,ci:{failed:1,running:2,success:1,manual:1,other:2}})
  Object.assign(view.reviews,{unread:true,ci:'failed',search:'deploy'})
  assert.deepEqual(apply().items,[items[0]])
  assert.deepEqual(apply().activity,{threads:1,unread:2,ci:{failed:1,success:1}})
  view.project=''
  assert.equal(apply().activity.unread,11)
})
