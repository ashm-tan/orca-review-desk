import test from 'node:test'
import assert from 'node:assert/strict'
import activate, {combine, gitlab, gitlabWork, github, load} from './worker.mjs'

const mr = id=>({web_url:'https://gitlab.com/team/app/-/merge_requests/'+id,title:'Example',updated_at:'2026-12-15T10:00:00Z'})
const pr = id=>({url:'https://github.com/team/app/pull/'+id,title:'Example',updatedAt:'2026-12-15T10:30:00Z'})
const page = (nodes,count=nodes.length,cursor=null)=>({data:{viewer:{login:'me'},search:{nodes,issueCount:count,pageInfo:{hasNextPage:!!cursor,endCursor:cursor}}}})
test('GitLab requests both account roles across projects and merges duplicates',async()=>{
  const queries=[]
  const result = await load('gitlab',async (tool,[path])=>{
    assert.equal(tool,'glab')
    if(path==='user') return {id:44,username:'me'}
    if (path==='graphql') {
      const empty = {nodes:[],pageInfo:{}}
      return {data:{currentUser:{workItems:empty,todos:empty}}}
    }
    queries.push(path)
    if (path.includes('author_id')) return []
    return [mr(3)]
  })
  assert.match(queries[0],/scope=all&state=opened&assignee_id=44/)
  assert.match(queries[1],/reviewer_id=44/)
  assert.equal(result.items.length,1)
  assert.deepEqual(result.items[0].roles,['assigned','review'])
  assert.equal(result.items[0].lane,'review')
})
test('GitLab fetches every page',async()=>{
  const items = await gitlab('assigned',44,async (_, [path])=>path.endsWith('page=1')?Array.from({length:100},(_,i)=>mr(i+1)):[mr(101)])
  assert.equal(items.length,101)
})
test('GitHub passes through cursor, searches by viewer, handles conflicts and drafts',async()=>{
  const result = await load('github',async (_,args)=>{
    if(args.includes('q=is:open is:pr review-requested:@me')) return page([pr(1)])
    if (args.includes('q=is:open author:@me') || args.includes('q=is:open mentions:@me')) return page([])
    assert.ok(args.includes('q=is:open assignee:@me'))
    if(args.includes('cursor=next')) return page([{...pr(2),mergeable:'CONFLICTING'},{...pr(3),isDraft:true},pr(4)],4)
    return page([pr(1)],4,'next')
  })
  assert.deepEqual(result.items.map(i=>i.lane),['review','blocked','draft','open'])
  assert.equal(result.items[0].ref,'#1')
})
test('large GitHub searches split by creation time',async()=>{
  let calls=0
  const result = await github('review',async (_,args)=>{
    calls++
    if(calls===1) return page([],1001)
    assert.match(args.at(-1),/ created:.*Z\.\..*Z/)
    return page([pr(calls)])
  })
  assert.equal(result.rows.length,2)
})
test('GitHub PR branch and decision metadata travel on the existing search request',async()=>{
  let calls=0
  const {rows}=await github('assigned',async (_,args)=>{
    calls++
    assert.ok(args.some(arg=>arg.includes('headRefName') && arg.includes('baseRefName')))
    return page([{...pr(5),headRefName:'dev',baseRefName:'main',headRefOid:'a'.repeat(40),reviewDecision:'APPROVED'}])
  })
  assert.equal(calls,1)
  assert.equal(rows[0].source,'dev')
  assert.equal(rows[0].target,'main')
  assert.equal(rows[0].decision,'APPROVED')
  assert.equal(rows[0].headSha,'a'.repeat(40))
})
test('GitHub partial results and untrusted links never look like a successful refresh',async()=>{
  await assert.rejects(github('assigned',async()=>page([],1)),/Incomplete/)
  await assert.rejects(gitlab('review',12,async()=>[{...mr(1),web_url:'https://gitlab.com@evil.test/path'}]),/URL/)
})
test('same number across providers is distinct and newest first',async()=>{
  const a = await gitlab('review',42,async()=>[mr(1)])
  const b = await github('assigned',async()=>page([pr(1)]))
  assert.deepEqual(combine([...a,...b.rows]).map(i=>i.ref),['#1','!1'])
})
test('worker rejects unsupported requests before invoking any CLI',async()=>{
  let handle
  activate({panels:{handle:(_,fn)=>{handle=fn}}})
  await assert.rejects(handle({provider:'other'},{}),/Invalid/)
})

const issue = {webUrl:'https://gitlab.com/group/team/-/work_items/34',workItemType:{name:'Task'},state:'opened',author:{username:'owner'},title:'Fix timer display',updatedAt:'2026-12-15T10:00:00Z'}
const connection = (nodes,next)=>({nodes,pageInfo:{hasNextPage:!!next,endCursor:next}})
const todo = (username,day,target=issue)=>({author:{username},target,targetUrl:target.webUrl+'#note_'+day,createdAt:'2026-12-'+day})
test('skip automated mentions and closed targets across pages, preserve latest human comment',async()=>{
  const items = await gitlabWork('mentioned','me',async (_,args)=>{
    assert.match(args[2],/state:\[pending,done\]/)
    const todos = args.includes('cursor=more')
      ? connection([todo('friend',13),todo('dev',12)])
      : connection([todo('auto-tt',16),todo('dev',15,{...issue,state:'closed'}),todo('AUTO-TIMER',14)],'more')
    return {data:{currentUser:{todos}}}
  })
  assert.equal(items.length,2)
  const [row] = combine(items)
  assert.equal(row.mentionBy,'friend')
  assert.equal(row.mentionUrl,issue.webUrl+'#note_13')
  assert.equal(row.kind,'work')
  assert.equal(row.type,'Task')
})
test('preserve assigned and authored work items even with an automated mention',async()=>{
  const read = async (_,args)=>{
    const workItems = connection([{...issue,widgets:[{status:{name:'In progress'}}]}])
    return {data:{currentUser:{workItems,todos:connection([todo('auto-tt',15)])}}}
  }
  const rows = combine((await Promise.all(['assigned','created','mentioned'].map(role=>gitlabWork(role,'me',read)))).flat())
  assert.equal(rows.length,1)
  assert.deepEqual(rows[0].roles,['assigned','created'])
  assert.equal(rows[0].lane,'open')
})
test('GitHub issue and PR searches cover mentions, creation, assignment, and reviews',async()=>{
  const result = await load('github',async (_,args)=>{
    const q = args.find(a=>a.startsWith('q='))
    if (q.includes('review-requested')) return page([pr(1)])
    return page([{...pr(1),url:'https://github.com/team/app/issues/2'}])
  })
  assert.equal(result.items.length,2)
  const work = result.items.find(c=>c.kind==='work')
  assert.deepEqual(work.roles,['assigned','created','mentioned'])
  assert.equal(work.type,'Issue')
})
