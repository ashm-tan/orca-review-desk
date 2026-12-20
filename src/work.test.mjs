import test from 'node:test'
import assert from 'node:assert/strict'
import {registerWork} from './work.mjs'

function setup(item,respond) {
  const handlers={},calls=[]
  registerWork({panels:{handle:(name,fn)=>{handlers[name]=fn}}},url=>url===item.url?item:null,
    async(tool,args)=>{calls.push([tool,args]);return respond(...args)})
  return {calls,fetch:(name,extra={})=>handlers['work.'+name]({url:item.url,...extra},{})}
}

test('read a GitLab work item, map widgets, and fetch human discussion threads only on demand',async()=>{
  const item={provider:'gitlab',kind:'work',url:'https://gitlab.com/groups/team/core/-/work_items/22'}
  const notes=['AUTO-TIMER','devon','system'].map((username,i)=>({
    author:{username,name:'Devon Lin'},id:'gid://gitlab/Note/'+(i+20),body:'message',system:username==='system'
  }))
  const widgets=[
    {assignees:{nodes:[{username:'sam'}]}},{labels:{nodes:[{title:'Ready',color:'#12a458'},{title:'UI'}]}},
    {milestone:{title:'v2'}},{dueDate:'2027-05-01'},{status:{name:'In progress'}},
    {discussions:{nodes:[{notes:{nodes:notes,pageInfo:{hasNextPage:true}}}],pageInfo:{hasNextPage:true,endCursor:'next'}}}
  ]
  const workItem={webUrl:item.url,title:'task',workItemType:{name:'Task'},description:'**bold**',widgets,
    author:{username:'alex',name:'Alex Lin'},createdAt:'2026-12-18T09:20:00Z'}
  const {calls,fetch}=setup(item,()=>({data:{namespace:{workItem}}}))
  const {info}=await fetch('detail')
  assert.equal(info.description,'**bold**')
  assert.equal(info.authorName,'Alex Lin')
  assert.equal(info.created,workItem.createdAt)
  assert.deepEqual(info.assignees,['sam'])
  assert.deepEqual(info.labels,['Ready','UI'])
  assert.deepEqual(info.labelColors,['#12a458',''])
  assert.equal(info.due,'2027-05-01')
  assert.equal(info.status,'In progress')
  await fetch('detail')
  assert.equal(calls.length,1)
  const [tool,args]=calls[0]
  assert.equal(tool,'glab')
  assert.ok(args.includes('path=team/core'))
  assert.ok(args.includes('iid=22'))
  assert.doesNotMatch(args[2],/discussions\(/)
  const result=await fetch('discussions',{page:1})
  assert.equal(result.threads.length,1)
  assert.deepEqual(result.threads[0].map(n=>n.author),['devon'])
  assert.equal(result.threads[0][0].id,'21')
  assert.equal(result.threads[0][0].authorName,'Devon Lin')
  assert.equal(result.partial,true)
  assert.equal(result.cursor,'next')
  assert.ok((await fetch('discussions',{page:2})).error)
  await fetch('discussions',{page:2,cursor:'next'})
  assert.ok(calls.at(-1)[1].includes('cursor=next'))
})

for (const type of ['issues','pull']) {
  test('GitHub '+type+' opens a cached read-only conversation',async()=>{
    const item={url:'https://github.com/team/desk/'+type+'/8',provider:'github',kind:type==='pull'?'reviews':'work'}
    const {calls,fetch}=setup(item,path=>path.endsWith('/8')?{
      html_url:item.url,title:'UI',body:'## Title',user:{login:'mia'},
      labels:[{name:'design',color:'ad78ef'}],assignees:[{login:'tom'}],comments:1,
      reactions:{url:'unused',total_count:7,'+1':7,heart:0,eyes:-1},created_at:'2026-12-15T08:00:00Z'
    }:[{id:12,user:{login:'ada'},body:'done',reactions:{rocket:3,'-1':1,laugh:'8',confused:0}}])
    const [a,b]=await Promise.all([fetch('detail'),fetch('detail')])
    assert.equal(a.info.author,'mia')
    assert.equal(a.info.description,'## Title')
    assert.deepEqual(a.info.labelColors,['ad78ef'])
    assert.deepEqual(a.info.reactions,{'+1':7})
    assert.equal(a.info.created,'2026-12-15T08:00:00Z')
    assert.deepEqual(a,b)
    const comments=await fetch('discussions',{page:1})
    assert.equal(comments.threads[0][0].author,'ada')
    assert.deepEqual(comments.threads[0][0].reactions,{rocket:3,'-1':1})
    assert.deepEqual(calls,[['gh',['repos/team/desk/issues/8']],['gh',['repos/team/desk/issues/8/comments?per_page=30&page=1']]])
  })
}
test('a missing item, untrusted path or a GitLab MR cannot reach work detail APIs',async()=>{
  for (const item of [
    {provider:'github',kind:'work',url:'https://github.com/x/../issues/1'},
    {provider:'gitlab',kind:'reviews',url:'https://gitlab.com/team/app/-/merge_requests/1'},
    {provider:'gitlab',kind:'work',url:'https://gitlab.com@elsewhere/team/app/-/issues/1'}
  ]) {
    const {fetch,calls}=setup(item,()=>null)
    assert.ok((await fetch('detail')).error)
    assert.ok((await fetch('detail',{url:'unknown'})).error)
    assert.equal(calls.length,0)
  }
})
