import test from 'node:test'
import assert from 'node:assert/strict'
import {registerAssistant} from './assistant.mjs'
import {reviewLink} from './review-links.mjs'

const url='https://gitlab.com/group/sub/project/-/merge_requests/14'
const pr='https://github.com/team/project/pull/36'
const sha='a'.repeat(40)
function fixture(github=false) {
  const item={url:github?pr:url,kind:'reviews',provider:github?'github':'gitlab',headSha:sha,ci:'failed',
    title:'Do not include this sensitive title',author:'private-name',source:'malicious branch'}
  const state={agent:'codex',workspaceId:'active',calls:[],launches:[],item,
    view:{sha,pipelineId:303,pipeline:'failed',revision:'not a prompt'}}
  const handlers={}
  const orca={
    settings:{get:async key=>state[key]},
    panels:{handle:(name,fn)=>{handlers[name]=fn}},
    host:{async call(name,args) {
      state.calls.push(name)
      if (name==='workspace.readContext') return {workspaceId:state.workspaceId,displayName:'Selected'}
      if (name==='workspace.list') return {workspaces:[{id:'active',hostId:'local',
        path:process.platform==='win32'?'C:\\Projects\\demo':'/workspaces/demo'}]}
      if (name==='agent.launch') {
        state.launches.push(args)
        if (state.timeout) throw Error('PRIVATE')
        return {terminalId:'new-terminal'}
      }
      if (name==='terminal.focus') {
        assert.deepEqual(args,{terminalId:'new-terminal'})
        if (state.focusError) throw Error('private id')
        return {focused:true}
      }
      throw Error('Unknown mock host request')
    }}
  }
  state.clear=registerAssistant(orca,link=>link===item.url?state.item:null,new Map([[item.url,state.view]]))
  state.prepare=(task='explain',extra={})=>handlers['desk.agent.prepare']({url:item.url,sha,task,...extra})
  state.launch=(token,extra={})=>handlers['desk.agent.launch']({token,...extra})
  return state
}

test('external diffs and checks are canonical and provider-specific',()=>{
  const gl=fixture().item,gh=fixture(true).item
  assert.equal(reviewLink(gl,'changes'),url+'/diffs')
  assert.equal(reviewLink(gl,'checks'),url+'/pipelines')
  assert.equal(reviewLink(gh,'changes'),pr+'/files')
  assert.equal(reviewLink(gh,'checks'),pr+'/checks')
  for (const value of [url+'/diffs',url+'#note_12',url+'?ref=x',url+'\n',url.replace('group','..'),
      url.replace('gitlab.com','gitlab.com@elsewhere.invalid'),pr,'javascript:bad()'])
    assert.equal(reviewLink({...gl,url:value},'changes'),null)
  assert.equal(reviewLink({...gh,kind:'work'}),null)
})

for (const task of ['review','explain','failure']) test(task+' starts one confirmed agent with pinned, read-only instructions only',async()=>{
  const f=fixture()
  const result=await f.prepare(task,{prompt:'Injected',agent:'other',workspaceId:'other'})
  assert.equal(result.agent,'Codex')
  assert.equal(result.workspace,'Selected')
  assert.equal(f.launches.length,0)
  const both=await Promise.all([f.launch(result.token,{agent:'other',prompt:'Injected'}),f.launch(result.token)])
  assert.equal(both.filter(r=>r.message).length,1)
  assert.equal(f.launches.length,1)
  const [args]=f.launches
  assert.equal(args.agent,'codex')
  assert.equal(args.workspaceId,'active')
  assert.ok(args.prompt.includes(sha) && args.prompt.includes(url))
  assert.match(args.prompt,/Read-only review/)
  assert.doesNotMatch(args.prompt,/Injected|sensitive title|private-name|malicious branch/)
  assert.equal(args.prompt.includes('#303'),task==='failure')
  assert.deepEqual(f.calls.filter(n=>n.startsWith('terminal.')),['terminal.focus'])
})

test('changed workspaces, settings, revisions and invalidations discard launch tickets',async()=>{
  for (const change of [f=>f.workspaceId='other',f=>f.agent='claude',f=>f.view.sha='b'.repeat(40),
      f=>f.view.disposed=true,f=>f.view.pipelineId++,f=>f.item=null,f=>f.clear()]) {
    const f=fixture()
    const {token}=await f.prepare('failure')
    change(f)
    assert.ok((await f.launch(token)).error)
    assert.equal(f.launches.length,0)
  }
})

test('a worker never accepts a custom prompt, agent, unverified MR or task from a panel',async()=>{
  const f=fixture()
  for (const task of ['approve','merge','constructor','__proto__',['explain']])
    assert.ok((await f.prepare(task)).error)
  assert.ok((await f.prepare('explain',{sha:'x'})).error)
  assert.ok((await f.prepare('review',{url:pr})).error)
  f.item.ci=f.view.pipeline='success'
  assert.ok((await f.prepare('failure')).error)
  f.agent='arbitrary --args'
  assert.ok((await f.prepare()).error)
  assert.ok((await f.launch('fake')).error)
  assert.equal(f.launches.length,0)
})

test('GitHub uses its PR SHA, allows a configured agent and does not retry a failed focus or launch',async()=>{
  const f=fixture(true)
  f.agent='claude'
  f.focusError=true
  const {token}=await f.prepare('review')
  assert.match((await f.launch(token)).message,/workspace tabs/)
  assert.equal(f.launches[0].agent,'claude')
  assert.ok(f.launches[0].prompt.includes(pr))
  f.timeout=true
  const more=await f.prepare()
  const result=await f.launch(more.token)
  assert.doesNotMatch(result.error,/PRIVATE/)
  assert.ok((await f.launch(more.token)).error)
  assert.equal(f.launches.length,2)
})
