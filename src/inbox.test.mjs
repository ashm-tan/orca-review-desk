import test from 'node:test'
import assert from 'node:assert/strict'
import {createInbox,filterInbox,groups,reviewBlock,statusInfo} from './inbox.mjs'

const rows=[
  {provider:'gitlab',kind:'reviews',type:'MR',repo:'org/a',ref:'!3',title:'Alpha',roles:['created','mentioned'],updated:'2026-10-25',mentionAt:'2026-10-20'},
  {provider:'gitlab',kind:'reviews',type:'MR',repo:'org/b',ref:'!7',title:'Beta',roles:['review','mentioned'],updated:'2026-10-23',mentionAt:'2026-10-22'},
  {provider:'github',kind:'reviews',type:'PR',repo:'org/a',ref:'#3',title:'Gamma',roles:['assigned'],updated:'2026-10-24'},
  {provider:'gitlab',kind:'work',type:'Task',repo:'org/a',ref:'#2',title:'Fix tests',roles:['assigned'],updated:'2026-10-26'}
]

test('editor defaults to provider reviews and sidebar to assigned work',()=>{
  const editor=createInbox(true)
  assert.deepEqual(filterInbox(rows,'gitlab',editor).items.map(x=>x.ref),['!3','!7'])
  assert.deepEqual(filterInbox(rows,'github',editor).items.map(x=>x.ref),['#3'])
  const panel=createInbox()
  assert.deepEqual(filterInbox(rows,'gitlab',panel).items.map(x=>x.ref),['#2'])
  assert.equal(filterInbox(rows,'github',panel).items.length,0)
})
test('same project name across providers never mixes filters, counts or cards',()=>{
  const state=createInbox(true)
  state.project='org/a'
  const result=filterInbox(rows,'gitlab',state)
  assert.deepEqual(result.counts,{work:1,reviews:1})
  assert.deepEqual(result.roleCounts,{all:1,created:1,mentioned:1})
  assert.deepEqual(result.items,[rows[0]])
  assert.deepEqual(filterInbox(rows,'github',state).projects,['org/a'])
})
test('provider and category state stay independent while switching',()=>{
  const gl=createInbox(true),gh=createInbox(true)
  Object.assign(gl.reviews,{role:'mentioned',search:'Alpha',view:'board'})
  gl.project='org/a'
  assert.equal(gh.reviews.search,'')
  assert.equal(gh.project,'')
  assert.equal(gh.reviews.view,'list')
  gl.kind='work'
  assert.deepEqual(filterInbox(rows,'gitlab',gl).items,[rows[3]])
  gl.kind='reviews'
  assert.deepEqual(filterInbox(rows,'gitlab',gl).items,[rows[0]])
})
test('mentioned sorts by the comment and can be reversed',()=>{
  const state=createInbox(true)
  state.reviews.role='mentioned'
  assert.deepEqual(filterInbox(rows,'gitlab',state).items,[rows[1],rows[0]])
  state.reviews.ascending=true
  assert.deepEqual(filterInbox(rows,'gitlab',state).items,[rows[0],rows[1]])
})

test('review badges expose actual blockers and keep project work states separate',()=>{
  assert.equal(groups.reviews.open,'Open')
  assert.equal(statusInfo({kind:'work',lane:'open',status:'In progress'})[0],'In progress')
  const item={...rows[0],lane:'blocked',status:'misleading label'}
  for (const [raw,text] of [['conflict','Conflicts'],['ci_must_pass','CI must pass'],['requested_changes','Changes requested'],
    ['discussions_not_resolved','Open threads'],['need_rebase','Rebase needed']]) {
    const block=reviewBlock(true,{detailed_merge_status:raw})
    const card={...item,block}
    const [label,help]=statusInfo(card)
    assert.equal(label,text)
    assert.ok(help.length>label.length)
    const state=createInbox(true)
    state.reviews.search=text
    assert.deepEqual(filterInbox([card],'gitlab',state).items,[card])
    assert.equal(statusInfo({...card,lane:'draft'})[0],'Draft')
  }
  assert.equal(reviewBlock(false,{reviewDecision:'CHANGES_REQUESTED'}),'requested_changes')
  assert.equal(reviewBlock(false,{mergeable:'CONFLICTING'}),'conflict')
  assert.equal(reviewBlock(true,{detailed_merge_status:'constructor'}),'')
  assert.equal(reviewBlock(true,{detailed_merge_status:'checking'}),'')
  assert.equal(statusInfo({...item,lane:'open'})[0],'Open')
})
