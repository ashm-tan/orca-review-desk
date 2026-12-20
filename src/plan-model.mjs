// Render paths from the trace as module membership. They carry no dependency
// edges, and a masked address can stand for more than one instance.
const abbreviations=new Set('aws s3 sqs sns ses ssm kms iam vpn cidr ec2 ecs eks alb rds sso ebs efs api dns vpc bpa ssl tls ssh db cdn acl sql ip id http https vnet vm waf ecr gcp'.split(' '))
const providers={aws:'AWS',awscc:'AWS Cloud Control',azurerm:'Azure',azuread:'Microsoft Entra',
  google:'Google Cloud',googlebeta:'Google Cloud',kubernetes:'Kubernetes',helm:'Helm',
  cloudflare:'Cloudflare',github:'GitHub',gitlab:'GitLab',random:'Random',local:'Local'}
const actions={
  Create:['Create','aqua','plus'],Update:['Update','blue','diff-modified'],
  Destroy:['Destroy','rose','dash'],Replace:['Replace','ochre','arrow-switch'],
  Forget:['Forget','rose','circle-slash'],Import:['Import','violet','repo'],
  Move:['Move','violet','arrow-right'],Read:['Read','muted','eye']
}
const matches={add:['Create','Replace'],change:['Update'],destroy:['Destroy','Replace']}
const diagnostics={access:'Access denied',lock:'State lock error',timeout:'Timeout',auth:'Authentication error'}
const names={cloudwatch:'CloudWatch',cloudfront:'CloudFront',dynamodb:'DynamoDB',route53:'Route 53',aurora:'Aurora',lambda:'Lambda'}

function words(name) {
  const text=name.replace(/([a-z])([A-Z])/g,'$1 $2').split(/[_ -]+/).map(word=>
    abbreviations.has(word)?word.toUpperCase():Object.hasOwn(names,word)?names[word]:word).join(' ').trim()
  return text.charAt(0).toUpperCase()+text.slice(1)
}

export function describeResource(row) {
  const parts=row.address.split('.')
  const id=parts.pop(),type=parts.pop() || ''
  const instance=id.match(/\[(?:\*|\d+)\]$/)?.[0] || ''
  const label=id.slice(0,id.length-instance.length)
  const modules=[]
  for (let i=0;parts[i]==='module' && parts[i+1];i+=2) modules.push(parts[i+1])
  const group=modules.join(' / ') || 'Root module'
  const [source,...rest]=type.split('_')
  const service=Object.hasOwn(providers,source)?providers[source]:''
  const kind=words(service && rest.length?rest.join('_'):type)
  const resourceType=[service,parts.at(-1)==='data'?'Data source':'',kind].filter(Boolean).join(' · ')
  const title=(label==='this' || label==='default') && kind?kind+' ('+label+')':words(label) || label
  const badge=Object.hasOwn(actions,row.action)?actions[row.action]:['Unknown','muted','info']
  const fields=(row.fields || []).map(words).join(', ')
  return {...row,group,title,instance,resourceType,badge,fields,
    search:[row.address,row.action,group,title,resourceType,fields].join(' ').toLowerCase()}
}

export function planModel(report,status) {
  const rows=report.resources.map(describeResource)
  const counts={}
  for (const [key,kinds] of Object.entries(matches)) counts[key]=rows.filter(r=>kinds.includes(r.action)).length
  const totals=report.totals
  const mismatch=totals && (Object.keys(counts).some(k=>counts[k]!==totals[k]) ||
    ['Import','Forget'].some(action=>totals[action.toLowerCase()] && totals[action.toLowerCase()]!==rows.filter(row=>row.action===action).length))
  const partial=Boolean(report.omitted || report.truncated || mismatch || !totals)
  const replacements=rows.filter(row=>row.action==='Replace').length
  const diagnostic=Object.hasOwn(diagnostics,report.diagnostic)?diagnostics[report.diagnostic]:''
  let warning=''
  if (status==='failed') warning=(diagnostic?diagnostic+' reported in the log. ':'The job failed. ')+'Changes may be incomplete.'
  else if (status==='running') warning='The job is running. Refresh the MR for an updated plan.'
  else if (status!=='success') warning='The job has not completed successfully. The plan may be incomplete.'
  if (!totals) warning+=(warning?' ':'')+'No plan totals were found.'
  else if (partial) warning+=(warning?' ':'')+(report.truncated?'The log is truncated.':
    report.omitted?'Some resource details were omitted.':'The resource details do not match the reported totals.')
  const noChanges=!!totals && !partial && !rows.length && Object.values(totals).every(value=>value===0)
  return {rows,counts,totals,replacements,partial,warning,noChanges}
}

export function matchResources(rows,filter,search) {
  const terms=search.trim().toLowerCase().split(/\s+/)
  return rows.filter(row=>(!filter || matches[filter].includes(row.action)) && terms.every(term=>row.search.includes(term)))
}
