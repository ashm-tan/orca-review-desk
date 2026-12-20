export const providers = {
  gitlab:{name:'GitLab',work:'Work items',reviews:'Merge requests',icon:'mr'},
  github:{name:'GitHub',work:'Issues',reviews:'Pull requests',icon:'git-pull-request'}
}
export const groups = {
  reviews:{review:'To review',open:'Open',blocked:'Merge blocked',draft:'Draft'},
  work:{todo:'To do',open:'In progress',checking:'In review',blocked:'Blocked'}
}
const blocks={
  conflict:['Conflicts','Resolve merge conflicts with the target branch.'],
  requested_changes:['Changes requested','A reviewer has requested changes.'],
  ci_must_pass:['CI must pass','A successful pipeline is required before merging.'],
  discussions_not_resolved:['Open threads','Resolve outstanding review discussions before merging.'],
  need_rebase:['Rebase needed','The source branch must be rebased before merging.'],
  blocked_status:['Merge blocked','Another merge request is blocking this one.'],
  broken_status:['Cannot merge','GitLab cannot merge this change. Check the merge request for details.']
}
export function reviewBlock(gl,data) {
  if (gl?data.has_conflicts || data.conflicts:data.mergeable==='CONFLICTING') return 'conflict'
  const key=gl?data.detailed_merge_status:data.reviewDecision==='CHANGES_REQUESTED'?'requested_changes':''
  return Object.hasOwn(blocks,key)?key:''
}
export function statusInfo(item) {
  const label=groups[item.kind][item.lane]
  if (item.kind==='work') return [item.status || label,item.status || label]
  if (item.lane==='blocked' && Object.hasOwn(blocks,item.block)) return blocks[item.block]
  return [label,{
    open:'Still open. This does not indicate review activity or readiness to merge.',
    blocked:'A merge requirement is unmet. Check the review for more information.',
    review:'You are listed as a reviewer for this change.',
    draft:'The author has marked this change as a draft.'
  }[item.lane]]
}
export const itemTime = (item,role)=>role==='mentioned' && item.mentionAt ? item.mentionAt : item.updated

// Keep each page stable across frames, even when a sidebar only needs one
// project. The most expensive 14-project GraphQL page costs 184 points.
export const batchSize=14
export function pipelinePages(items) {
  const pages=[]
  let offset=0
  for (const item of items) {
    if (item.kind!=='reviews') continue
    if (offset%batchSize===0) pages.push({offset,projects:new Set()})
    pages.at(-1).projects.add(item.repo.toLowerCase())
    offset++
  }
  return pages
}

export function createInbox(editor=false) {
  const category = role=>({role,search:'',type:'',view:'list',ascending:false,unread:false,ci:''})
  return {
    kind:editor?'reviews':'work', project:'',
    reviews:category('all'),work:category(editor?'all':'assigned')
  }
}

export function ciGroup(status) {
  if (['success','failed','manual'].includes(status)) return status
  if (['created','preparing','waiting_for_resource','waiting_for_callback','running','pending','scheduled','canceling'].includes(status)) return 'running'
  return status?'other':'loading'
}

export function filterInbox(items,provider,state) {
  const {kind,project}=state
  const {role,search,type,ascending,unread,ci}=state[kind]
  const scoped=items.filter(item=>item.provider===provider)
  const projects=[...new Set(scoped.map(c=>c.repo))].sort()
  const path=project.toLowerCase()
  const projectItems=scoped.filter(c=>!path || c.repo.toLowerCase()===path)
  const current=projectItems.filter(c=>c.kind===kind)
  const types=[...new Set(current.map(c=>c.type))].sort()
  const term=search.trim().toLowerCase()
  const visible=current.filter(c=>(!type || type===c.type) &&
    (!term || [c.title,c.repo,'@'+c.author,c.ref,c.mentionBy,c.status,statusInfo(c)[0]].some(x=>x?.toLowerCase().includes(term))))
  const activity={unread:0,threads:0,ci:{}}
  const selected=visible.filter(c=>{
    if (role!=='all' && !c.roles.includes(role)) return false
    const group=ciGroup(c.ci)
    const matches=!ci || group===ci
    if (matches && c.unread>0) {
      activity.unread+=c.unread
      activity.threads++
    }
    if (unread && !c.unread) return false
    if (kind==='reviews') activity.ci[group]=(activity.ci[group] || 0)+1
    return matches
  })
  selected.sort((a,b)=>(ascending?1:-1)*(Date.parse(itemTime(a,role))-Date.parse(itemTime(b,role))))
  const roleCounts={all:visible.length}
  for (const item of visible) for (const key of item.roles) roleCounts[key]=(roleCounts[key]||0)+1
  return {projects,types,items:selected,roleCounts,activity,counts:{[kind]:current.length,
    [kind==='work'?'reviews':'work']:projectItems.length-current.length}}
}
