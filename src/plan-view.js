import {el,button,chip} from './review-content.js'
import {icon} from './icons.js'
import {pipelineState,quantity} from './appearance.mjs'
import {matchResources,planModel} from './plan-model.mjs'
import {webClick} from './web.js'

const metrics=[['add','Add','aqua','plus'],['change','Change','blue','diff-modified'],['destroy','Destroy','rose','dash']]
const pageSize=20

function addressCode(value) {
  const code=el('code')
  for (const part of value.split(/(?<=[._])/)) {
    if (code.firstChild) code.append(el('wbr'))
    code.append(part)
  }
  return code
}

function marked(tag,cls,text,glyph) {
  const node=el(tag,cls,text)
  node.prepend(icon(glyph))
  return node
}

function resourceNode(row,graph) {
  const [action,tone,glyph]=row.badge
  const node=el('details','plan-node '+tone)
  const line=el('summary')
  const label=el('div','plan-label')
  const heading=el('strong',null,row.title)
  heading.title=row.title+row.instance
  if (row.instance) heading.append(el('code',null,row.instance))
  if (graph) label.append(heading,el('small',null,row.resourceType))
  else label.append(addressCode(row.address))
  if (row.fields) label.append(el('small','plan-fields','Changed fields · '+row.fields))
  const badge=chip(action,tone,glyph)
  line.append(label,badge,icon('chevron-down'))
  const detail=el('div','plan-raw')
  if (graph) detail.append(addressCode(row.address))
  else detail.append(heading,el('small',null,row.resourceType))
  if (row.action==='Replace') detail.append(el('small',null,'Terraform plans to destroy and recreate this resource.'))
  if (row.action==='Update') detail.append(el('small',null,'Terraform plans to update this resource in place.'))
  if (row.address.includes('[*]')) detail.append(el('small',null,'String keys are masked as [*].'))
  node.append(line,detail)
  return node
}

function appendResources(view,groups,rows,graph) {
  for (const row of rows) {
    if (graph && !groups.has(row.group)) {
      const branch=el('section','plan-branch')
      const group=marked('div','plan-module',null,'package')
      const label=el('div')
      if (row.group!=='Root module') label.append(el('small',null,'Module'))
      label.append(el('strong',null,row.group))
      group.append(label)
      const children=el('div','plan-children')
      groups.set(row.group,children)
      branch.append(group,children)
      view.append(branch)
    }
    const parent=graph?groups.get(row.group):view
    parent.append(resourceNode(row,graph))
  }
}

function displayReport(host,report,status) {
  const model=planModel(report,status)
  const {rows,totals,warning,replacements}=model
  let graph=true,filter='',limit=pageSize
  const content=document.createDocumentFragment()
  if (warning) content.append(marked('div','plan-warning',warning,'alert'))
  const cards=el('div','plan-metrics')
  const bar=el('div','plan-toolbar')
  const count=el('h3')
  const modes=el('div','plan-modes')
  modes.setAttribute('role','group')
  modes.setAttribute('aria-label','Resource view')
  const search=el('input')
  search.type='search'
  search.placeholder='Filter resources'
  search.setAttribute('aria-label','Filter by resource, module or action')
  search.maxLength=100
  search.oninput=()=>{limit=pageSize;draw()}
  const view=el('div','plan-results')
  const groups=new Map()
  const more=button('Show more',()=>{
    limit+=pageSize
    draw(true)
  },'plan-more')
  const reset=button('Clear filters',()=>{search.value='';filter='';limit=pageSize;draw()},'report-link')
  const graphButton=button('Graph',()=>{graph=true;draw()})
  const listButton=button('List',()=>{graph=false;draw()})
  graphButton.prepend(icon('git-branch'))
  listButton.prepend(icon('list-unordered'))
  modes.append(graphButton,listButton)
  if (totals) {
    for (const [key,label,tone,glyph] of metrics) {
      const interactive=model.counts[key]>0
      const metric=interactive?button('',()=>{
        filter=filter===key?'':key
        limit=pageSize
        draw()
      }):el('div')
      metric.className='plan-metric '+(totals[key]?tone:'muted')
      if (interactive) {
        metric.dataset.filter=key
        metric.title='Filter by '+label.toLowerCase()+(replacements && key!=='change'?' (includes replacements)':'')
        metric.setAttribute('aria-controls','plan-resources')
      }
      metric.append(icon(glyph),el('b',null,String(totals[key])),el('span',null,label))
      cards.append(metric)
    }
    content.append(cards)
  }
  const hints=[]
  if (report.plans>1) hints.push('Totals combine '+report.plans+' plans.')
  if (totals?.import) hints.push(quantity(totals.import,'import')+' planned.')
  if (totals?.forget) hints.push(quantity(totals.forget,'resource')+' to remove from state.')
  if (totals && replacements && !model.partial) hints.push(quantity(replacements,'replacement')+
    (replacements===1?' counts':' count')+' toward both add and destroy.')
  if (hints.length) content.append(el('p','plan-hint',hints.join(' ')))
  if (rows.length) {
    count.setAttribute('aria-live','polite')
    bar.append(count)
    if (rows.length>6) bar.append(search)
    bar.append(modes)
    view.id='plan-resources'
    content.append(bar,view,more)
    draw()
  } else {
    const empty=model.noChanges && status==='success'
    const message=empty?'No resource changes planned':'No resource details found. Check the job log.'
    content.append(marked('div','plan-empty',message,empty?'check-circle':'info'))
  }
  host.replaceChildren(content)

  function draw(append=false) {
    const filtered=matchResources(rows,filter,search.value)
    for (const item of cards.querySelectorAll('button')) item.setAttribute('aria-pressed',String(item.dataset.filter===filter))
    graphButton.setAttribute('aria-pressed',String(graph))
    listButton.setAttribute('aria-pressed',String(!graph))
    count.textContent=filtered.length===rows.length?quantity(rows.length,'resource'):
      filtered.length+' of '+quantity(rows.length,'resource')
    more.hidden=filtered.length<=limit
    more.textContent='Show '+Math.min(pageSize,Math.max(0,filtered.length-limit))+' more'
    if (!filtered.length) {
      const empty=el('div','plan-empty','No matching resources')
      empty.append(reset)
      view.replaceChildren(empty)
      return
    }
    if (!append) {
      groups.clear()
      const list=el('div',graph?'plan-graph':'plan-list')
      list.setAttribute('role','group')
      list.setAttribute('aria-label',graph?'Resources by module':'Resource addresses')
      view.replaceChildren(list)
    }
    appendResources(view.firstChild,groups,filtered.slice(append?limit-pageSize:0,limit),graph)
  }
}

export function planButton(job,sha,read,explain) {
  // Reopening the same job shares both an in-flight read and a completed
  // report. A refresh of the MR discards this view and its local state.
  let result
  const launch=button('View plan',open,'report-toggle plan-open')
  launch.prepend(icon('graph'))
  launch.setAttribute('aria-haspopup','dialog')
  launch.title='View Terraform plan for '+job.name
  function open() {
    const dialog=el('dialog','plan-dialog')
    dialog.setAttribute('aria-labelledby','plan-title')
    const box=el('div','plan-frame')
    const header=el('div','plan-head')
    const logo=marked('span','plan-logo',null,'stack')
    const label=el('div','plan-heading')
    const title=el('h2',null,'Terraform plan')
    title.id='plan-title'
    const sub=el('div','plan-meta')
    const name=el('span','clip',job.name)
    name.title=job.name
    sub.append(name)
    if (sha) sub.append(marked('code',null,sha.slice(0,8),'git-commit'))
    label.append(title,sub)
    const [state,tone,glyph]=pipelineState(job.status)
    const badge=chip('Job '+state.toLowerCase(),tone,glyph)
    const close=button('',()=>dialog.close(),'plan-close')
    close.append(icon('x'))
    close.autofocus=true
    close.setAttribute('aria-label','Close plan')
    header.append(logo,label,badge,close)
    const host=el('div','plan-body')
    const status=el('div','plan-notice')
    status.setAttribute('role','status')
    const footer=el('div','plan-foot')
    const log=button('Open job log',webClick(job.url),'report-link')
    log.append(icon('link-external'))
    footer.append(log)
    if (job.status==='failed') {
      const ask=button('Explain failure',()=>{dialog.close();explain()},'explain-job')
      ask.prepend(icon('code-review'))
      footer.append(ask)
    } else footer.append(marked('small',null,'Values hidden','shield-check'))
    box.append(header,host,status,footer)
    dialog.append(box)
    launch.closest('.pipeline-report').append(dialog)
    dialog.addEventListener('close',()=>dialog.remove(),{once:true})
    dialog.onclick=event=>{if (event.target===dialog) dialog.close()}
    dialog.showModal()
    load()
    async function load() {
      const pending=marked('div','plan-empty','Reading plan…','sync')
      pending.setAttribute('role','status')
      host.replaceChildren(pending)
      try {
        result??=read()
        const report=await result
        if (dialog.open) displayReport(host,report,job.status)
      } catch(error) {
        result=null
        if (!dialog.open) return
        const failed=marked('div','plan-warning',error.message || 'Plan unavailable.','alert')
        failed.append(button('Retry',load,'report-link'))
        host.replaceChildren(failed)
      }
    }
  }
  return launch
}
