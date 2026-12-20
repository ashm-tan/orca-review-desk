import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {connectInbox,inboxReader} from './inbox-backend.mjs'
import {createApi,decodeResponse} from './requests.mjs'
import {register} from './worker.mjs'

const url='https://gitlab.com/example/app/-/merge_requests/7'
const sha='a'.repeat(40)
const updated='2026-12-07T12:00:00Z'
const row={web_url:url,title:'A review',description:'**private** preview',updated_at:updated,
  author:{username:'dev'},state:'opened',sha,diff_refs:{head_sha:sha},user_notes_count:3}
const empty={pageInfo:{},nodes:[]}
const notes=[{notes:[{system:true},{author:{username:'auto-timer'}},
  {body:'human',author:{username:'dev'},id:1}]}]

function harness(options={}) {
  const handlers={},events=[],paths=[]
  const execute=async (tool,args)=>{
    const [path]=args
    paths.push(path)
    assert.equal(tool,'glab')
    assert.ok(!args.includes('--method'))
    const reply=data=>({data,remaining:options.remaining??100})
    if (path==='user') return reply({id:11,username:options.login||'me'})
    if (path==='graphql') {
      if (args[2].includes('todos(')) await options.mentions
      return reply({data:{currentUser:{todos:empty,workItems:empty}}})
    }
    if (path.startsWith('merge_requests?')) {
      if (options.fail) throw Error('list failed')
      return reply(path.includes('author_id')?[]:[options.row||row])
    }
    if (path.endsWith('/approvals')) return reply({user_can_approve:true})
    if (path.includes('/discussions?')) {
      await options.discussion
      if (options.limited) return {failed:true,limited:true,retryAt:Date.now()+30000}
      return reply(notes)
    }
    assert.equal(path,'projects/example%2Fapp/merge_requests/7')
    return reply({...row,description:'Fresh description',...options.live})
  }
  const api=createApi(execute,{interval:0})
  register({panels:{handle:(key,fn)=>{handlers[key]=fn},post:(key,q)=>{
    events.push({key,q})
    options.onPage?.(q)
  }}},api)
  return {paths,events,list:(q={})=>handlers.reviews({provider:'gitlab',...q},{}),
    read:(name,q={})=>handlers['mr.'+name]({url,...q},{})}
}
test('first page is usable while mentions are pending, with no bodies or actionable revision in the list',async()=>{
  const wait=Promise.withResolvers(),page=Promise.withResolvers()
  const h=harness({mentions:wait.promise,onPage:page.resolve})
  const first=h.list(),second=h.list()
  const partial=await page.promise
  assert.equal(partial.items[0].url,url)
  assert.equal('description' in partial.items[0],false)
  const fast=await h.read('detail',{preview:true})
  assert.equal(fast.preview.description,row.description)
  assert.equal(fast.revision,undefined)
  assert.equal(fast.info,undefined)
  assert.ok((await h.read('prepare',{action:'approve',sha})).error)
  assert.ok(!h.paths.some(p=>p.startsWith('projects/')))
  wait.resolve()
  const a=await first
  assert.deepEqual(await second,a)
  assert.equal(h.paths.length,7)
  assert.deepEqual(a.items[0].roles,['assigned','review'])
  assert.ok(!JSON.stringify(a).includes(row.description))
  const fresh=await h.read('detail')
  assert.equal(fresh.info.description,'Fresh description')
  assert.equal(fresh.info.canApprove,true)
  assert.deepEqual(await h.read('detail',{preview:true}),fresh)
  assert.equal(h.paths.length,9)
})
test('force and oversized or missing previews use the checked detail response',async()=>{
  for (const description of [null,'x'.repeat(60001),row.description]) {
    const h=harness({row:{...row,description}})
    await h.list()
    const result=await h.read('detail',{preview:true,force:description===row.description})
    assert.equal(result.info.description,'Fresh description')
  }
})
test('only an idle account with spare quota can warm the current MR, sharing the click in flight',async()=>{
  const gate=Promise.withResolvers()
  const h=harness({discussion:gate.promise})
  await h.list()
  const input={page:1,warm:true}
  assert.equal((await h.read('discussions',input)).warmed,false)
  await h.read('detail')
  const warm=h.read('discussions',input)
  const click=h.read('discussions',{page:1})
  gate.resolve()
  assert.deepEqual(await warm,{warmed:true})
  const data=await click
  assert.equal(data.threads.length,1)
  assert.deepEqual(data.threads[0].map(note=>note.body),['human'])
  assert.deepEqual(await h.read('discussions',{page:1}),data)
  assert.deepEqual(await h.read('discussions',input),{warmed:false})
  assert.equal(h.paths.filter(p=>p.includes('discussions')).length,1)
})
test('no speculative traffic without quota, without comments, on later pages, or on forced requests',async()=>{
  for (const options of [{remaining:4},{remaining:NaN},{live:{user_notes_count:0}},{page:2},{force:true}]) {
    const h=harness(options)
    await h.list()
    await h.read('detail')
    assert.equal((await h.read('discussions',{page:options.page||1,force:!!options.force,warm:true})).warmed,false)
    assert.equal(h.paths.filter(p=>p.includes('discussions')).length,0)
  }
})
test('a warm response that hits rate limits pauses explicit clicks without a retry',async()=>{
  const h=harness({limited:true})
  await h.list()
  await h.read('detail')
  assert.match((await h.read('discussions',{page:1,warm:true})).error,/rate limit/)
  assert.match((await h.read('discussions',{page:1})).error,/rate limit/)
  assert.equal(h.paths.filter(p=>p.includes('discussions')).length,1)
})
test('an account change drops previous previews even if the next refresh fails',async t=>{
  let time=100000
  t.mock.method(Date,'now',()=>time)
  const options={login:'one'}
  const h=harness(options)
  await h.list()
  assert.ok((await h.read('detail',{preview:true})).preview)
  time+=4000
  options.login='two'
  options.fail=true
  const result=await h.list({force:true})
  assert.ok(result.reset)
  assert.equal(result.items,undefined)
  assert.ok((await h.read('detail',{preview:true})).stale)
})
test('a selected MR takes the next slot before background pages, without increasing concurrency',async()=>{
  const gate=Promise.withResolvers(),calls=[]
  const api=createApi(async(_,args)=>{
    calls.push(args[0])
    await gate.promise
    return decodeResponse('HTTP/2 200\r\nRatelimit-Remaining: 300\r\n\r\n[]')
  },{interval:0,concurrency:1})
  const active=api('glab',['user'])
  const background=api('glab',['graphql'])
  const selected=api('glab',['projects/example'])
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(calls,['user'])
  assert.equal(api.canWarm('glab'),false)
  gate.resolve()
  await Promise.all([active,background,selected])
  assert.deepEqual(calls,['user','projects/example','graphql'])
  assert.ok(api.canWarm('glab'))
})

function pipe() {
  const child=new EventEmitter()
  child.stdout=new PassThrough()
  child.stdin=new PassThrough()
  child.kill=()=>child.stdout.end()
  child.stdin.on('end',()=>child.stdout.end())
  child.answer=value=>child.stdout.write(JSON.stringify(value)+'\n')
  queueMicrotask(()=>child.answer({id:0,inbox:1}))
  return child
}
test('concurrent reads use one helper and match out-of-order replies by ID',async t=>{
  let child,starts=0
  const open=inboxReader(mode=>{
    assert.equal(mode,'--inbox')
    starts++
    child=pipe()
    return child
  })
  const [a,b]=await Promise.all([open(),open()])
  t.after(a.close)
  assert.equal(starts,1)
  assert.equal(a,b)
  const seen=[]
  child.stdin.on('data',data=>seen.push(JSON.parse(data.toString())))
  const first=a('glab',['user']),second=b('glab',['graphql'])
  assert.deepEqual(seen,[[1,['user']],[2,['graphql']]])
  child.answer({id:2,headers:'HTTP/2 429\r\nretry-after: 31\r\n',failed:true,data:{}})
  child.answer({id:1,headers:'HTTP/2 200\r\nratelimit-remaining: 120\r\n',failed:false,data:{id:12}})
  assert.equal((await second).limited,true)
  const success=await first
  assert.equal(success.remaining,120)
  assert.equal(success.data.id,12)
  await assert.rejects(a('gh',['user']),/interrupted/)
})
test('unexpected pipe termination rejects all pending reads without replay',async()=>{
  let child
  const send=await connectInbox(()=>child=pipe())
  const results=Promise.allSettled([send('glab',['user']),send('glab',['graphql'])])
  child.stdout.end()
  for (const result of await results) assert.equal(result.status,'rejected')
  assert.equal(send.active,false)
})
