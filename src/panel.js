import {icon} from './icons.js'
import {age,initials,pipelineState,quantity,tone} from './appearance.mjs'
import {providers,groups,createInbox,filterInbox,itemTime,pipelinePages,statusInfo} from './inbox.mjs'
import {followWorkspace} from './follow.mjs'
import {setupPanel} from './setup.js'

const $ = selector => document.querySelector(selector)
let editor=false
const state={gitlab:createInbox(),github:createInbox()}
const data={}
const pending=new Set()
const labels={assigned:'Assignee',created:'Author',mentioned:'Mentions',review:'Reviewer'}
let provider='gitlab'
let focusBeforeReview
let reader
let readerLoad
let opening=false
let navigation=0
let environment=0
let chosen=false
let followed=null,follower,scopeKey,scopeUnavailable=false
const rendered=new Map()

async function showItem(item,message='') {
  if (reader?.busyReview()) return
  setup.close()
  chosen=true
  const id=++navigation
  reader??=await loadReader()
  if (id!==navigation) return
  provider=item.provider
  state[provider].kind=item.kind
  return reader.openReview(item,force=>{
    if (force || !data[provider] || Date.now()-data[provider].stamp>=270000) refresh(force)
    else if (!focusBeforeReview?.isConnected) draw()
    loadChecks()
  },'overview',message)
}

function loadReader() {
  readerLoad??=import('./review.js').catch(error=>{
    readerLoad=null
    throw error
  })
  return readerLoad
}

async function selectItem(button,item) {
  if (opening) return
  focusBeforeReview=button
  if (editor) return showItem(item)
  opening=true
  button.setAttribute('aria-busy','true')
  const key=scopeKey
  const open=()=>orca.plugin.request('desk.open',{url:item.url,scopeKey:key},{timeoutMs:18000})
  try {
    let result=await open()
    if (result.stale && key===scopeKey) {
      await refresh()
      if (key!==scopeKey) return
      result=await open()
    }
    if (result.changed) return follower?.check()
    if (result.opened || key!==scopeKey) return
    await showItem(item,result.error)
  } catch {
    if (key===scopeKey) await showItem(item,'The tab is unavailable. Showing details in the sidebar.')
  } finally {
    opening=false
    button.removeAttribute('aria-busy')
  }
}

async function openDesk() {
  if (opening || editor) return
  const button=$('#open-desk')
  const key=scopeKey
  opening=true
  button.setAttribute('aria-busy','true')
  try {
    const result=await orca.plugin.request('desk.openTab',{provider,scopeKey:key},{timeoutMs:18000})
    if (result.changed) return follower?.check()
    if (result.opened) showWarnings()
    else if (key===scopeKey) errorMessage(result.error)
  } catch {
    if (key===scopeKey) errorMessage('Could not open Review Desk. Try again.')
  } finally {
    opening=false
    button.removeAttribute('aria-busy')
  }
}

function node(tag,cls,text) {
  const el=document.createElement(tag)
  if (text!=null) el.textContent=text
  if (cls) el.className=cls
  return el
}
const fullDate=new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeStyle:'short'})
function clock(stamp) {
  return new Date(stamp).toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
}
function projectNames(projects) {
  const seen=new Set(),duplicates=new Set()
  for (const path of projects) {
    const name=path.split('/').pop()
    if (seen.has(name)) duplicates.add(name)
    seen.add(name)
  }
  return path=>{
    const parts=path.split('/')
    return duplicates.has(parts.at(-1))?parts.slice(-2).join('/'):parts.at(-1)
  }
}
function populate(select,values,empty,selected) {
  const options=[...values]
  if (selected && !values.includes(selected)) options.unshift(selected)
  const key=JSON.stringify(options)
  if (select.dataset.values!==key) {
    select.replaceChildren(new Option(empty,''),...options.map(v=>new Option(v,v)))
    select.dataset.values=key
  }
  select.value=selected
  select.title=selected || empty
}
function badge(item) {
  const [label,help]=statusInfo(item)
  const pill=node('span','status '+item.lane)
  pill.title=help
  pill.append(node('i'),node('span',item.kind==='work'?'clip':'review-label',label))
  return pill
}
const checks=[
  ['failed','Failed','rose','x-circle'],['running','Running','ochre','clock'],
  ['success','Passed','aqua','check-circle'],['manual','Manual','ochre','alert'],
  ['other','Other','muted','circle-slash']
]
function indicators(el,item) {
  el.replaceChildren()
  const tag=(text,title,tint,glyph,cls)=>{
    const label=node('span','signal '+cls+' '+tint)
    label.title=title
    label.setAttribute('aria-label',title)
    label.append(icon(glyph),node('span',null,text))
    el.append(label)
  }
  if (item.unread) tag('+'+item.unread,quantity(item.unread,'unread comment'),'blue','comment-discussion','unread')
  if (item.kind==='reviews') {
    const [text,color,glyph]=pipelineState(item.ci || 'loading')
    tag(text,'CI/CD · '+text,color,glyph,'ci')
  }
}
function activityBar(activity,f) {
  const bar=$('#activity')
  const old=bar.contains(document.activeElement)?document.activeElement.dataset.filter:null
  const result=data[provider]
  const syncing=!result?.stamp || result.partial
  bar.replaceChildren()
  function toggle(key,text,color,glyph,count,title,pressed) {
    const btn=node('button',color)
    btn.dataset.filter=key
    btn.setAttribute('aria-pressed',Boolean(pressed))
    btn.setAttribute('aria-label',text+' '+count)
    btn.title=title
    btn.append(icon(glyph),node('span',null,text),node('b',null,count))
    btn.onclick=()=>{
      if (key==='unread') f.unread=!f.unread
      else f.ci=f.ci===key?'':key
      filter()
      bar.querySelector('[data-filter="'+key+'"]')?.focus({preventScroll:true})
    }
    bar.append(btn)
  }
  const {unread,threads,ci}=activity
  toggle('unread','Unread','blue','comment-discussion',syncing?'…':unread,
    syncing?'Syncing comment counts':quantity(unread,'unread comment')+' across '+quantity(threads,'item'),f.unread)
  if (state[provider].kind==='reviews') {
    const label=node('span','ci-label','CI/CD')
    label.title=provider==='gitlab'?'Latest pipeline for each merge request':'Checks on the latest pull request commit'
    bar.append(label)
    for (const [key,text,color,glyph] of checks) {
      if (!ci[key] && f.ci!==key && (key==='manual' || key==='other')) continue
      const title=key==='other'?'Canceled, skipped, missing, or unknown checks':text
      toggle(key,text,color,glyph,syncing?'…':ci[key] || 0,title+' · '+(ci[key] || 0),f.ci===key)
    }
    if (ci.loading && !syncing) {
      const status=node('span','ci-loading',ci.loading)
      status.prepend(icon('sync'))
      status.title='Checking CI for '+quantity(ci.loading,'item')
      bar.append(status)
    }
  }
  if (old) bar.querySelector('[data-filter="'+old+'"]')?.focus({preventScroll:true})
}
function renderCard(item,shortRepo,filter) {
  const board=filter.view==='board'
  const timeStamp=itemTime(item,filter.role)
  const button=node('button',board?'card':'item row-grid')
  const isReview=item.kind==='reviews'
  const name=isReview ? (item.draft?'git-pull-request-draft':providers[provider].icon) : item.type==='Task'?'tasklist':'issue-opened'
  const mark=node('span','item-icon '+(item.draft?'draft':isReview?'merge':'issue'))
  mark.append(icon(name))
  mark.title=item.type
  const stamp=Date.parse(timeStamp)
  const when=node('time','when',age(stamp) || '–')
  if (Number.isFinite(stamp)) when.title=fullDate.format(stamp)
  const summary=node('span','subject')
  const headline=node('span','headline',item.title)
  const desc=node('span','description')
  const repo=node('span','clip',shortRepo(item.repo))
  repo.title=item.repo
  const signals=node('span','signals')
  indicators(signals,item)
  rendered.set(item,signals)
  desc.append(repo,node('span','ref',item.ref),signals)
  if (filter.role==='mentioned' && item.mentionBy) desc.append(node('span','clip mention','@'+item.mentionBy+' mentioned you'))
  else if (filter.role==='all' && !board) {
    const roles=node('span','roles')
    for (const role of item.roles) {
      const glyph=icon({assigned:'person',created:'pencil',mentioned:'mention',review:'eye'}[role])
      glyph.dataset.role=role
      glyph.setAttribute('aria-label',labels[role])
      roles.append(glyph)
    }
    roles.title=item.roles.map(k=>labels[k]).join(' · ')
    desc.append(roles)
  }
  const text=node('span','text')
  text.append(headline,desc)
  summary.append(mark,text)
  const author=node('span','byline author-col')
  const avatar=node('span','avatar '+tone(item.author),initials(item.author))
  avatar.setAttribute('aria-hidden','true')
  author.append(avatar,node('span','clip',item.author))
  author.title='@'+item.author
  if (board) {
    const meta=node('span','card-meta')
    meta.append(author,when)
    button.append(summary)
    if (isReview?item.lane==='blocked':item.status) button.append(badge(item))
    button.append(meta)
  } else {
    const status=node('span','state-col')
    status.append(badge(item))
    button.append(summary,status,author,when)
  }
  button.title=item.title+'\n'+item.repo+' '+item.ref+(editor?'':' · Open in tab')
  button.onclick=()=>selectItem(button,item).catch(e=>errorMessage(e.message))
  return button
}
function errorMessage(text) {
  $('#errors').hidden=!text
  $('#errors').textContent=text || ''
}
function showWarnings() {
  const result=data[provider]
  const error=result?.error?providers[provider].name+' · '+result.error+(result.stamp?' (showing previous results)':''):''
  const scopeNotice=scopeUnavailable?'Workspace unavailable. Retrying automatically.':''
  errorMessage([scopeNotice,error,result?.notice,state[provider].kind==='reviews' && result?.ciError].filter(Boolean).join(' '))
}
function board(main,items,shortRepo,filter) {
  const nav=$('.jumps')
  const groupsForKind=groups[state[provider].kind]
  for (const [key,label] of Object.entries(groupsForKind)) {
    const section=node('section',key)
    const rows=items.filter(c=>c.lane===key)
    const heading=node('h3')
    if (filter===state[provider].reviews) heading.title=statusInfo({kind:'reviews',lane:key})[1]
    heading.append(node('i'),label,node('b','count',rows.length))
    section.append(heading,...rows.map(c=>renderCard(c,shortRepo,filter)))
    if (!rows.length) section.append(node('div','none','No items'))
    main.append(section)
    const shortcut=node('button',key)
    shortcut.append(node('i'),label+' '+rows.length)
    shortcut.onclick=()=>main.scrollTo(section.offsetLeft-12,0)
    nav.append(shortcut)
  }
}
function draw() {
  const p=providers[provider]
  const s=state[provider]
  const f=s[s.kind]
  const result=data[provider]
  const locating=!editor && scopeKey===undefined
  const busy=locating || pending.has(provider)
  const {items,projects,types,counts,roleCounts,activity}=filterInbox(result?.items || [],provider,s)
  const shortRepo=projectNames(projects)
  const count=n=>result?.items ? result.partial?(n?n+'+':'…'):String(n??0) : '–'
  const filtered=!!(f.search || f.type || (!followed && s.project) || f.role!=='all' || f.ci || f.unread)
  for (const b of $('#sources').children) {
    b.setAttribute('aria-pressed',b.dataset.key===provider)
    b.disabled=locating || (!!followed && b.dataset.key!==provider)
    b.title=locating?'Checking workspace…':b.disabled?'The sidebar follows this repository. Switch platforms in the Review Desk tab.':providers[b.dataset.key].name
  }
  for (const b of $('#view').children) b.setAttribute('aria-pressed',b.dataset.key===f.view)
  $('#platform').textContent=p.name
  $('#user').textContent=result?.login || p.name
  $('#avatar').textContent=initials(result?.login || p.name)
  $('#avatar').className='avatar '+tone(result?.login || p.name)
  $('#review-icon').replaceChildren(icon(p.icon))
  for (const b of $('#kind').children) {
    const key=b.dataset.key
    b.setAttribute('aria-pressed',key===s.kind)
    b.querySelector('.label').textContent=p[key]
    b.querySelector('b').textContent=count(counts[key])
  }
  for (const b of $('#roles').children) {
    const key=b.dataset.key
    b.hidden=key==='review' && s.kind!=='reviews'
    b.setAttribute('aria-pressed',key===f.role)
    b.title=b.querySelector('.label').textContent
    b.querySelector('b').textContent=count(roleCounts[key])
    b.setAttribute('aria-label',b.title+' · '+count(roleCounts[key]))
  }
  populate($('#project'),followed?[s.project]:projects,'All projects',s.project)
  $('#project').disabled=locating || !!followed
  $('.project-picker').classList.toggle('following',!!followed)
  $('.project-picker').title=followed?'Following repository · '+s.project:''
  $('#project-name').textContent=locating?'Checking…':s.project?shortRepo(s.project):'All projects'
  populate($('#type'),types,'All types',f.type)
  $('.type-picker').hidden=types.length<2 && !f.type
  $('#type-name').textContent=f.type || 'All types'
  if ($('#search').value!==f.search) $('#search').value=f.search
  $('#title').textContent=p[s.kind]
  $('#summary').textContent=count(items.length)
  $('#time').textContent=result?.partial?'Syncing remaining items…':busy?'Syncing…':result?.stamp?'Updated '+clock(result.stamp):'Not synced'
  $('#compact-status').textContent=(result?.login?'@'+result.login+' · ':'')+$('#time').textContent
  $('#refresh').disabled=busy
  $('#open-desk').disabled=locating
  $('#reset').hidden=!filtered
  $('#sort span').replaceChildren(icon(f.ascending?'sort-asc':'sort-desc'))
  $('#sort').title=f.ascending?'Oldest first. Click for newest first.':'Newest first. Click for oldest first.'
  activityBar(activity,f)
  showWarnings()
  const main=$('main')
  rendered.clear()
  main.replaceChildren()
  main.setAttribute('aria-busy',busy)
  main.className=f.view==='board' && items.length?'board':'list'
  $('.jumps').replaceChildren()
  $('#columns').hidden=f.view==='board' || !items.length
  if (items.length) {
    if (f.view==='board') board(main,items,shortRepo,f)
    else main.append(...items.map(c=>renderCard(c,shortRepo,f)))
  } else {
    const empty=node('div','empty')
    if (busy) empty.append(icon('sync'),node('b',null,locating?'Checking workspace…':'Loading '+p.name+'…'))
    else if (result?.error) {
      const retry=node('button','link','Retry')
      retry.onclick=()=>refresh(true)
      const settings=node('button','link','Check setup')
      settings.onclick=()=>setup.open()
      empty.append(icon('alert'),node('b',null,'Could not load items'),retry,settings)
    } else if (filtered) {
      const clear=node('button','link','Clear filters')
      clear.onclick=reset
      empty.append(icon('filter'),node('b',null,'No matching items'),clear)
    } else empty.append(icon('check-circle'),node('b',null,'No open '+p[s.kind].toLowerCase()+(followed?' in this repository':'')))
    main.append(empty)
  }
}
// An intermediate page is clickable while the worker finishes pagination.
// It must never replace a complete snapshot or be treated as a final count.
orca.plugin.on?.('desk.partial',({login,items})=>{
  if (!pending.has('gitlab') || (data.gitlab?.stamp && data.gitlab.login===login)) return
  data.gitlab={login,items,partial:true}
  if (provider==='gitlab' && state.gitlab.kind==='reviews') draw()
})
function applyActivity(source,result,updates) {
  if (!result?.index || data[source]!==result) return
  for (const update of updates) {
    const item=result.index.get(update.url)
    if (!item) continue
    if (update.ci) item.ci=update.ci
    if (update.readKey && item.readKey===update.readKey && item.commentCount===update.commentCount &&
        update.readAt>=item.readAt && update.unread<=item.unread) {
      item.unread=update.unread
      item.readAt=update.readAt
    }
    const el=rendered.get(item)
    if (el) indicators(el,item)
  }
  if (provider!==source) return
  const f=active()
  if (f.unread || f.ci) draw()
  else {
    activityBar(filterInbox(result.items,source,state[source]).activity,f)
    showWarnings()
  }
}
orca.plugin.on?.('desk.read',update=>{
  reader?.syncRead(update)
  for (const key of Object.keys(data)) {
    if (data[key]?.index?.has(update.url)) applyActivity(key,data[key],[update])
  }
})
async function loadChecks() {
  const result=data.gitlab
  if (provider!=='gitlab' || state.gitlab.kind!=='reviews' || !result?.index ||
      result.checking || result.ciError || result.error || document.hidden || !$('#mr').hidden ||
      pending.has('gitlab') || Date.now()-result.stamp>=270000) return
  result.pages??=pipelinePages(result.items)
  result.checking=true
  try {
    while (data.gitlab===result && provider==='gitlab' && state.gitlab.kind==='reviews' &&
        !document.hidden && $('#mr').hidden) {
      const path=followed?.repo.toLowerCase()
      const batch=result.pages.find(b=>!b.done && (!path || b.projects.has(path)))
      if (!batch) break
      const page=await orca.plugin.request('desk.ci',{stamp:result.stamp,offset:batch.offset},{timeoutMs:50000})
      if (data.gitlab!==result) return
      if (page.stale) {
        if (provider==='gitlab') refresh()
        else result.stamp=0
        return
      }
      if (page.error || !Array.isArray(page.updates)) throw Error(page.error || 'Refresh the list.')
      if (page.warning) result.notice=page.warning
      batch.done=true
      applyActivity('gitlab',result,page.updates)
    }
  } catch (error) {
    result.ciError='Some CI results are unavailable. '+error.message
    applyActivity('gitlab',result,result.items.filter(c=>c.kind==='reviews' && !c.ci).map(c=>({url:c.url,ci:'unknown'})))
  } finally {result.checking=false}
}
async function refresh(force=false) {
  const source=provider
  const start=environment
  if (pending.has(source)) return
  pending.add(source)
  draw()
  if (editor && source==='gitlab' && state.gitlab.kind==='reviews' && !reader) {
    loadReader().catch(()=>{}) // Retry on selection if loading the local module failed.
  }
  try {
    const items=[]
    let stamp=0,warning
    for (;;) {
      const result=await orca.plugin.request('reviews',{provider:source,force,offset:items.length,stamp},{timeoutMs:120000})
      if (environment!==start) return
      if (result.error) {
        if (result.reset) delete data[source]
        throw Error(result.error)
      }
      if (result.warning) warning=result.warning
      stamp=result.stamp
      items.push(...result.items)
      if (items.length>=result.total) {
        data[source]={items,stamp,login:result.login,error:warning,notice:result.notice,
          index:new Map(items.map(c=>[c.url,c]))}
        break
      }
    }
  } catch(error) {
    if (environment!==start) return
    const previous=data[source]?.partial?null:data[source]
    data[source]={...previous,error:error.message || 'Request failed'}
  }
  finally {
    pending.delete(source)
    if (environment!==start && source===provider) refreshIfNeeded()
    else if (source===provider) {
      draw()
      loadChecks()
      setup.sync()
    }
  }
}
function filter() {
  draw()
  $('main').scrollTo(0,0)
  loadChecks()
}
function reset() {
  const s=state[provider]
  s.project=followed?.repo || ''
  Object.assign(s[s.kind],{role:'all',search:'',type:'',unread:false,ci:''})
  filter()
}
function active() {
  const s=state[provider]
  return s[s.kind]
}
for (const slot of document.querySelectorAll('[data-icon]')) slot.append(icon(slot.dataset.icon))
for (const b of $('#view').children) b.onclick=()=>{active().view=b.dataset.key;filter()}
for (const b of $('#kind').children) b.onclick=()=>{state[provider].kind=b.dataset.key;filter()}
for (const b of $('#roles').children) b.onclick=()=>{
  active().role=active().role===b.dataset.key?'all':b.dataset.key
  filter()
}
for (const b of $('#sources').children) b.onclick=()=>{
  if (followed || provider===b.dataset.key) return
  chosen=true
  provider=b.dataset.key
  filter()
  if (!data[provider] || Date.now()-(data[provider].stamp || 0)>=270000) refresh()
}
$('#type').onchange=e=>{active().type=e.target.value;filter()}
$('#project').onchange=e=>{
  if (followed) return
  const s=state[provider]
  s.project=e.target.value
  s.work.type=s.reviews.type=''
  filter()
}
$('#sort').onclick=()=>{active().ascending=!active().ascending;filter()}
let searchFrame
$('#search').oninput=e=>{
  active().search=e.target.value
  cancelAnimationFrame(searchFrame)
  searchFrame=requestAnimationFrame(filter)
}
$('#refresh').onclick=()=>editor?refresh(true):follower?.refresh()
$('#open-desk').onclick=openDesk
$('#reset').onclick=reset
document.addEventListener('keydown',e=>{
  if ($('#setup').open) return
  if (e.key==='Escape' && focusBeforeReview && !$('#mr').hidden) {
    const last=focusBeforeReview
    queueMicrotask(()=>{if ($('#mr').hidden) last.focus()})
  }
  if (e.key==='/' && $('#mr').hidden && !e.metaKey && !e.ctrlKey && !e.altKey && !e.target.matches('input,select,textarea')) {
    e.preventDefault()
    $('#search').focus()
  }
})
function applyScope({key='',project=null,unavailable=false},force,resumed) {
  // A temporary lookup failure for the same focus should not replace a
  // known repository with unrelated projects.
  if (unavailable && (!key || scopeKey===key)) {
    project=followed
    key=scopeKey ?? key
  }
  const changed=scopeKey!==key || followed?.provider!==project?.provider || followed?.repo!==project?.repo
  if (changed && reader?.busyReview()) return
  if (changed) {
    ++navigation
    if (!$('#mr').hidden) reader?.hideReview()
    scopeKey=key
    followed=project
    const previous=state[provider]
    for (const [source,s] of Object.entries(state)) {
      s.project=source===project?.provider?project.repo:''
      s.work.type=s.reviews.type=''
    }
    if (project) {
      provider=project.provider
      state[provider].kind=previous.kind
    }
  }
  const warningChanged=scopeUnavailable!==unavailable
  scopeUnavailable=unavailable
  if (changed) filter()
  else if (warningChanged) showWarnings()
  if (force) refresh(true)
  else if (changed || resumed) refreshIfNeeded()
}
function refreshIfNeeded() {
  if (document.hidden || !window.innerWidth || !window.innerHeight || !$('#mr').hidden) return
  if (Date.now()-(data[provider]?.stamp || 0)>=270000) refresh()
  else loadChecks()
}
async function start(){
  let opened=false
  const {surface}=await orca.plugin.request('desk.surface',{})
  editor=surface==='editor'
  if (editor) {
    for (const key of Object.keys(state)) state[key]=createInbox(true)
    document.body.classList.add('editor')
    // Leave blank + menu documents untouched so Orca can discard them on close.
    const {content}=await orca.document.get()
    const marker=content.kind==='text'?content.text.trim():''
    if (marker==='github') provider='github'
    if (['github','gitlab'].includes(marker)) chosen=true
    if (/^review-desk:[0-9a-f-]{36}$/.test(marker)) {
      const take=async()=>{
        const target=await orca.plugin.request('desk.take',{marker,busy:Boolean(reader?.busyReview())})
        const {item}=target
        if (item) {
          opened=true
          focusBeforeReview=null
          await showItem(item)
        } else if (target.inbox && !reader?.busyReview()) {
          ++navigation
          focusBeforeReview=null
          if (!$('#mr').hidden) reader?.hideReview()
          if (target.provider) {provider=target.provider;chosen=true}
          opened=true
          draw()
          refreshIfNeeded()
        }
      }
      orca.plugin.on('desk.navigate',event=>{
        if (event.marker===marker) take().catch(e=>errorMessage(e.message))
      })
      await take()
    }
    if (!opened) refresh()
    document.addEventListener('visibilitychange',refreshIfNeeded)
  } else {
    $('#open-desk').hidden=false
    draw()
    follower=followWorkspace(orca,applyScope)
  }
  if (!opened) setup.start()
  setInterval(refreshIfNeeded,300000)
}
const setup=setupPanel(orca,tools=>{
  if (!chosen && !followed && !tools.glab.location && tools.gh.location && provider==='gitlab') {
    provider='github'
    state.github.kind=state.gitlab.kind
    filter()
    refreshIfNeeded()
  }
})
orca.plugin.on?.('desk.environmentChanged',()=>{
  ++environment
  ++navigation
  delete data.gitlab
  delete data.github
  if (!reader?.busyReview()) reader?.hideReview()
  scopeKey=undefined
  followed=null
  draw()
  if (editor) refreshIfNeeded()
  else follower?.refresh()
  setup.sync()
})
start().catch(error=>errorMessage(error.message))
