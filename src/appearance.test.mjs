import test from 'node:test'
import assert from 'node:assert/strict'
import {age,dueState,initials,labelColor,mergeState,pipelineState,quantity,threadState,tone,tokens} from './appearance.mjs'

test('local avatars use stable tones and preserve Unicode initials',()=>{
  assert.equal(tone('Sam.G'),tone('sam.g'))
  assert.equal(initials('sam-jane.fox'),'SF')
  assert.equal(initials('王 小明'),'王小')
  assert.equal(initials('🪐.nova'),'🪐N')
  assert.equal(initials('alex'),'A')
  assert.equal(initials('...'),'?')
})

test('only short or full RGB hex values reach the label style',()=>{
  assert.equal(labelColor('#7bc'),'#77bbcc')
  assert.equal(labelColor('A43e00'),'#A43e00')
  for (const value of ['#ff00','#00000000','red','url(https://example.com)','abcdef;display:none',null,{}]) {
    assert.equal(labelColor(value),null)
  }
})

test('a pending reply takes precedence over a resolved note',()=>{
  const thread=[{resolved:null}]
  assert.equal(threadState(thread),'')
  thread.push({resolved:true})
  assert.equal(threadState(thread),'resolved')
  thread.push({resolved:false})
  assert.equal(threadState(thread),'pending')
})

test('English counts distinguish singular and plural labels',()=>{
  assert.equal(quantity(0,'item'),'0 items')
  assert.equal(quantity(1,'unread comment'),'1 unread comment')
  assert.equal(quantity(3,'unread comment'),'3 unread comments')
  assert.equal(quantity(1,'more approval'),'1 more approval')
})

test('comment timestamps use elapsed time without a background timer',()=>{
  const now=new Date(2026,11,20,12).getTime()
  assert.equal(age(NaN,now),'')
  assert.equal(age(now+1000,now),'just now')
  assert.equal(age(now-60000,now),'1m ago')
  assert.equal(age(now-3600000,now),'1h ago')
  assert.equal(age(now-86400000,now),'1d ago')
  assert.equal(age(now-7*86400000,now),'Dec 13')
  assert.match(age(new Date(2025,11,20).getTime(),now),/^Dec 20, 2025$/)
})

test('merge status reflects the project gate independently of CI and personal permissions',()=>{
  const mr={state:'opened',status:'mergeable',ready:true,canMerge:false,pipeline:'failed'}
  assert.equal(mergeState(mr)[0],'Ready to merge')
  assert.equal(mergeState({...mr,left:1})[0],'Awaiting approval')
  assert.equal(mergeState({...mr,approvalBlocked:true})[0],'Awaiting approval')
  assert.equal(mergeState({...mr,draft:true})[0],'Draft')
  assert.equal(mergeState({...mr,conflicts:true})[1],'rose')
  assert.equal(mergeState({...mr,status:'ci_must_pass'})[0],'CI must pass')
  assert.equal(mergeState({...mr,state:'merged',draft:true})[0],'Merged')
  assert.equal(mergeState({...mr,status:'constructor'})[0],'constructor')
})

test('pipeline labels retain unknown statuses as neutral text',()=>{
  assert.equal(pipelineState('success')[1],'aqua')
  assert.equal(pipelineState('failed')[1],'rose')
  assert.equal(pipelineState('waiting_for_resource')[1],'ochre')
  assert.deepEqual(pipelineState('unknown_state'),['unknown_state','muted','workflow'])
  assert.equal(pipelineState(null)[1],'muted')
})

test('deadlines use the local calendar date for open items only',()=>{
  const now=new Date(2026,11,20,0,5)
  assert.deepEqual(dueState('2026-12-19','open',now),['Overdue','rose'])
  assert.deepEqual(dueState('2026-12-20','opened',now),['Due today','ochre'])
  for (const [date,state] of [['2026-12-19','closed'],['2026-12-21','open'],['','opened'],['2025-02-30','open']]) {
    assert.deepEqual(dueState(date,state,now),['',''])
  }
})

test('mentions, issue numbers and commit IDs stay in the original text order',()=>{
  const line='请 @dev.ops 和 @team/sub-group 查看 !123、#456，提交 abcd1234。'
  const items=[...tokens(line,true)]
  for (const {value,start} of items) assert.equal(line.slice(start,start+value.length),value)
  assert.deepEqual(items.map(m=>[m.value,m.kind]),[
    ['@dev.ops','mention'],['@team/sub-group','mention'],['!123','reference'],
    ['#456','reference'],['abcd1234','commit-ref']
  ])
  assert.deepEqual([...tokens(line,false)].map(m=>m.value),['@dev.ops','@team/sub-group','#456','abcd1234'])
})

test('ignore emails, paths, numeric IDs and fragments of longer names',()=>{
  const line='hello+tag@example.com /@user link/#34 20261220 abcdefa version1a2b3c4 foo.#33 #0 #123suffix'
  assert.deepEqual([...tokens(line,true)],[])
})
