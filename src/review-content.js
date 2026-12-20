import {icon} from './icons.js'
import {webClick} from './web.js'
import {fragment} from './vendor/markdown.js'
import {age,dueState,initials,labelColor,mergeState,pipelineState,quantity,threadState,tone,tokens} from './appearance.mjs'

export function el(tag,cls,text) {
  const node=document.createElement(tag)
  if (cls) node.className=cls
  if (text!=null) node.textContent=text
  return node
}
export function button(text,fn,cls) {
  const b=el('button',cls,text)
  b.type='button'
  b.onclick=fn
  return b
}
export function chip(text,color,glyph) {
  const pill=el('span','chip '+color)
  if (glyph) pill.append(icon(glyph))
  pill.append(text)
  return pill
}
function avatar(user) {
  const a=el('span','avatar '+tone(user),initials(user))
  a.setAttribute('aria-hidden','true')
  a.title='@'+user
  return a
}

// Work only with text nodes in the sanitized fragment. Email addresses, links,
// fenced code and inline code must keep their original meaning.
function markReferences(content,gitlab) {
  const walker=document.createTreeWalker(content,NodeFilter.SHOW_TEXT)
  const candidates=[]
  for (let text=walker.nextNode();text;text=walker.nextNode()) {
    if (/[@#!]|[\da-f]{7}/i.test(text.data) && !text.parentElement?.closest('a,code,pre')) candidates.push(text)
  }
  for (const text of candidates) {
    const parts=[]
    let last=0
    for (const {start,value,kind} of tokens(text.data,gitlab)) {
      parts.push(text.data.slice(last,start),el('span',kind,value))
      last=start+value.length
    }
    if (last) text.replaceWith(...parts,text.data.slice(last))
  }
}

export function markdown(text,url) {
  const div=el('div','markdown')
  div.append(fragment(text))
  if (/\[[ xX]\]/.test(text)) {
    for (const item of div.querySelectorAll('li')) {
      const first=item.firstChild
      const lead=first?.nodeName==='P'?first.firstChild:first
      if (lead?.nodeType!==Node.TEXT_NODE || !/^[☑☐] /.test(lead.data)) continue
      const done=lead.data[0]==='☑'
      const mark=el('span',done?'task-box done':'task-box')
      mark.setAttribute('role','img')
      mark.setAttribute('aria-label',done?'Completed':'Incomplete')
      if (done) mark.append(icon('check'))
      lead.replaceWith(mark,lead.data.slice(2))
      item.classList.add('task-item')
    }
  }
  markReferences(div,url.startsWith('https://gitlab.com/'))
  for (const link of div.querySelectorAll('a')) {
    let href
    const target=link.getAttribute('href')
    link.removeAttribute('href')
    if (!target) continue
    try {href=new URL(target,url)} catch {continue}
    if (href.protocol!=='https:' || href.username || href.password) continue
    link.title=href.href
    link.href=href.href
    link.onclick=webClick(href.href)
  }
  return div
}

// Paint the first screen immediately. On long pages keep later notes as safe,
// searchable text until they approach the viewport, then format them once.
export function commentFormatter(view,url,signal) {
  // Approximate the first screen without triggering a layout read per note.
  let remaining=Math.max(340,window.innerHeight-100)
  let observer
  return text=>{
    if (remaining>0 || typeof IntersectionObserver==='undefined') {
      remaining-=60+22*Math.max(1,Math.ceil(text.length/120))
      return markdown(text,url)
    }
    if (!observer) {
      observer=new IntersectionObserver(entries=>{
        for (const {target,isIntersecting} of entries) {
          if (!isIntersecting || signal.aborted) continue
          observer.unobserve(target)
          target.replaceWith(markdown(target.textContent,url))
        }
      },{root:view,rootMargin:'480px 0px'})
      signal.addEventListener('abort',()=>observer.disconnect(),{once:true})
    }
    const plain=el('div','markdown plain',text)
    observer.observe(plain)
    return plain
  }
}

const fullDate=new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeStyle:'short'})

function timeLabel(created,updated) {
  const stamp=Date.parse(created || updated)
  if (!Number.isFinite(stamp)) return null
  const when=el('time','date',(created?'':'Updated ')+age(stamp))
  when.title=fullDate.format(stamp)
  return when
}

function authorName(name,display) {
  const author=el('b','author-name',display || name)
  author.title=display && display!==name?display+' @'+name:'@'+name
  return author
}

export function headline(ctx,line) {
  const {item,info:m,mr}=ctx
  const gitlab=item.provider==='gitlab'
  const review=item.kind==='reviews'
  const author=m.author || item.author || 'unknown'
  const closed=m.state==='closed'
  const merged=m.merged || m.state==='merged'
  const draft=!gitlab && review && item.draft
  const glyph=review?(gitlab?'mr':draft?'git-pull-request-draft':'git-pull-request'):
    m.type==='Task'?'tasklist':'issue-opened'
  const label=merged?'Merged':closed?'Closed':draft?'Draft':!review && m.status?m.status:'Open'
  const state=chip(el('span','clip',label),merged?'violet':closed || draft?'muted':!review && m.status?item.lane:'aqua',glyph)
  state.title=label
  state.classList.add('item-state')
  line.replaceChildren(state,authorName(author,gitlab?m.authorName:null))
  const {source,target}=mr?m:item
  if (review && source && target) {
    const ref=name=>{
      const tag=el('code','branch clip',name)
      tag.title=name
      return tag
    }
    const verb=merged?'merged':closed?'proposed merging':'wants to merge'
    if (gitlab) line.append(el('span','verb',verb),ref(source),icon('arrow-right'),ref(target))
    else line.append(el('span','verb',verb+' into'),ref(target),icon('arrow-right'),ref(source))
    line.title=source+' → '+target+(mr && m.sha?' · '+m.sha:'')
  } else {
    if (gitlab && !review && m.type) line.append(el('span','work-type clip',m.type))
  }
  const when=timeLabel(m.created,m.updated || item.updated)
  if (when) {
    if (m.created && !review) when.prepend('Opened ')
    line.append(when)
  }
}

function people(names,approved=[]) {
  const list=el('div','members')
  for (const name of names) {
    const person=el('span','person')
    person.title='@'+name
    person.append(avatar(name),el('span','clip',name))
    if (approved.includes(name)) {
      const mark=el('span','approved')
      mark.title='Approved'
      mark.setAttribute('aria-label',mark.title)
      mark.append(icon('check-circle-fill'))
      person.append(mark)
    }
    list.append(person)
  }
  return list
}

function tags(m,gitlab) {
  const box=el('div','tags')
  m.labels.forEach((label,i)=>{
    const tag=el('span','tag '+tone(label))
    tag.title=label
    const color=labelColor(m.labelColors?.[i])
    if (color) tag.style.setProperty('--brand',color)
    const pos=gitlab?label.indexOf('::'):-1
    if (pos>0 && pos+2<label.length) {
      tag.classList.add('scoped')
      tag.append(el('b',null,label.slice(0,pos)),el('em',null,label.slice(pos+2)))
    } else tag.textContent=label
    box.append(tag)
  })
  return box
}

export function facts(ctx) {
  const {info:m,item}=ctx
  const gitlab=item.provider==='gitlab'
  const details=el('details','facts')
  const wide=window.matchMedia('(min-width:760px)')
  details.open=wide.matches
  wide.addEventListener('change',event=>{details.open=event.matches},{signal:ctx.controller.signal})
  const heading=el('summary',null,item.kind==='reviews'?'Review details':'Item details')
  heading.prepend(icon(item.kind==='reviews'?'code-review':'tasklist'))
  heading.append(icon('chevron-down'))
  const list=el('dl')
  function fact(key,value,cls='') {
    const row=el('div','fact '+cls)
    const label=el('dt',null,key)
    const data=el('dd')
    data.append(value)
    row.append(label,data)
    list.append(row)
  }
  if (!gitlab && item.kind==='reviews' && item.ci) fact('CI/CD',chip(...pipelineState(item.ci)))
  if (!gitlab && item.decision) {
    const value={APPROVED:['Approved','aqua','check-circle'],CHANGES_REQUESTED:['Changes requested','rose','alert'],
      REVIEW_REQUIRED:['Review required','ochre','clock']}[item.decision]
    if (Array.isArray(value)) fact('Review status',chip(...value))
  }
  const empty=text=>el('span','subtle',text)
  fact('Assignees',m.assignees?.length?people(m.assignees):empty('Unassigned'))
  if (ctx.mr) {
    const reviewers=m.reviewers || []
    fact('Reviewers'+(reviewers.length?' · '+reviewers.length:''),reviewers.length?people(reviewers,m.approvers):empty('None'))
  }
  fact('Labels',m.labels?.length?tags(m,gitlab):empty('None'))
  if (m.milestone) fact('Milestone',el('span','milestone',m.milestone))
  if (m.due) {
    const [notice,color]=dueState(m.due,m.state)
    const due=el('span','deadline',m.due)
    if (notice) due.append(chip(notice,color))
    fact('Due date',due)
  }
  if (ctx.item.mentionUrl?.includes('#note_')) {
    const link=button('View mention',webClick(ctx.item.mentionUrl),'link')
    link.append(icon('link-external'))
    fact('Mention',link)
  }
  details.append(heading,list)
  return details
}

export function mergeChecks(m,openPipeline) {
  const box=el('section','merge-checks')
  box.setAttribute('aria-label','Merge checks')
  const row=([text,tone,glyph],label)=>{
    const entry=el('div','check '+tone)
    entry.append(icon(glyph),el('strong',null,label),el('span','result',text))
    box.append(entry)
    return entry
  }
  const pipeline=row(pipelineState(m.pipeline),'Pipeline'+(m.pipelineId?' #'+m.pipelineId:''))
  if (openPipeline && m.pipelineId) {
    const open=button('',openPipeline,'check-link')
    open.append(pipeline.querySelector('strong'),icon('chevron-right'))
    pipeline.insertBefore(open,pipeline.querySelector('.result'))
    open.title='View jobs and reports'
  }
  const pipelineSha=m.pipelineSha || m.sha
  if (pipelineSha) {
    const ref=el('code','commit-ref',pipelineSha.slice(0,8))
    ref.title=pipelineSha
    pipeline.append(ref)
  }
  const names=m.approvers || []
  const approval=!m.approvalsKnown?['Unavailable','muted','shield-check']:
    m.left>0?[quantity(m.left,'more approval')+' needed','ochre','clock']:
    m.approvalBlocked?['Approval required','ochre','clock']:
    names.length || m.approved?[names.length?quantity(names.length,'approval'):'Approved by you','aqua','check-circle-fill']:
    ['None yet','muted','shield-check']
  const approvals=row(approval,'Approvals')
  if (names.length) approvals.append(stack(names))
  row(mergeState(m),'Merge status')
  return box
}

function stack(names) {
  const avatars=el('span','stack')
  for (const name of names.slice(0,6)) avatars.append(avatar(name))
  if (names.length>6) avatars.append(el('span','avatar muted','+'+(names.length-6)))
  avatars.title=names.map(n=>'@'+n).join(', ')
  avatars.setAttribute('aria-label',avatars.title)
  return avatars
}

export function updateParticipants(details,threads,more) {
  const names=[...new Set(threads.flat().map(n=>n.author || 'unknown'))]
  if (!names.length) return
  let group=details.querySelector('.participants')
  if (!group) {
    group=el('div','participants')
    details.append(group)
  }
  const label=el('span',null,quantity(names.length,'participant'))
  if (more) label.title='Loaded comments only'
  group.replaceChildren(label,stack(names))
}

const emoji={'+1':'👍','-1':'👎',laugh:'😄',hooray:'🎉',confused:'😕',heart:'❤️',rocket:'🚀',eyes:'👀'}
function showReactions(row,counts) {
  if (!counts) return
  const group=el('div','reactions')
  for (const [key,n] of Object.entries(counts)) {
    if (Object.hasOwn(emoji,key) && Number.isSafeInteger(n) && n>0) group.append(el('span',null,emoji[key]+' '+n))
  }
  if (group.childElementCount) row.append(group)
}

export function introduction(ctx) {
  const {item,info:m}=ctx
  const intro=el('div','introduction')
  const description=el('article','mr-description')
  const content=markdown(m.description || 'No description provided.',item.url)
  if (item.provider==='github') {
    const name=m.author || item.author || 'unknown'
    const head=el('div','note-head')
    head.append(avatar(name),authorName(name))
    const when=timeLabel(m.created,m.updated || item.updated)
    if (when) head.append(when)
    head.append(chip('Author','blue'))
    description.classList.add('opening')
    description.append(head)
  }
  description.append(content)
  showReactions(description,m.reactions)
  intro.append(description)
  return intro
}

export function threadView(ctx,thread,format) {
  const box=el('article','thread')
  const state=threadState(thread)
  const gitlab=ctx.item.provider==='gitlab'
  box.dataset.state=state
  const group=thread.length>1 || state || thread[0].path
  if (group) box.classList.add('grouped')
  for (const [index,note] of thread.entries()) {
    const name=note.author || 'unknown'
    const row=el('div',index?'note reply':'note')
    const head=el('div','note-head')
    const display=gitlab && note.authorName && note.authorName!==name ? note.authorName : null
    if (index) head.append(icon('reply'))
    head.append(avatar(name),authorName(name,display))
    if (display) head.append(el('span','handle','@'+name))
    const stamp=Date.parse(note.created)
    const prefix=ctx.item.provider==='github'?'#issuecomment-':'#note_'
    const valid=Number.isFinite(stamp)
    const when=button(valid?(gitlab?'':'commented ')+age(stamp):'Original',webClick(ctx.item.url+prefix+note.id),'note-time')
    when.title=(valid?fullDate.format(stamp)+' · ':'')+'Open original comment'
    when.setAttribute('aria-label',when.title)
    head.append(when)
    if (ctx.unreadAt && stamp>ctx.unreadAt && name.toLowerCase()!==ctx.item.viewer?.toLowerCase()) {
      row.classList.add('new-note')
      head.append(chip('New','blue'))
    }
    if (name===(ctx.info?.author || ctx.item.author)) head.append(chip('Author','blue'))
    else if (ctx.mr && !ctx.info) head.dataset.reviewer=name
    else if (ctx.mr && ctx.info.reviewers?.includes(name)) head.append(chip('Reviewer','violet'))
    if (!index && state) head.append(state==='pending'?chip('Unresolved','ochre','issue-opened'):chip('Resolved','aqua','check-circle'))
    if (!index) {
      const collapse=button('',()=>{
        const folded=box.classList.toggle('folded')
        setLabel(folded)
      },'fold-thread')
      const setLabel=folded=>{
        collapse.title=folded?'Expand thread':'Collapse thread'
        collapse.setAttribute('aria-label',collapse.title)
        collapse.setAttribute('aria-expanded',String(!folded))
      }
      setLabel(false)
      collapse.append(icon('chevron-down'))
      head.append(collapse)
    }
    row.append(head)
    if (note.path && (!index || note.path!==thread[0].path || note.line!==thread[0].line)) {
      const location=el('div','location')
      const file=el('code')
      file.append(el('bdi',null,note.path))
      file.title=note.path
      location.append(icon('file-code'),file)
      if (note.line) location.append(el('span',null,'L'+note.line))
      row.append(location)
    }
    row.append(format(note.body))
    showReactions(row,note.reactions)
    box.append(row)
  }
  return box
}
