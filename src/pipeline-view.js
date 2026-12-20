import {el,button,chip} from './review-content.js'
import {icon} from './icons.js'
import {webClick} from './web.js'
import {planButton} from './plan-view.js'
import {pipelineState,quantity} from './appearance.mjs'

function link(text,url,cls='report-link') {
  const open=button(text+' ↗',webClick(url),cls)
  open.title=url
  return open
}
function note(text) {return el('p','report-note',text)}
const colors={critical:'rose',high:'rose',medium:'ochre',low:'blue',info:'muted'}
function findings(rows) {
  const list=el('ul','findings')
  for (const finding of rows) {
    const row=el('li')
    const content=el('div')
    const location=finding.path+(finding.line?':'+finding.line:'')
    content.append(el('strong',null,finding.title || 'Untitled finding'))
    if (location) content.append(el('code',null,location))
    content.append(el('small',null,[finding.scanner,finding.state].filter(Boolean).join(' · ')))
    row.append(chip(finding.severity || 'unknown',colors[finding.severity] || 'muted'),content)
    list.append(row)
  }
  return list
}

export async function renderPipeline(body,info,read,openWeb,explain,failed) {
  const frame=el('div','pipeline-report')
  const top=el('div','report-bar')
  const heading=el('h3',null,'Pipeline'+(info.pipelineId?' #'+info.pipelineId:''))
  const explainButton=button('Explain failure',explain,'explain-job')
  explainButton.prepend(icon('code-review'))
  explainButton.hidden=info.pipeline!=='failed'
  top.append(heading,chip(...pipelineState(info.pipeline)),explainButton,button('View pipelines ↗',openWeb,'report-link'))
  frame.append(top)
  body.replaceChildren(frame)
  if (!info.pipelineId) {
    frame.append(note('GitLab has not reported a pipeline for this revision.'))
    return
  }
  const reports=new Map()
  function panel(child) {
    if (reports.has(child)) return reports.get(child)
    const group=el('section','job-group')
    const toolbar=el('div','report-bar job-toolbar')
    const jobs=el('div','jobs')
    const security=el('div','security')
    const message=el('p','report-note')
    message.setAttribute('role','status')
    const more=button('Load more jobs',()=>loadJobs(),'report-link')
    const scan=button('SAST findings',()=>{
      security.hidden=!security.hidden
      scan.setAttribute('aria-expanded',String(!security.hidden))
      if (!security.hidden && !scanned) loadScan()
    },'report-link')
    scan.setAttribute('aria-expanded','false')
    scan.prepend(icon('shield-check'))
    const stage=el('span','job-count')
    const pipeline=el('div','report-bar')
    const findingsHost=el('div')
    const scanNotice=note('')
    scanNotice.setAttribute('role','status')
    const next=button('Load more findings',()=>loadScan(),'report-link')
    next.hidden=more.hidden=security.hidden=true
    security.append(el('h4',null,'SAST findings'),note('Current pipeline · Excludes dismissed findings. Results may include existing issues.'),
      findingsHost,scanNotice,next)
    toolbar.append(stage,scan)
    group.append(pipeline,toolbar,security,jobs,message,more)
    let page=1,scanPage=1,scanned=false,loading=false,found=0
    const ids=new Set()
    async function loadScan() {
      scan.disabled=next.disabled=true
      scanNotice.textContent='Loading SAST findings…'
      try {
        const result=await read('sast',{child,page:scanPage})
        found+=result.rows.length
        findingsHost.append(findings(result.rows))
        scanNotice.textContent=found?quantity(found,'finding')+(result.more?' loaded':''):
          'No visible SAST findings. Check that a scan completed before treating this as a clean result.'
        scanPage++
        scanned=true
        next.textContent='Load more findings'
        next.hidden=!result.more
        scan.replaceChildren(icon('shield-check'),'SAST · '+found+(result.more?'+':''))
      } catch(error) {
        scanNotice.textContent=error.message
        next.textContent='Retry findings'
        next.hidden=false
      } finally {scan.disabled=next.disabled=false}
    }
    function jobRow(job,sha) {
      const row=el('article','job')
      const head=el('div','job-title')
      const title=link(job.name,job.url,'job-name')
      const name=el('div','job-label')
      name.append(title,el('small',null,[job.stage,job.optional?'Allowed to fail':''].filter(Boolean).join(' · ')))
      head.append(chip(...pipelineState(job.status)),name)
      row.append(head)
      if (job.sast) head.append(chip('SAST','violet','shield-check'))
      if (job.child) {
        const details=el('div','job-details')
        details.hidden=true
        const toggle=button('Child pipeline',()=>{
          details.hidden=!details.hidden
          toggle.setAttribute('aria-expanded',String(!details.hidden))
          if (!details.hidden && !details.firstChild) details.append(panel(job.child))
        },'report-toggle')
        toggle.prepend(icon('chevron-right'))
        toggle.setAttribute('aria-expanded','false')
        head.append(toggle)
        row.append(details)
      } else if (job.plan) head.append(planButton(job,sha,()=>read('plan',{child,job:job.id}),explain))
      return row
    }
    async function loadJobs() {
      if (loading) return
      loading=more.disabled=true
      message.textContent='Loading jobs…'
      try {
        const result=await read('jobs',{child,page})
        pipeline.replaceChildren()
        if (child) pipeline.append(link('Pipeline #'+result.id,result.url),chip(...pipelineState(result.status)))
        else {
          heading.replaceChildren(link('Pipeline #'+result.id,result.url))
          top.querySelector('.chip').replaceWith(chip(...pipelineState(result.status)))
        }
        pipeline.append(el('code',null,result.sha.slice(0,10)))
        if (result.status==='failed' || result.rows.some(job=>job.status==='failed')) {
          failed()
          explainButton.hidden=false
        }
        for (const job of result.rows) {
          if (ids.has(job.id)) continue
          ids.add(job.id)
          jobs.append(jobRow(job,result.sha))
        }
        stage.textContent=quantity(ids.size,'job')+(result.more?' loaded':'')
        message.textContent=ids.size?'':'No visible jobs for this pipeline.'
        page++
        more.textContent='Load more jobs'
        more.hidden=!result.more
      } catch(error) {
        message.textContent=error.message
        more.hidden=false
        more.textContent='Retry jobs'
      } finally {loading=more.disabled=false}
    }
    reports.set(child,group)
    loadJobs()
    return group
  }
  frame.append(panel(null))
}
