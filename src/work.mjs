import {sharedReads} from './requests.mjs'

const detailFields = `title webUrl description state createdAt updatedAt workItemType{name} author{username name}
  userDiscussionsCount widgets{
    ... on WorkItemWidgetStatus{status{name}}
    ... on WorkItemWidgetLabels{labels(first:30){nodes{title color}}}
    ... on WorkItemWidgetAssignees{assignees(first:20){nodes{username}}}
    ... on WorkItemWidgetMilestone{milestone{title}}
    ... on WorkItemWidgetStartAndDueDate{dueDate}
  }`
const discussionFields = `webUrl widgets{... on WorkItemWidgetNotes{
  discussions(first:15,after:$cursor,filter:ONLY_COMMENTS){
    pageInfo{hasNextPage endCursor}
    nodes{notes(first:50){pageInfo{hasNextPage} nodes{id body author{username name} system createdAt}}}
  }
}}`

const muted=new Set(['auto-tt','auto-timer','auto-time-tracker'])
export function automated(login) {
  return muted.has(login?.toLowerCase())
}

function trim(text,max=60000) {
  const value=String(text??'')
  return value.length>max?value.slice(0,max)+'\n… (Preview truncated. Open the original page for the full text.)':value
}
// Only counts already present in the GitHub response. Do not request reactors.
const reactionKeys=['+1','-1','laugh','hooray','confused','heart','rocket','eyes']
function reactions(data) {
  if (!data) return
  const counts={}
  for (const key of reactionKeys) {
    if (Number.isSafeInteger(data[key]) && data[key]>0) counts[key]=data[key]
  }
  if (Object.keys(counts).length) return counts
}
function discussionPage(groups,more,cursor=null) {
  let budget=120000
  const threads=[]
  for (const group of groups) {
    const notes=[]
    for (const n of group) {
      const author=n.author?.username || n.user?.login || 'unknown'
      if (n.system || automated(author)) continue
      const id=String(n.id).split('/').pop()
      if (!/^\d+$/.test(id)) continue
      if (budget<200 || notes.length>=50) throw Error('This discussion is too long to display. Open the original page to read it.')
      const body=trim(n.body,Math.min(budget,12000))
      budget-=body.length
      notes.push({id,author,authorName:n.author?.name,body,created:n.createdAt || n.created_at,
        reactions:reactions(n.reactions),resolved:null})
    }
    if (notes.length) threads.push(notes)
  }
  return {threads,more,cursor}
}

async function gitlab(item,read,cursor) {
  const match=/^https:\/\/gitlab\.com\/([\w.-]+(?:\/[\w.-]+)*)\/-\/(?:work_items|issues|epics)\/([1-9]\d*)$/.exec(item.url)
  if (!match || new URL(item.url).href!==item.url) throw Error('Invalid work item URL.')
  const [,repo,iid]=match
  const path=repo.startsWith('groups/')?repo.slice(7):repo
  const notes=cursor!==undefined
  const args=['graphql','-f','query=query($path:ID!,$iid:String!'+(notes?',$cursor:String':'')+
    '){namespace(fullPath:$path){workItem(iid:$iid){'+(notes?discussionFields:detailFields)+'}}}',
    '-f','path='+path,'-f','iid='+iid]
  if (cursor) args.push('-f','cursor='+cursor)
  const res=await read('glab',args)
  const w=res.data?.namespace?.workItem
  if (!w || res.errors?.length) throw Error('This work item is unavailable. Check your access.')
  const canonical=url=>url.replace('/-/issues/','/-/work_items/').replace('/-/epics/','/-/work_items/')
  if (canonical(w.webUrl)!==canonical(item.url)) throw Error('The work item URL changed. Refresh the inbox.')
  const widget=name=>w.widgets.find(x=>x[name]!=null)?.[name]
  if (notes) {
    const discussions=widget('discussions')
    if (!discussions) throw Error('Discussion is unavailable for this work item.')
    const {hasNextPage,endCursor}=discussions.pageInfo
    if (hasNextPage && (!endCursor || endCursor===cursor)) throw Error('GitLab returned an invalid discussion cursor.')
    const result=discussionPage(discussions.nodes.map(x=>x.notes.nodes),hasNextPage,endCursor)
    result.partial=discussions.nodes.some(x=>x.notes.pageInfo?.hasNextPage)
    return result
  }
  return {info:{
    title:w.title,author:w.author?.username || item.author,authorName:w.author?.name,created:w.createdAt,type:w.workItemType.name,
    description:trim(w.description),state:w.state,status:widget('status')?.name || item.status,
    assignees:widget('assignees')?.nodes.map(a=>a.username) || [],
    labels:widget('labels')?.nodes.map(l=>l.title) || [],
    labelColors:widget('labels')?.nodes.map(l=>l.color || '') || [],
    milestone:widget('milestone')?.title || '',due:widget('dueDate') || '',
    updated:w.updatedAt,comments:w.userDiscussionsCount
  }}
}

async function github(item,read,page) {
  const match=/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/([1-9]\d*)$/.exec(item.url)
  if (!match || new URL(item.url).href!==item.url) throw Error('Invalid GitHub URL.')
  // GitHub exposes the description and conversation of a PR as an issue.
  const base='repos/'+match[1]+'/issues/'+match[3]
  if (page) {
    const rows=await read('gh',[base+'/comments?per_page=30&page='+page])
    return discussionPage(rows.map(n=>[n]),rows.length===30)
  }
  const row=await read('gh',[base])
  if (row.html_url!==item.url) throw Error('The GitHub URL changed. Refresh the inbox.')
  return {info:{
    title:row.title,author:row.user?.login || item.author,type:item.type,
    created:row.created_at,merged:!!row.pull_request?.merged_at,reactions:reactions(row.reactions),
    description:trim(row.body),state:row.state,status:item.status,updated:row.updated_at,
    assignees:row.assignees.map(a=>a.login),labels:row.labels.map(l=>l.name),
    labelColors:row.labels.map(l=>l.color || ''),
    milestone:row.milestone?.title || '',due:row.milestone?.due_on?.slice(0,10) || '',
    comments:row.comments
  }}
}

export function registerWork(orca,lookup,api) {
  const cache=sharedReads(36,60000)
  for (const name of ['detail','discussions']) {
    orca.panels.handle('work.'+name,async(input,{signal})=>{
      try {
        const item=lookup(input?.url)
        if (!item || (item.provider!=='github' && item.kind!=='work'))
          return {stale:!item,error:'This item is no longer in the inbox. Go back and refresh.'}
        const notes=name==='discussions'
        const {page,cursor=null}=input
        if (notes && (!Number.isSafeInteger(page) || page<1 || page>10000 ||
          (cursor!==null && (typeof cursor!=='string' || cursor.length>2048)) ||
          (item.provider==='gitlab' && page>1 && !cursor))) throw Error('Invalid comment page.')
        const key=JSON.stringify([item.url,item.updated,name,page,cursor])
        return await cache.read(key,async signal=>{
          const read=(tool,args)=>api(tool,args,signal)
          const result=item.provider==='github'?await github(item,read,notes?page:null)
            :await gitlab(item,read,notes?cursor:undefined)
          return JSON.parse(JSON.stringify(result))
        },{signal,force:input.force})
      } catch(error) {return {error:error.message}}
    })
  }
  return cache.clear
}
