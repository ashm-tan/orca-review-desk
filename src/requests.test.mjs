import test from 'node:test'
import assert from 'node:assert/strict'
import {decodeResponse,createApi,sharedReads} from './requests.mjs'
import {register} from './worker.mjs'

const reply=(status,headers,body)=>'HTTP/2.0 '+status+'\r\n'+headers+'\r\n\r\n'+JSON.stringify(body)

test('respect Retry-After, provider reset timestamps and secondary GraphQL rate limits',()=>{
  const now=200000
  const result=decodeResponse(reply(429,'Retry-After: 12',{message:'Too many'}),'',true,now)
  assert.equal(result.limited,true)
  assert.equal(result.retryAt,212000)
  const exhausted=decodeResponse(reply(200,'X-RateLimit-Remaining: 0\r\nX-RateLimit-Reset: 300',{ok:true}),'',false,now)
  assert.equal(exhausted.retryAt,300000)
  assert.equal(exhausted.failed,false)
  assert.equal(decodeResponse('{"errors":[{"type":"RATE_LIMITED"}]}','',false,now).retryAt,260000)
  assert.equal(decodeResponse(reply(403,'Retry-After: Thu, 01 Jan 1970 00:08:00 GMT',{}),'',true,now).retryAt,480000)
  assert.equal(decodeResponse(reply(403,'X-RateLimit-Remaining: 500',{}),'',true,now).limited,false)
})

test('a throttle stops queued reads and writes without blocking the other provider or retrying',async()=>{
  let now=10000
  const calls=[]
  const api=createApi(async tool=>{
    calls.push(tool)
    return calls.length===1?{limited:true,retryAt:30000}:{data:42}
  },{concurrency:1,interval:0,now:()=>now})
  await Promise.all([assert.rejects(api('gh',[]),/20s/),assert.rejects(api('gh',[]),/rate limit/)])
  assert.equal(await api('glab',[]),42)
  await assert.rejects(api('gh',['--method','POST']),/rate limit/)
  assert.deepEqual(calls,['gh','glab'])
  now+=20000
  assert.equal(await api('gh',[]),42)
  assert.equal(calls.length,3)
})

test('requests to the same provider never exceed the concurrency bound',async()=>{
  let active=0,peak=0
  const api=createApi(async()=>{
    active++
    peak=Math.max(peak,active)
    await new Promise(resolve=>setImmediate(resolve))
    active--
    return {data:true}
  },{concurrency:3,interval:0})
  await Promise.all(Array.from({length:16},()=>api('glab',[])))
  assert.equal(peak,3)
})

test('shared reads cache successful results, bound memory, and respect refresh and cancellation',async()=>{
  let now=0,calls=0
  const reads=sharedReads(2,60000,()=>now)
  const controller=new AbortController()
  const read=async signal=>{
    assert.equal(signal.aborted,false)
    return ++calls
  }
  const a=reads.read('a',read,{signal:controller.signal})
  const b=reads.read('a',read)
  controller.abort()
  assert.deepEqual(await Promise.all([a,b]),[1,1])
  now+=1000
  assert.equal(await reads.read('a',read,{force:true}),1)
  now+=10000
  assert.equal(await reads.read('a',read),1)
  assert.equal(await reads.read('a',read,{force:true}),2)
  now+=61000
  assert.equal(await reads.read('a',read),3)
  await assert.rejects(reads.read('bad',async()=>{throw Error('offline')}))
  assert.equal(reads.get('bad'),undefined)
  await reads.read('b',read)
  await reads.read('c',read)
  assert.equal(reads.get('a'),undefined)
})

test('the sidebar and a tab share one provider load, including concurrent refreshes',async()=>{
  const handlers={}
  let calls=0
  register({panels:{handle:(key,fn)=>{handlers[key]=fn}}},async()=>{
    calls++
    return {data:{viewer:{login:'alice'},search:{pageInfo:{},issueCount:0,nodes:[]}}}
  })
  const fetch=()=>handlers.reviews({provider:'github',force:true},{})
  const [a,b]=await Promise.all([fetch(),fetch()])
  assert.deepEqual(a,b)
  assert.equal(a.total,0)
  assert.equal(calls,4)
  await fetch()
  assert.equal(calls,4)
})
