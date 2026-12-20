import {mkdir,lstat,readFile,writeFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {repositoryAt} from './repository.mjs'
import {focusKey,resolveWorkspace,unavailable,workspaceScope} from './workspace.mjs'
export {workspaceRoot} from './workspace.mjs'

// The sidebar and palette command share one named file per workspace.
// Orca owns the separate, empty documents created from the + menu.
const launcher='.orca/Review Desk'
const cannotOpen='Could not open Review Desk. Select a writable workspace and try again.'
const inProgress='Review Desk is already opening another view. Try again shortly.'

export async function markerFor(root) {
  const dir=join(root,'.orca')
  const file=join(root,launcher)
  try {await mkdir(dir,{mode:0o700})} catch (error) {if (error.code!=='EEXIST') throw error}
  const folder=await lstat(dir)
  if (folder.isSymbolicLink() || !folder.isDirectory()) throw Error(unavailable)
  let entry
  try {
    entry=await lstat(file)
  } catch (error) {
    if (error.code!=='ENOENT') throw error
    const marker='review-desk:'+randomUUID()
    await writeFile(file,marker+'\n',{flag:'wx',mode:0o600})
    return marker
  }
  if (!entry.isFile() || entry.isSymbolicLink() || entry.size>64) throw Error(unavailable)
  const existing=(await readFile(file,'utf8')).trim()
  if (!/^review-desk:[0-9a-f-]{36}$/.test(existing)) throw Error(unavailable)
  return existing
}

export function registerNavigation(orca,lookup,resolveRepo,runtime) {
  const pending=new Map()
  const opening=new Map()
  const resolve=resolveRepo || (async root=>repositoryAt(root,await runtime.get()))
  let scope=workspaceScope(orca,resolve,{runtime})
  // Isolated sidebar frames can also expose orca.document. Only editor frames
  // receive a document, so use the host's caller identity before waiting for it.
  orca.panels.handle('desk.surface',(_input,{panel})=>({surface:panel.surface}))
  orca.panels.handle('desk.scope',async(input,{panel})=>{
    if (panel?.surface!=='panel') return {project:null}
    return scope(input?.force===true)
  })
  // Register the destination before opening: a new editor can connect before
  // editor.open resolves. An already open editor also receives a wake-up post.
  orca.panels.handle('desk.take',({marker,busy},{panel})=>{
    const route=pending.get(marker)
    if (!route || panel?.surface!=='editor') return {}
    pending.delete(marker)
    route.finish(!busy)
    return busy?{}:route.destination
  })
  orca.panels.handle('desk.open',(input,{panel})=>{
    const item=lookup(input?.url)
    if (panel?.surface!=='panel' || !item) return {stale:!item,error:'Refresh the inbox and try again.'}
    return open({item},input.scopeKey)
  })
  orca.panels.handle('desk.openTab',(input,{panel})=>{
    if (panel?.surface!=='panel' || !['github','gitlab'].includes(input?.provider)) return {error:cannotOpen}
    return open({inbox:true,provider:input.provider},input.scopeKey)
  })
  orca.commands?.register('openDesk',async()=>{
    const result=await open({inbox:true})
    if (result.changed) return 'Workspace changed. Open Review Desk again.'
    return result.opened?'Review Desk opened.':result.error
  })

  return ()=>{
    scope=workspaceScope(orca,resolve,{runtime})
    for (const route of pending.values()) route.finish(false)
    pending.clear()
  }

  async function open(destination,expected) {
    try {
      const ctx=await orca.host.call('workspace.readContext',{})
      const key=focusKey(ctx)
      if (expected!==undefined && expected!==key) return {changed:true}
      const active=opening.get(key)
      if (active) {
        if (active.inbox && destination.inbox && (!destination.provider || destination.provider===active.provider))
          return await active.promise
        return {error:inProgress}
      }
      const promise=deliver(ctx,key,destination).finally(()=>opening.delete(key))
      opening.set(key,{...destination,promise})
      return await promise
    } catch (error) {
      orca.log?.('Review Desk tab unavailable: '+(error.code || error.name))
      return {error:destination.item?unavailable:cannotOpen}
    }
  }
  async function deliver(ctx,key,destination) {
    const workspace=await resolveWorkspace(orca,ctx,{runtime})
    if (key!==focusKey(await orca.host.call('workspace.readContext',{}))) return {changed:true}
    let route,marker,timer
    try {
      marker=await markerFor(workspace.root)
      if (pending.has(marker)) return {error:inProgress}
      const taken=new Promise(finish=>{route={destination,finish}})
      pending.set(marker,route)
      await orca.host.call('editor.open',{workspaceId:workspace.id,path:launcher})
      if (pending.get(marker)===route) {
        orca.panels.post('desk.navigate',{marker})
        timer=setTimeout(()=>route.finish(false),6000)
      }
      if (await taken) return {opened:true}
      return {error:destination.item?'The tab is busy or unresponsive. Showing details in the sidebar.':'The Review Desk tab is busy or unresponsive.'}
    } finally {
      clearTimeout(timer)
      if (route && pending.get(marker)===route) pending.delete(marker)
    }
  }
}
