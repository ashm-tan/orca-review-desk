import test from 'node:test'
import assert from 'node:assert/strict'
import {registerGitlab} from './gitlab.mjs'
import {decodePlan,parsePlan} from './terraform.mjs'
import {createApi} from './requests.mjs'

const url='https://gitlab.com/group/sub/app/-/merge_requests/16'
const sha='a'.repeat(40),pipelineSha='b'.repeat(40),repo='group/sub/app'
const trace='\x1b[1m  # module.backend.aws_instance.web["account name"] will be updated in-place\x1b[0m\n'+
  '  ~ password = "hidden"\n  # aws_s3_bucket.logs must be replaced\n  # aws_iam_role.temp[0] will be destroyed\n'+
  'Plan: 1 to add, 1 to change, 2 to destroy.\n'
const plans=()=>decodePlan('HTTP/2 200\r\nRateLimit-Remaining: 255\r\n\r\n'+trace)
const pipe=id=>({id:'gid://gitlab/Ci::Pipeline/'+id,status:'FAILED',sha:pipelineSha,project:{fullPath:repo}})
const job=(id,name,extra={})=>({id:'gid://gitlab/Ci::Build/'+id,kind:'BUILD',stage:{name:'test'},name,status:'SUCCESS',...extra})
const page=(nodes,more=false)=>({nodes,pageInfo:{hasNextPage:more,endCursor:more?'server-cursor':null}})
function fixture() {
  const handlers={}
  const state={calls:[],mr:{web_url:url,sha,diff_refs:{head_sha:sha},head_pipeline:{id:101,status:'failed',sha:pipelineSha}},
    jobs:page([job(1,'app:plan'),job(2,'check-sast',{status:'FAILED'}),
      job(3,'child',{kind:'BRIDGE',downstreamPipeline:pipe(102)}),job(4,'apply')]),
    findings:page([{reportType:'SAST',title:'Unsafe configuration',severity:'HIGH',scanner:{name:'Example scanner'},
      state:'DETECTED',location:{file:'main.tf',startLine:90},description:'DO NOT FORWARD'},
      {reportType:'SECRET_DETECTION',title:'DO NOT FORWARD'}])}
  const api=createApi(async(tool,args)=>{
    const [path]=args
    assert.equal(tool,'glab')
    assert.ok(!args.includes('--method'))
    state.calls.push(args)
    const ok=data=>({data,remaining:300})
    if (path==='projects/group%2Fsub%2Fapp/merge_requests/16') return ok(state.mr)
    if (path.endsWith('/approvals')) return ok({})
    if (state.throttle) return {limited:true,retryAt:Date.now()+90000}
    if (path.endsWith('/trace')) {
      await state.hold
      return plans()
    }
    assert.equal(path,'graphql')
    assert.ok(args.includes('project='+repo))
    const child=args.includes('id=gid://gitlab/Ci::Pipeline/102')
    assert.ok(child || args.includes('iid=16'))
    const data={...pipe(child?102:101),...state.override,jobs:state.jobs,securityReportFindings:state.findings}
    const project=child?{pipeline:data}:{mergeRequest:{webUrl:url,diffHeadSha:state.head || sha,headPipeline:data}}
    return ok({data:{project},errors:state.errors})
  },{interval:0})
  state.clear=registerGitlab({panels:{handle:(name,fn)=>handlers[name]=fn}},
    value=>value===url?{url,kind:'reviews',provider:'gitlab'}:undefined,api)
  state.read=(name,more={})=>handlers['mr.'+name]({url,pipelineId:101,revision:state.revision,...more},{})
  state.open=async()=>state.revision=(await state.read('detail')).revision
  state.handlers=handlers
  return state
}

test('GitLab reports stay lazy, pin merged-result SHAs and share reads across surfaces',async()=>{
  const f=fixture()
  await f.open()
  assert.equal(f.calls.length,2)
  for (const name of ['mr.files','mr.patch','mr.context']) assert.equal(f.handlers[name],undefined)
  const [a,b]=await Promise.all([f.read('jobs'),f.read('jobs')])
  assert.deepEqual(a,b)
  assert.equal(f.calls.length,3)
  assert.equal(a.sha,pipelineSha)
  assert.equal(a.status,'failed')
  assert.equal(a.rows[0].plan,true)
  assert.equal(a.rows[1].sast,true)
  assert.equal(a.rows[2].child,102)
  assert.equal(a.rows[3].plan,false)
  assert.equal(a.rows[0].url,'https://gitlab.com/group/sub/app/-/jobs/1')
  assert.equal((await f.read('jobs',{child:102})).id,102)
  assert.equal(f.calls.length,4)
  const [first,second]=await Promise.all([f.read('plan',{job:1}),f.read('plan',{job:1})])
  assert.deepEqual(first,second)
  assert.deepEqual(first.totals,{add:1,change:1,destroy:2})
  assert.deepEqual(f.calls.at(-1),['projects/group%2Fsub%2Fapp/jobs/1/trace'])
  assert.equal(f.calls.length,5)
  assert.doesNotMatch(JSON.stringify(first),/password|account name|hidden/)
})

test('a repeated bridge preserves already verified plan jobs on a cached child page',async()=>{
  const f=fixture()
  await f.open()
  f.jobs=page(f.jobs.nodes,true)
  assert.equal((await f.read('jobs')).more,true)
  const first=await f.read('jobs',{child:102})
  f.jobs=page([job(3,'child',{kind:'BRIDGE',downstreamPipeline:pipe(102)})])
  assert.equal((await f.read('jobs',{page:2})).rows[0].child,102)
  assert.deepEqual(await f.read('jobs',{child:102}),first)
  assert.equal((await f.read('plan',{child:102,job:1})).totals.destroy,2)
})

test('only a job returned by this MR and marked as a plan can read a trace',async()=>{
  const f=fixture()
  await f.open()
  for (const input of [{job:1},{job:0},{job:'../1'},{pipelineId:102},{child:102},{revision:'other'}])
    assert.ok((await f.read('plan',input)).error)
  assert.equal(f.calls.length,2)
  await f.read('jobs')
  for (const job of [2,3,4,5,'1',-1,{},'1/trace']) assert.ok((await f.read('plan',{job})).error)
  assert.equal(f.calls.length,3)
  f.clear()
  assert.ok((await f.read('plan',{job:1})).error)
})

test('SAST pages cannot be requested with arbitrary cursors and never return other report types',async()=>{
  const f=fixture()
  await f.open()
  assert.ok((await f.read('sast',{page:2,cursor:'injected'})).error)
  f.findings.pageInfo={hasNextPage:true,endCursor:'server-cursor'}
  const first=await f.read('sast')
  assert.equal(first.rows.length,1)
  assert.deepEqual(first.rows[0],{title:'Unsafe configuration',severity:'high',scanner:'Example scanner',
    state:'detected',path:'main.tf',line:90})
  assert.doesNotMatch(JSON.stringify(first),/DO NOT FORWARD/)
  f.findings=page([])
  const next=await f.read('sast',{page:2,cursor:'injected'})
  assert.deepEqual(next.rows,[])
  assert.ok(f.calls.at(-1).includes('cursor=server-cursor'))
  assert.ok(f.calls.at(-1).every(field=>!field.includes('injected')))
})

test('missing reports, errors, head drift and a replaced pipeline never imply success',async()=>{
  for (const change of [{head:'0'.repeat(40)},{override:{sha:'c'.repeat(40)}},{findings:null},
    {override:{id:pipe(203).id}},{errors:[{message:'private details'}]}]) {
    const f=fixture()
    await f.open()
    Object.assign(f,change)
    const report=await f.read('sast')
    assert.ok(report.error)
    assert.equal(report.rows,undefined)
    assert.doesNotMatch(report.error,/private details/)
  }
})
test('an account change discards an in-flight plan and throttling also blocks report queries',async()=>{
  const f=fixture()
  await f.open()
  await f.read('jobs')
  const gate=Promise.withResolvers()
  f.hold=gate.promise
  const pending=f.read('plan',{job:1})
  await new Promise(resolve=>setImmediate(resolve))
  f.clear()
  gate.resolve()
  assert.ok((await pending).error)
  const g=fixture()
  await g.open()
  g.throttle=true
  assert.match((await g.read('jobs')).error,/rate limit/)
  assert.match((await g.read('sast')).error,/rate limit/)
  assert.equal(g.calls.length,3)
})

test('plan parsing returns validated addresses and actions without properties, keys, or credentials',()=>{
  const result=plans()
  assert.equal(result.remaining,255)
  assert.deepEqual(result.data.resources,[
    {address:'module.backend.aws_instance.web[*]',action:'Update'},
    {address:'aws_s3_bucket.logs',action:'Replace'},
    {address:'aws_iam_role.temp[0]',action:'Destroy'}])
  assert.doesNotMatch(JSON.stringify(result.data),/account|hidden|password/)
  const denied=decodePlan('HTTP/2 403\n\n'+trace,'',true)
  assert.equal(denied.data,null)
  assert.equal(denied.failed,true)
  assert.equal(decodePlan('HTTP/2 429\nRetry-After: 60\n\nToo many').limited,true)
})

test('Terraform JSON events, multiple plans and incomplete logs have explicit summaries',()=>{
  const records=[
    {type:'planned_change',change:{resource:{addr:'module.app[1].aws_s3_bucket.new'},action:'create'}},
    {type:'change_summary',changes:{operation:'plan',add:1,change:0,remove:0}}]
  const parsed=parsePlan(records.map(v=>JSON.stringify(v)).join('\n')+'\n'+trace)
  assert.equal(parsed.plans,2)
  assert.deepEqual(parsed.totals,{add:2,change:1,destroy:2})
  assert.equal(parsed.resources[0].action,'Create')
  assert.equal(parsePlan('not a plan').totals,null)
  assert.deepEqual(parsePlan('No changes. Your infrastructure matches the configuration.').totals,
    {add:0,change:0,destroy:0})
  const cap=parsePlan('# aws_s3_bucket.test will be created\n'.repeat(220)+'x'.repeat(17000))
  assert.equal(cap.resources.length,200)
  assert.equal(cap.omitted,20)
  assert.equal(cap.truncated,true)
})
