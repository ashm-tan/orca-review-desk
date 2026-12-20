import test from 'node:test'
import assert from 'node:assert/strict'
import {followWorkspace} from './follow.mjs'

const tick=()=>new Promise(resolve=>setImmediate(resolve))
function setup({events=true,hidden=false}={}) {
  const f={current:{key:'a',project:{provider:'gitlab',repo:'team/app'}},calls:[],seen:[]}
  const timers=new Map()
  const view=Object.assign(new EventTarget(),{
    innerWidth:330,innerHeight:640,document:Object.assign(new EventTarget(),{hidden}),
    setInterval(fn,delay) {assert.equal(delay,5000);f.poll=fn;return fn},
    clearInterval(fn) {assert.equal(f.poll,fn);f.poll=null},
    setTimeout(fn,delay) {timers.set(fn,delay);return fn},
    clearTimeout(fn) {timers.delete(fn)}
  })
  const orca={
    on(event,fn) {
      assert.equal(event,'workspace.changed')
      if (!events) throw Error('Unsupported')
      f.event=fn
      return {dispose(){f.event=null}}
    },
    plugin:{request(name,input){
      assert.equal(name,'desk.scope')
      f.calls.push(input)
      return Promise.resolve(f.current)
    }}
  }
  f.view=view
  f.follow=followWorkspace(orca,(value,force,resumed)=>f.seen.push({value,force,resumed}),view)
  f.drain=async(delay=45)=>{
    assert.equal(timers.size,1)
    const [[fn,ms]]=timers
    timers.delete(fn)
    assert.equal(ms,delay)
    await fn()
  }
  f.visible=shown=>{
    view.document.hidden=!shown
    view.document.dispatchEvent(new Event('visibilitychange'))
  }
  return f
}
test('local polls recover missed events, including when subscribing is unsupported',async()=>{
  const f=setup({events:false})
  await tick()
  assert.equal(f.seen[0].value.key,'a')
  f.current={key:'b',project:null}
  await f.poll()
  assert.equal(f.seen.at(-1).value.key,'b')
  f.current={key:'c',project:{provider:'github',repo:'org/app'}}
  f.view.dispatchEvent(new Event('focus'))
  await f.drain()
  assert.equal(f.seen.at(-1).value.key,'c')
  assert.equal(f.calls.some(call=>call.force),false)
  f.follow.refresh()
  await f.drain(0)
  assert.equal(f.seen.at(-1).force,true)
  f.follow.dispose()
  assert.equal(f.poll,null)
})
test('hidden panels do no work and both visibility and zero-size recovery recheck the current focus',async()=>{
  const f=setup({hidden:true})
  await f.poll()
  f.event()
  assert.equal(f.calls.length,0)
  f.visible(true)
  await f.drain()
  assert.equal(f.seen.at(-1).resumed,true)
  f.view.innerWidth=0
  f.view.dispatchEvent(new Event('resize'))
  f.event()
  await f.poll()
  assert.equal(f.calls.length,1)
  f.view.innerWidth=300
  f.view.dispatchEvent(new Event('resize'))
  await f.drain()
  assert.equal(f.calls.length,2)
  f.follow.dispose()
  assert.equal(f.event,null)
})
test('coalesce focus bursts and ignore a slow result from a previous project',async()=>{
  const f=setup()
  await tick()
  const slow=Promise.withResolvers()
  f.current=slow.promise
  const old=f.poll()
  await tick()
  await f.poll()
  assert.equal(f.calls.length,2)
  for (let i=0;i<15;i++) f.event({context:{workspaceId:'same'}})
  f.current={key:'new'}
  await f.drain()
  slow.resolve({key:'old'})
  await old
  assert.deepEqual(f.seen.map(s=>s.value.key),['a','new'])
  assert.equal(f.calls.length,3)
  f.follow.dispose()
})
test('a transient null or changing focus retries without flashing all projects',async()=>{
  const f=setup()
  await tick()
  f.current={key:'',project:null}
  await f.poll()
  assert.equal(f.seen.length,1)
  f.current={changed:true}
  await f.drain(180)
  f.current={key:'b'}
  await f.drain(650)
  assert.deepEqual(f.seen.map(s=>s.value.key),['a','b'])
  f.current={key:'b',unavailable:true}
  await f.poll()
  await f.drain(180)
  await f.drain(650)
  assert.equal(f.seen.at(-1).value.unavailable,true)
  await f.poll()
  assert.equal(f.seen.length,4)
  f.follow.dispose()
})
test('a hidden or closed sidebar cannot apply a pending response',async()=>{
  const f=setup()
  await tick()
  let load=Promise.withResolvers()
  f.current=load.promise
  const read=f.poll()
  f.visible(false)
  load.resolve({key:'late'})
  await read
  f.visible(true)
  load=Promise.withResolvers()
  f.current=load.promise
  const last=f.drain()
  f.follow.dispose()
  load.resolve({key:'closed'})
  await last
  assert.deepEqual(f.seen.map(s=>s.value.key),['a'])
})
