import {createHash} from 'node:crypto'
import {executeTool,hostDistribution,uncDistribution,validDistribution} from './runtime.mjs'

export const unavailable='The current workspace is unavailable. Showing details in the sidebar.'

// Only the host and the paired Orca CLI can supply workspace paths.
export function workspaceRoot(workspace,platform=process.platform,distro) {
  const {path,hostId}=workspace
  if (typeof path!=='string' || /[\0\r\n]/.test(path) || path.split(/[\\/]/).includes('..')) throw Error(unavailable)
  if (platform==='win32') {
    const trusted=name=>validDistribution(distro) && distro.toLowerCase()===name?.toLowerCase()
    if (trusted(hostDistribution(hostId)) && /^\/(?!\/)/.test(path) && !/[\\:]/.test(path))
      return '\\\\wsl.localhost\\'+distro+path.replaceAll('/','\\')
    if ((!hostId || hostId==='local') &&
        (/^[a-z]:[\\/]/i.test(path) || trusted(uncDistribution(path))) && !path.slice(2).includes(':')) return path
  } else if ((!hostId || hostId==='local') && /^\/(?!\/)/.test(path)) return path
  throw Error(unavailable)
}

// A worktree id can include an absolute path. Only expose a short opaque
// comparison key to the sidebar so stale selections can be rejected.
export function focusKey(ctx) {
  if (!ctx) return ''
  const identity=ctx.workspaceId || [ctx.displayName,ctx.branch,ctx.terminals?.map(t=>t.id)]
  return createHash('sha256').update(JSON.stringify(identity)).digest('base64url').slice(0,22)
}

function matches(row,id) {
  return row.id===id || (row.identity?.key && 'identity:'+row.identity.key===id)
}

function pairedRow(row,distro) {
  if (!row?.path || row.hostId!=='local' || row.isArchived || row.identity?.executionHostId && row.identity.executionHostId!=='local' ||
      !row.id?.endsWith('::'+row.path) || !row.path.startsWith('/')) return null
  return {id:row.id,identity:row.identity,path:row.path,hostId:'runtime:wsl:'+distro,
    name:row.displayName,branch:row.branch?.replace(/^refs\/heads\//,'') || ''}
}

async function pairedWorkspaces(wsl,execute,id) {
  if (!wsl?.orca) return []
  let args
  if (!id) args=['list','--limit','500']
  else if (/^identity:[\w.:%+-]{1,256}$/.test(id)) args=['show','--worktree',id]
  else if (/^[\w.-]+::\/[^\0\r\n]+$/.test(id)) args=['show','--worktree','id:'+id]
  else return []
  const {stdout}=await executeTool(wsl.orca,['worktree',...args,'--json'],
    {timeout:5000,maxBuffer:8*1024*1024},execute)
  const result=JSON.parse(stdout).result
  if (!result || result.truncated) throw Error(unavailable)
  return (id?[result.worktree]:result.worktrees).map(row=>pairedRow(row,wsl.distro)).filter(Boolean)
}

// Desktop workspace.list can omit WSL worktrees. Resolve the exact selector
// on the paired runtime and verify the host, path and identity it returned.
export async function resolveWorkspace(orca,context,{platform=process.platform,execute,readOnly=false,runtime}={}) {
  if (!context) throw Error(unavailable)
  const {workspaceId:id}=context
  if (!id && (!readOnly || !context.displayName)) throw Error(unavailable)
  const [{workspaces,truncated},tools]=await Promise.all([
    orca.host.call('workspace.list',{}),platform==='win32' && runtime?.get()
  ])
  const wsl=tools?.wsl
  let rows=workspaces
  if (id) {
    rows=rows.filter(row=>matches(row,id))
    if (platform==='win32' && (!rows.length ||
        (rows.length===1 && rows[0].hostId==='local' && rows[0].path?.startsWith('/')))) {
      const expected=rows[0]?.path
      const paired=await pairedWorkspaces(wsl,execute,id)
      rows=paired.filter(row=>matches(row,id) && (!expected || row.path===expected))
    }
  } else {
    // Older contexts can omit workspaceId. A name and branch are safe only
    // for read-only filtering when they identify a single listed workspace.
    if (truncated) throw Error(unavailable)
    if (platform==='win32') rows=rows.concat(await pairedWorkspaces(wsl,execute))
    const branch=(context.branch || '').replace(/^refs\/heads\//,'')
    const candidates=rows.filter(row=>row.name===context.displayName &&
      (row.branch || '').replace(/^refs\/heads\//,'')===branch)
    rows=[...new Map(candidates.map(row=>[JSON.stringify([row.id,row.path]),row])).values()]
  }
  if (rows.length!==1) throw Error(unavailable)
  const workspace=rows[0]
  return {id:workspace.id,root:workspaceRoot(workspace,platform,wsl?.distro)}
}

// Poll only the local focus. Expensive lookups are shared and cached briefly
// per workspace. A cold lookup is checked again after the WSL round trip.
export function workspaceScope(orca,resolveRepo,options={}) {
  const {now=Date.now}=options
  const cache=new Map(),pending=new Map()
  const context=()=>orca.host.call('workspace.readContext',{})
  async function locate(ctx,key) {
    const {root}=await resolveWorkspace(orca,ctx,{...options,readOnly:true})
    const project=await resolveRepo(root)
    if (cache.size>=32) cache.delete(cache.keys().next().value)
    cache.set(key,{project,until:now()+60000})
    return project
  }
  return async function scope(force=false) {
    let key=''
    try {
      const ctx=await context()
      key=focusKey(ctx)
      if (!ctx) return {key,project:null}
      const hit=cache.get(key)
      if (!force && hit?.until>now()) return {key,project:hit.project}
      if (!pending.has(key)) pending.set(key,locate(ctx,key).finally(()=>pending.delete(key)))
      const project=await pending.get(key)
      if (key!==focusKey(await context())) return {changed:true}
      return {key,project}
    } catch {
      // Never send raw command errors, local paths or remote URLs to a frame.
      return {key,project:null,unavailable:true}
    }
  }
}
