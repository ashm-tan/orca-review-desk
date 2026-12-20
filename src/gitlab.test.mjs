import test from 'node:test'
import assert from 'node:assert/strict'
import {registerGitlab} from './gitlab.mjs'
const url='https://gitlab.com/team/sub/project/-/merge_requests/88'
const sha='b'.repeat(40)
function harness(beforeWrite) {
  const handlers={},writes=[]
  const mr={web_url:url,state:'opened',title:'Add logs',sha,source_branch:'feature',target_branch:'main',
    diff_refs:{head_sha:sha,base_sha:'c'.repeat(40)},user:{can_merge:true},detailed_merge_status:'mergeable'}
  const approvals={user_can_approve:true,user_has_approved:false,approved:true}
  const notes=[{notes:[{author:{username:'auto-tt'}},{system:true},{author:{username:'dev',name:'Dev Chen'},body:'question',position:{new_line:2,new_path:'main.tf'}}]}]
  const mock=async(tool,args,signal)=>{
    assert.equal(tool,'glab')
    const [path,...opts]=args
    assert.ok(path.startsWith('projects/team%2Fsub%2Fproject/merge_requests/88'))
    if (opts.length) {
      await beforeWrite?.(signal)
      signal?.throwIfAborted()
      writes.push(args)
      return {state:'merged'}
    }
    if (path.endsWith('/approvals')) return approvals
    if (path.includes('/discussions?')) return notes
    return mr
  }
  const reset=registerGitlab({panels:{handle:(name,callback)=>{handlers[name]=callback}}},
    link=>link===url?{url,kind:'reviews',provider:'gitlab'}:null,mock)
  const call=(method,input={})=>handlers['mr.'+method]({url,...input},{})
  const start=async(action)=>{
    const {revision}=await call('detail')
    const input={action,revision,sha}
    const {token,error}=await call('prepare',input)
    assert.ok(token,error)
    return {...input,token}
  }
  return {call,start,mr,approvals,writes,handlers,reset}
}

test('changing the account cancels a confirmed action still waiting in the queue',async()=>{
  const waiting=Promise.withResolvers(),resume=Promise.withResolvers()
  const h=harness(async signal=>{
    waiting.resolve(signal)
    await resume.promise
  })
  const input=await h.start('approve')
  const pending=h.call('confirm',input)
  const signal=await waiting.promise
  h.reset()
  resume.resolve()
  assert.equal(signal.aborted,true)
  assert.ok((await pending).error)
  assert.equal(h.writes.length,0)
})

for (const [action,method] of [['approve','POST'],['merge','PUT']]) {
  test(action+' needs explicit one-use confirmation and the reviewed SHA',async()=>{
    const {call,start,writes}=harness()
    const input=await start(action)
    assert.equal(writes.length,0)
    const result=await Promise.all([call('confirm',input),call('confirm',input)])
    assert.equal(result.filter(r=>r.message).length,1)
    assert.deepEqual(writes,[['projects/team%2Fsub%2Fproject/merge_requests/88/'+action,'--method',method,'--raw-field','sha='+sha]])
  })
}
test('an unknown URL, missing confirmation or changed action cannot write',async()=>{
  const {call,start,writes}=harness()
  assert.ok((await call('detail',{url:'https://example.com'})).error)
  assert.ok((await call('confirm')).error)
  assert.ok((await call('confirm',{...await start('approve'),action:'merge'})).error)
  assert.equal(writes.length,0)
})
test('a changed SHA, base or target, a conflict, or revoked access blocks merging',async()=>{
  for (const change of [{sha:'a'.repeat(40)},{target_branch:'other'},{diff_refs:{head_sha:sha,base_sha:'a'.repeat(40)}},{has_conflicts:true},{user:{can_merge:false}},{draft:true},{detailed_merge_status:'ci_still_running'}]) {
    const {call,start,mr,writes}=harness()
    const input=await start('merge')
    Object.assign(mr,change)
    assert.ok((await call('confirm',input)).error)
    assert.equal(writes.length,0)
  }
})
test('revoked approval rights prevent a stale action',async()=>{
  const {call,start,approvals,writes}=harness()
  const input=await start('approve')
  approvals.user_can_approve=false
  assert.ok((await call('confirm',input)).error)
  assert.equal(writes.length,0)
})
test('the MR summary includes people, labels and milestone from the same read',async()=>{
  const {call,mr,writes}=harness()
  Object.assign(mr,{reviewers:[{username:'sam'},{}],assignees:[{username:'kai'}],labels:['triage'],milestone:{title:'v2'},
    author:{username:'alex',name:'Alex Lin'},created_at:'2026-12-10T10:00:00Z',
    head_pipeline:{id:128,status:'failed'},pipeline:{id:121,status:'success'}})
  const {info}=await call('detail')
  assert.deepEqual(info.reviewers,['sam'])
  assert.deepEqual(info.assignees,['kai'])
  assert.deepEqual(info.labels,['triage'])
  assert.equal(info.milestone,'v2')
  assert.equal(info.authorName,'Alex Lin')
  assert.equal(info.created,mr.created_at)
  assert.equal(info.pipelineId,128)
  assert.equal(info.pipeline,'failed')
  assert.equal(writes.length,0)
})
test('discussions exclude system notes and automation but retain positions',async()=>{
  const {call}=harness()
  const {threads}=await call('discussions',{page:1})
  assert.equal(threads[0].length,1)
  assert.equal(threads[0][0].line,2)
  assert.equal(threads[0][0].authorName,'Dev Chen')
})
