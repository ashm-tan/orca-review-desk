import {providers} from './inbox.mjs'
import {icon} from './icons.js'
import {el,button,chip,headline,introduction,mergeChecks,commentFormatter,facts,threadView,updateParticipants} from './review-content.js'
import {mergeState,quantity} from './appearance.mjs'
import {reviewLink} from './review-links.mjs'
import {webClick} from './web.js'
const root = document.getElementById('mr')
const $ = selector=>root.querySelector(selector)
const confirmations={approve:'Confirm approval',merge:'Confirm merge'}
let current
async function request(ctx,name,input={}) {
  const options={timeoutMs:110000,signal:ctx.controller.signal}
  const call=()=>orca.plugin.request((ctx.mr?'mr.':'work.')+name,{url:ctx.item.url,force:ctx.force,...input},options)
  let result=await call()
  // Orca can reap the worker while a view is idle. Rehydrate a missing list
  // once for reads only. Never replay a preparation or confirmation.
  if (result.stale && !input.warm && (name==='detail' || name==='discussions')) {
    const list=await orca.plugin.request('reviews',{provider:ctx.item.provider},options)
    if (list.error) throw Error(list.error)
    result=await call()
  }
  if (result.error) throw Error(result.error)
  return result
}
function dispose() {
  current?.controller.abort()
  current=null
}
function close() {
  if (current?.writing) return
  const refresh=current?.refresh
  hideReview()
  refresh?.(false)
}
export function hideReview() {
  dispose()
  root.hidden=true
  root.replaceChildren()
  document.body.classList.remove('reading')
}
export function busyReview() {
  return Boolean(current?.writing || $('.confirm, .plan-dialog[open]'))
}
export function syncRead(update) {
  const item=current?.item
  if (!item || item.url!==update.url || item.readKey!==update.readKey || item.commentCount!==update.commentCount) return
  item.unread=0
  item.readAt=update.readAt
  $('.new-count')?.remove()
  $('.mark-read')?.remove()
}
function alertUser(ctx,message,ok=false) {
  if (current!==ctx) return
  const msg=$('.notice')
  msg.textContent=message
  msg.classList.toggle('ok',ok)
}
function agentMenu(ctx) {
  const menu=el('details','ask-menu')
  const summary=el('summary',null,'Ask AI')
  summary.append(icon('chevron-down'))
  const choices=el('div','ask-choices')
  const type=ctx.mr?'MR':'PR'
  for (const [task,label,glyph] of [['explain','Explain '+type,'comment-discussion'],
    ['review','Review '+type,'code-review'],['failure','Explain failure','x-circle']]) {
    const choice=button(label,()=>{menu.open=false;askAgent(ctx,task)})
    choice.dataset.task=task
    choice.disabled=true
    choice.prepend(icon(glyph))
    choices.append(choice)
  }
  menu.append(summary,choices)
  document.addEventListener('pointerdown',event=>{
    if (menu.open && !menu.contains(event.target)) menu.open=false
  },{signal:ctx.controller.signal})
  return menu
}
function updateAssistant(ctx) {
  if (ctx!==current) return
  const sha=ctx.mr?ctx.info?.sha:ctx.item.headSha
  for (const choice of root.querySelectorAll('[data-task]')) {
    choice.hidden=choice.dataset.task==='failure' && !(ctx.failedJob ||
      (ctx.info?.pipeline || ctx.item.ci)==='failed')
    choice.disabled=ctx.writing || !sha
    choice.title=sha?'Review the request before starting a new agent':'Waiting for the review commit'
  }
}
async function askAgent(ctx,task) {
  if (ctx!==current || busyReview()) return
  const sha=ctx.mr?ctx.info?.sha:ctx.item.headSha
  const choice=$('[data-task="'+task+'"]')
  ctx.writing=true
  updateAssistant(ctx)
  alertUser(ctx,'Checking the active workspace…')
  try {
    const info=await orca.plugin.request('desk.agent.prepare',{task,sha,url:ctx.item.url},{timeoutMs:18000})
    if (current!==ctx) return
    if (info.error) throw Error(info.error)
    alertUser(ctx,'')
    const overlay=el('div','confirm')
    const dialog=el('section','decision ai-decision')
    dialog.setAttribute('role','alertdialog')
    dialog.setAttribute('aria-modal','true')
    dialog.setAttribute('aria-label',choice.textContent)
    function dismiss() {
      overlay.remove()
      for (const child of root.children) child.inert=false
      $('.ask-menu summary')?.focus()
    }
    const cancel=button('Cancel',dismiss,'cancel')
    const start=button('Start '+info.agent,async event=>{
      if (!event.isTrusted || ctx!==current || ctx.writing || !overlay.isConnected) return
      ctx.writing=true
      dismiss()
      updateAssistant(ctx)
      alertUser(ctx,'Starting '+info.agent+'…')
      try {
        const result=await orca.plugin.request('desk.agent.launch',{token:info.token},{timeoutMs:30000})
        alertUser(ctx,result.error || result.message,!result.error)
      } catch {
        alertUser(ctx,'Agent startup is unconfirmed. Check the workspace tabs before retrying.')
      } finally {ctx.writing=false;updateAssistant(ctx)}
    },'start-agent')
    const actions=el('div','bar')
    actions.append(cancel,start)
    const ref=el('code',null,ctx.item.repo+' '+ctx.item.ref+' · '+sha.slice(0,12))
    ref.title=info.url
    dialog.append(el('h3',null,choice.textContent+' with '+info.agent+'?'),ref,
      el('p',null,'Start a new agent in '+info.workspace+'.'),
      el('p','agent-note','Only the review link, revision and task are sent. The agent is asked to inspect remote data read-only and reply in Orca. Its own permissions still apply.'),actions)
    overlay.append(dialog)
    for (const child of root.children) child.inert=true
    root.append(overlay)
    cancel.focus()
  } catch(error) {alertUser(ctx,error.message)}
  finally {ctx.writing=false;updateAssistant(ctx)}
}
function layout(ctx) {
  const {item}=ctx
  const head=el('div','mr-head')
  const bar=el('div','bar')
  const github=item.provider==='github'
  const link=button(item.repo+(github?'':' '+item.ref)+' ↗',webClick(item.url),'project')
  link.title=item.url
  const back=button('Back',close,'back')
  back.prepend(icon('chevron-left'))
  const reload=button('Refresh',()=>openReview(item,ctx.refresh,ctx.tab,'',true),'reload')
  reload.prepend(icon('sync'))
  bar.append(back,link)
  if (reviewLink(item)) bar.append(agentMenu(ctx))
  bar.append(reload)
  const title=el('h3',null,item.title)
  title.title=item.title
  const platform=providers[item.provider]
  const mark=el('span','source-mark')
  mark.append(icon(item.provider==='gitlab'?'gitlab':'mark-github'),document.createTextNode(platform.name))
  bar.insertBefore(mark,link)
  head.append(bar,title,el('div','branchline','Loading '+platform.name+'…'))
  const tabs=el('div','tabs')
  const pages=[['overview',github?'Conversation':'Overview'],['comments','Comments']]
  if (ctx.mr) pages.push(['pipeline','Pipeline'])
  if (github && item.kind==='reviews') pages.push(['checks','Checks'])
  if (item.kind==='reviews') pages.push(['changes','Changes'])
  for (const [name,text] of pages) {
    const external=name==='changes' || name==='checks'
    const tab=button(text+(external?' ↗':''),external?webClick(reviewLink(item,name)):()=>show(ctx,name))
    if (external) tab.title='Open '+text.toLowerCase()+' on '+platform.name+'. Shift-click for the system browser.'
    tab.dataset.tab=name
    tab.prepend(icon({overview:ctx.mr?'mr':item.kind==='reviews'?'git-pull-request':'issue-opened',
      comments:'comment-discussion',pipeline:'workflow',checks:'workflow',changes:'file-diff'}[name]))
    tab.append(el('b'))
    if (name==='comments' && item.unread) {
      const count=el('span','new-count','+'+item.unread)
      count.title=quantity(item.unread,'unread comment')
      tab.append(count)
    }
    tabs.append(tab)
  }
  const notice=el('div','notice')
  notice.setAttribute('role','status')
  root.replaceChildren(head,tabs,notice,el('div','mr-body'),el('div','mr-actions'))
}
function actions(ctx) {
  const m=ctx.info
  const bar=$('.mr-actions')
  const approve=button(m.approved?'Approved':'Approve',()=>prepare(ctx,'approve'),'approve')
  const merge=button('Merge',()=>prepare(ctx,'merge'),'merge')
  const status=chip(...mergeState(m))
  status.classList.add('mr-status')
  status.title=m.status || status.textContent
  approve.disabled=!m.canApprove || ctx.writing
  merge.disabled=!m.canMerge || ctx.writing
  approve.title=m.canApprove?'Approve this commit after confirmation':m.approved?'You already approved this revision':'This revision or your GitLab permissions prevent approval.'
  merge.title=m.canMerge?'Confirm before merging into '+m.target:'Requires merge access and a mergeable revision.'
  bar.replaceChildren(status,approve,merge)
}
export async function openReview(item,refresh,tab='overview',message='',force=false) {
  if (busyReview()) return
  dispose()
  const ctx={item,refresh,tab,force,scroll:{},mr:item.kind==='reviews' && item.provider==='gitlab',controller:new AbortController(),page:1,notes:[],more:true}
  if (item.unread) ctx.unreadAt=item.readAt
  current=ctx
  root.dataset.provider=item.provider
  root.hidden=false
  document.body.classList.add('reading')
  layout(ctx)
  if (message) alertUser(ctx,message,force)
  try {
    let result=await request(ctx,'detail',ctx.mr && !force && tab==='overview'?{preview:true}:{})
    if (ctx!==current) return
    if (result.preview) {
      ctx.snapshot=result.preview
      $('.branchline').textContent='Preview · Checking latest content and permissions…'
      $('[data-tab=comments] b').textContent=ctx.snapshot.comments??''
      if (ctx.tab==='overview') await show(ctx,'overview',true)
      result=await request(ctx,'detail')
    }
    if (ctx!==current) return
    ctx.info=result.info
    ctx.snapshot=null
    ctx.revision=result.revision
    const m=ctx.info
    updateAssistant(ctx)
    $('h3').title=$('h3').textContent=m.title
    if (item.provider==='github') $('h3').append(el('span','ref-number',' '+item.ref))
    headline(ctx,$('.branchline'))
    $('[data-tab=comments] b').textContent=m.comments??''
    if (ctx.mr) {
      $('[data-tab=changes] b').textContent=m.changes??''
      actions(ctx)
      const status=m.pipeline || item.ci
      if (status) {
        const pill=$('[data-tab=pipeline] b')
        pill.textContent=status==='success'?'Passed':status.charAt(0).toUpperCase()+status.slice(1).replaceAll('_',' ')
        pill.dataset.ci=status
      }
    }
    await show(ctx,ctx.tab,true)
  } catch(error) {
    if (ctx!==current) return
    $('.branchline').textContent=ctx.snapshot?'Preview · Could not fetch the latest version':'Could not load details'
    alertUser(ctx,(message?message+' ':'')+error.message)
  }
}

// Both reading modes share the same participants, observer and discussion DOM.
function conversation(ctx) {
  const body=el('div','mr-body')
  let details=el('div','facts')
  let hydrated=false,checks,introText
  const main=el('div','conversation')
  const list=el('section','discussion-list')
  list.setAttribute('aria-label','Comments')
  const bar=el('div','activity')
  const label=el('h4',null,ctx.item.provider==='gitlab'?'Activity':'Comments')
  const timeline=el('div','timeline')
  const rows=[]
  const message=el('div','none')
  message.setAttribute('role','status')
  const more=button('Show comments',()=>{
    ctx.openedInline=ctx.tab==='overview'
    appendPage()
  },'load-more')
  const filter=el('select','discussion-filter')
  filter.setAttribute('aria-label','Filter loaded threads')
  filter.title='Filter loaded threads'
  for (const [key,title] of [['','All threads'],['pending','Unresolved'],['resolved','Resolved']]) {
    filter.add(new Option(title,key))
  }
  filter.onchange=applyFilter
  filter.hidden=true
  const order=button('',()=>{
    reversed=!reversed
    sortRows()
    orderLabel()
  },'discussion-order')
  order.title='Sort threads by time and keep replies in order'
  order.hidden=true
  const jump=button('Jump to new comments',()=>timeline.querySelector('.thread:not([hidden]) .new-note')?.scrollIntoView({block:'center'}),'link new-jump')
  jump.hidden=true
  const mark=button('Mark as read',()=>acknowledge(true),'link mark-read')
  mark.hidden=!ctx.item.unread
  bar.append(label,jump,mark,filter,order)
  const format=commentFormatter(body,ctx.item.url,ctx.controller.signal)
  let started=false,complete=false,reversed=false,intro
  list.append(bar,timeline,message,more)
  main.append(list)
  body.append(details,main)

  // A background warm-up, hidden tab, failed fetch or incomplete page is
  // never sufficient. The explicit action can acknowledge a long thread.
  async function acknowledge(explicit=false) {
    const {item}=ctx
    if (current!==ctx || !item.unread || !item.readKey || mark.disabled || document.hidden ||
        !body.isConnected || (ctx.tab!=='comments' && !(ctx.tab==='overview' && (explicit || ctx.openedInline)))) return
    if (!explicit && (!complete || filter.value)) return
    mark.disabled=true
    try {
      const {url,readKey,commentCount,updated}=item
      const result=await orca.plugin.request('desk.read',{url,readKey,commentCount,updated})
      if (ctx!==current) return
      if (!result.update) throw Error('Comments have changed. Refresh the inbox to see the latest discussion.')
      syncRead(result.update)
      if (result.warning) alertUser(ctx,result.warning)
    } catch (error) {alertUser(ctx,error.message)}
    finally {mark.disabled=false}
  }
  document.addEventListener('visibilitychange',()=>acknowledge(),{signal:ctx.controller.signal})
  function orderLabel() {
    order.replaceChildren(icon(reversed?'sort-desc':'sort-asc'),reversed?'Newest first':'Oldest first')
  }
  function sortRows() {
    // Pages can overlap in time. Leave already ordered notes and their state intact.
    rows.sort((a,b)=>{
      if (a.stamp===null || b.stamp===null) return (a.stamp===null)-(b.stamp===null)
      return reversed?b.stamp-a.stamp:a.stamp-b.stamp
    })
    let next=timeline.firstElementChild
    for (const {node} of rows) {
      if (node===next) next=next.nextElementSibling
      else timeline.insertBefore(node,next)
    }
  }
  function applyFilter() {
    let count=0
    for (const node of timeline.children) {
      const visible=!filter.value || filter.value===node.dataset.state
      node.hidden=!visible
      if (visible) count++
    }
    if (timeline.childElementCount) message.textContent=count?'':'No matching threads on the loaded pages.'
    jump.hidden=!timeline.querySelector('.thread:not([hidden]) .new-note')
    if (!filter.value) acknowledge()
  }
  function updateBar() {
    order.hidden=ctx.notes.length<2
    if (!order.hidden) orderLabel()
    if (ctx.mr) {
      const pending=timeline.querySelectorAll('[data-state=pending]').length
      const resolved=timeline.querySelectorAll('[data-state=resolved]').length
      filter.hidden=!pending && !resolved
      filter.options[1].text='Unresolved ('+pending+')'
      filter.options[2].text='Resolved ('+resolved+')'
    }
    const count=ctx.notes.reduce((n,t)=>n+t.length,0)
    if (!ctx.more) $('[data-tab=comments] b').textContent=count
    if (ctx.more) label.title='Loaded comments only'
    else label.removeAttribute('title')
    label.replaceChildren(ctx.item.provider==='gitlab'?'Activity':'Comments',el('span','counter',count+(ctx.more?'+':'')))
  }

  async function appendPage() {
    if (more.disabled) return
    started=true
    more.disabled=true
    more.hidden=!ctx.notes.length
    order.disabled=filter.disabled=true
    list.setAttribute('aria-busy','true')
    message.textContent='Loading comments…'
    const start=ctx.notes.length
    try {
      await loadNotes(ctx)
      if (ctx!==current) return
      for (const thread of ctx.notes.slice(start)) {
        const stamp=Date.parse(thread[0].created)
        rows.push({stamp:Number.isFinite(stamp)?stamp:null,node:threadView(ctx,thread,format)})
      }
      sortRows()
      jump.hidden=!timeline.querySelector('.new-note')
      updateParticipants(details,ctx.notes,ctx.more)
      updateBar()
      message.replaceChildren()
      if (filter.value) applyFilter()
      if (!ctx.notes.length && !ctx.more) message.append(icon('comment-discussion'),'No comments yet')
      more.hidden=!ctx.more
      more.textContent='Load more comments'
      complete=!ctx.more && !ctx.incomplete
      acknowledge()
    } catch(error) {
      if (ctx!==current) return
      message.textContent=error.message
      more.textContent='Retry'
      more.hidden=false
    } finally {
      list.setAttribute('aria-busy','false')
      order.disabled=filter.disabled=more.disabled=false
    }
  }
  function display(tab) {
    body.className='mr-body '+tab
    // Clicking Comments must not wait for approvals. Fill in the side panel
    // later without discarding loaded replies or changing the user's scroll.
    if (ctx.info && !hydrated) {
      const full=facts(ctx)
      details.replaceWith(full)
      details=full
      hydrated=true
      if (ctx.mr) checks=mergeChecks(ctx.info,()=>show(ctx,'pipeline'))
      if (ctx.notes.length) {
        updateParticipants(details,ctx.notes,ctx.more)
        for (const head of timeline.querySelectorAll('[data-reviewer]')) {
          if (ctx.info.reviewers?.includes(head.dataset.reviewer)) {
            head.querySelector('.note-time').after(chip('Reviewer','violet'))
          }
          delete head.dataset.reviewer
        }
        updateBar()
      }
    }
    const info=ctx.info || ctx.snapshot
    if (tab==='overview' && info && (!intro || info.description!==introText)) {
      intro?.remove()
      intro=introduction({item:ctx.item,info})
      introText=info.description
      main.prepend(intro)
    }
    if (checks) {
      if (tab==='overview') intro.append(checks)
      else details.insertBefore(checks,details.querySelector('.participants'))
    }
    if (tab==='comments' && !started) appendPage()
    else if (tab==='comments') acknowledge()
  }
  return {body,display}
}

async function loadNotes(ctx) {
  if (ctx.pendingNotes) return ctx.pendingNotes
  ctx.pendingNotes=(async()=>{
    let result
    let skipped=0
    do {
      result=await request(ctx,'discussions',{page:ctx.page,cursor:ctx.cursor || null})
      ctx.cursor=result.cursor
      if (result.partial) {
        ctx.incomplete=true
        alertUser(ctx,'Some threads have more replies. Open the original discussion to read them all.')
      }
      ctx.page++
      ctx.notes.push(...result.threads)
      ctx.more=result.more
    } while (!result.threads.length && ctx.more && ++skipped<2)
  })()
  try {await ctx.pendingNotes} finally {ctx.pendingNotes=null}
}

async function show(ctx,name,updated=false) {
  if (current!==ctx || ctx.writing) return
  const previous=ctx.tab
  ctx.tab=name
  if (!ctx.info && (!ctx.mr || name==='pipeline')) return
  const old=$('.mr-body')
  if (old===ctx.reader?.body) {
    if (previous===name && !updated) return
    ctx.scroll[previous]=old.scrollTop
  }
  for (const b of $('.tabs').children) {
    if (!['changes','checks'].includes(b.dataset.tab)) b.setAttribute('aria-pressed',b.dataset.tab===name)
  }
  if (name==='pipeline') {
    if (!ctx.pipelineView) {
      const body=ctx.pipelineView=el('div','mr-body pipeline-view')
      body.append(el('div','none','Loading pipeline…'))
      old.replaceWith(body)
      try {
        const {renderPipeline}=await import('./pipeline-view.js')
        if (current!==ctx) return
        await renderPipeline(body,ctx.info,(op,args)=>request(ctx,op,{
          ...args,revision:ctx.revision,pipelineId:ctx.info.pipelineId
        }),webClick(reviewLink(ctx.item,'checks')),()=>askAgent(ctx,'failure'),()=>{
          ctx.failedJob=true
          updateAssistant(ctx)
        })
      } catch (error) {
        body.replaceChildren(el('div','none',error.message))
        ctx.pipelineView=null
      }
    } else if (old!==ctx.pipelineView) old.replaceWith(ctx.pipelineView)
    return
  }
  ctx.reader??=conversation(ctx)
  const {body,display}=ctx.reader
  if (old!==body) old.replaceWith(body)
  display(name)
  // Assigning zero on first load forces a layout of the loading placeholder.
  if (previous!==name && (ctx.scroll[previous] || ctx.scroll[name])) body.scrollTop=ctx.scroll[name] || 0
}
document.addEventListener('keydown',event=>{
  if (event.key!=='Escape' || !current || current.writing || $('.plan-dialog[open]')) return
  if ($('.ask-menu[open]')) $('.ask-menu').open=false
  else if ($('.confirm')) $('.cancel').click()
  else close()
})

async function prepare(ctx,action) {
  if (ctx.writing || current!==ctx) return
  const args={action,revision:ctx.revision,sha:ctx.info.sha}
  ctx.writing=true
  actions(ctx)
  alertUser(ctx,'Checking permissions and commit…')
  try {
    const {info,token}=await request(ctx,'prepare',args)
    alertUser(ctx,'')
    const overlay=el('div','confirm')
    const dialog=el('div','decision')
    dialog.setAttribute('role','alertdialog')
    dialog.setAttribute('aria-modal','true')
    dialog.setAttribute('aria-label',confirmations[action])
    const dismiss=()=>{
      overlay.remove()
      for (const child of root.children) child.inert=false
    }
    const cancel=button('Cancel',()=>{dismiss();actions(ctx)},'cancel')
    const confirm=button(confirmations[action],async event=>{
      if (!event.isTrusted || ctx.writing || current!==ctx || !overlay.isConnected) return
      ctx.writing=true
      dismiss()
      actions(ctx)
      alertUser(ctx,'Submitting. Please wait…')
      let message
      try {
        const result=await request(ctx,'confirm',{...args,token})
        message=result.message
      } catch(error) {
        alertUser(ctx,error.message+' Refresh to verify the result.')
      } finally {ctx.writing=false}
      if (message) {
        await openReview(ctx.item,ctx.refresh,'overview',message,true)
        ctx.refresh(true)
      }
    },action)
    const buttons=el('div','bar')
    buttons.append(cancel,confirm)
    dialog.append(el('h3',null,confirmations[action]+'?'),el('b',null,ctx.item.repo+' '+ctx.item.ref),
      el('p',null,info.title),el('code',null,info.source+' → '+info.target+' · '+info.sha.slice(0,12)),
      el('p',null,action==='merge'?'Merging updates the target branch and may trigger a deployment.':'GitLab will record your approval of this commit.'),buttons)
    overlay.append(dialog)
    for (const child of root.children) child.inert=true
    root.append(overlay)
    cancel.focus()
  } catch(error) {alertUser(ctx,error.message);ctx.writing=false;actions(ctx)}
  finally {ctx.writing=false}
}
