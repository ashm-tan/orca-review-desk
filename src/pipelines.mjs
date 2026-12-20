import {sharedReads} from './requests.mjs'

const jobs='jobs(first:30,retried:false,after:$cursor){pageInfo{hasNextPage endCursor} nodes{'+
  'id kind name status stage{name} allowFailure artifacts(first:8){nodes{fileType expired}} '+
  'downstreamPipeline{id sha status project{fullPath}}}}'
const sast='securityReportFindings(first:30,reportType:["sast"],after:$cursor){pageInfo{hasNextPage endCursor} nodes{'+
  'title reportType severity state scanner{name} location{... on VulnerabilityLocationSast{file startLine}}}}'
const positive=n=>Number.isSafeInteger(n) && n>0
const sha=value=>typeof value==='string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)
const stale=()=>Error('This pipeline changed. Refresh the merge request.')
const cut=(str,n)=>typeof str==='string'?str.slice(0,n):''
const status=value=>cut(value,32).toLowerCase()
const gid=id=>'gid://gitlab/Ci::Pipeline/'+id
const pipelineId=id=>Number(/^gid:\/\/gitlab\/Ci::Pipeline\/([1-9]\d*)$/.exec(id)?.[1])
const jobId=id=>Number(/^gid:\/\/gitlab\/(?:Ci::(?:Build|Bridge|Job)|CommitStatus)\/([1-9]\d*)$/.exec(id)?.[1])
const projectPath=value=>typeof value==='string' && value.length<=512 && /^[\w.-]+(?:\/[\w.-]+)+$/.test(value) &&
  value.split('/').every(part=>part!=='.' && part!=='..')
const web=(repo,kind,id)=>'https://gitlab.com/'+repo+'/-/'+kind+'/'+id

// Only follow pipelines from the verified MR or a bridge returned for its
// pinned pipeline. No frame can supply a project, arbitrary ID or cursor.
export function pipelineQuery(kind,child) {
  const selection='id sha status project{fullPath} '+(kind==='jobs'?jobs:sast)
  const field=child?'pipeline(id:$id){'+selection+'}':
    'mergeRequest(iid:$iid){webUrl diffHeadSha headPipeline{'+selection+'}}'
  return 'query DeskReport($project:ID!,'+(child?'$id:CiPipelineID!':'$iid:String!')+',$cursor:String){project(fullPath:$project){'+field+'}}'
}

function summarizeJob(row,pipe,allowChildren) {
  const id=jobId(row.id)
  if (!positive(id)) return null
  const name=cut(row.name,180),stage=cut(row.stage?.name,96)
  const files=new Set((row.artifacts?.nodes || []).map(a=>a?.fileType))
  const plan=files.has('TERRAFORM') || /(?:^|[\s:._/-])(?:tf[-_]?plan|plan)(?:$|[\s:._/-])/i.test(name+' '+stage)
  const job={id,name,stage,status:status(row.status),optional:row.allowFailure===true,
    plan:plan && row.kind!=='BRIDGE',sast:files.has('SAST') || /(?:^|\W|_)sast(?:\W|_|$)/i.test(name),
    url:web(pipe.repo,'jobs',id)}
  const down=row.downstreamPipeline
  if (down) {
    const child=pipelineId(down.id)
    const repo=down.project?.fullPath
    if (positive(child) && projectPath(repo)) {
      job.url=web(repo,'pipelines',child)
      if (allowChildren && sha(down.sha) && repo===pipe.repo) {
        job.child=child
        // Re-reading a bridge must preserve verified jobs for a cached child page.
        const known=pipe.children.get(child)
        if (!known) pipe.children.set(child,{id:child,sha:down.sha,repo,jobs:new Map(),children:new Map(),cursors:new Map()})
        else if (known.sha!==down.sha || known.repo!==repo) throw stale()
      }
    }
  }
  if (job.plan && pipe.jobs.size<1000) pipe.jobs.set(id,job.status)
  return job
}

function finding(row) {
  const location=row.location
  return {title:cut(row.title,240),severity:status(row.severity),state:status(row.state),
    scanner:cut(row.scanner?.name,72),path:cut(location?.file,240),
    line:positive(location?.startLine)?location.startLine:null}
}

export function registerReports(register,api,check) {
  const reads=sharedReads(24,30000)
  let sequence=0
  async function read(kind,{input,entry,signal}) {
    check(entry,input)
    if (!positive(entry.pipelineId) || entry.pipelineId!==input.pipelineId || !sha(entry.sha)) throw stale()
    const root=entry.reports??={seq:++sequence,id:entry.pipelineId,sha:entry.pipelineSha,repo:null,
      jobs:new Map(),children:new Map(),cursors:new Map()}
    const child=input.child!=null
    const pipe=child?root.children.get(input.child):root
    if (!pipe) throw stale()
    const page=input.page??1
    const cursor=pipe.cursors.get(kind+page)
    if (!positive(page) || page>100 || (page!==1 && !cursor)) throw Error('Invalid report page.')
    const verify=()=>{
      check(entry,input)
      if (entry.reports!==root || entry.pipelineId!==input.pipelineId ||
          (child && root.children.get(input.child)!==pipe)) throw stale()
    }
    const key=JSON.stringify([root.seq,pipe.id,kind,page,cursor,kind==='plan'?input.job:null])
    if (kind==='plan' && (!pipe.repo || !pipe.jobs.has(input.job)))
      throw Error('Open a plan job in this pipeline first.')
    const result=await reads.read(key,async shared=>{
      if (kind==='plan') {
        const path='projects/'+encodeURIComponent(pipe.repo)+'/jobs/'+input.job+'/trace'
        const plan=await api('glab',[path],shared)
        verify()
        return plan
      }
      const [repo,iid]=input.url.slice('https://gitlab.com/'.length).split('/-/merge_requests/')
      const args=['graphql','-f','query='+pipelineQuery(kind,child),'-f','project='+(child?pipe.repo:repo),
        '-f',child?'id='+gid(pipe.id):'iid='+iid]
      if (cursor) args.push('-f','cursor='+cursor)
      const response=await api('glab',args,shared)
      verify()
      if (response.errors?.length) throw Error(kind==='sast'?
        'SAST results unavailable. Check the report, GitLab tier and security permissions.':
        'GitLab could not return these jobs. Open the pipeline on GitLab.')
      const project=response.data?.project
      const mr=project?.mergeRequest
      if (!child && (mr?.webUrl!==input.url || mr.diffHeadSha!==entry.sha)) throw stale()
      const data=child?project?.pipeline:mr.headPipeline
      if (!data || !projectPath(data.project?.fullPath)) throw Error('This pipeline is unavailable or access is restricted.')
      if (data.id!==gid(pipe.id) || !sha(data.sha) || (pipe.sha && data.sha!==pipe.sha) ||
          (pipe.repo && pipe.repo!==data.project.fullPath)) throw stale()
      pipe.repo=data.project.fullPath
      pipe.sha=data.sha
      const connection=kind==='jobs'?data.jobs:data.securityReportFindings
      if (!Array.isArray(connection?.nodes) || connection.nodes.length>30 || !connection.pageInfo)
        throw Error('This report is unavailable for this pipeline or account.')
      const {hasNextPage,endCursor}=connection.pageInfo
      if (hasNextPage && (typeof endCursor!=='string' || !endCursor || endCursor.length>2048 || endCursor===cursor))
        throw Error('GitLab returned an incomplete report.')
      if (hasNextPage) pipe.cursors.set(kind+(page+1),endCursor)
      const rows=kind==='jobs'?connection.nodes.map(j=>summarizeJob(j,pipe,!child)).filter(Boolean):
        connection.nodes.filter(f=>f?.reportType==='SAST').map(finding)
      const state=status(data.status)
      if (!child) entry.pipeline=state
      if (kind==='jobs' && (state==='failed' || rows.some(job=>job.status==='failed'))) entry.failedJob=true
      return {id:pipe.id,status:state,url:web(pipe.repo,'pipelines',pipe.id),sha:pipe.sha,rows,more:!!hasNextPage}
    },{signal,force:input.force})
    verify()
    return result
  }
  for (const kind of ['jobs','sast','plan']) register(kind,ctx=>read(kind,ctx))
  return reads.clear
}
