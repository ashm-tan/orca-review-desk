import {desktopBrowserCLI,executeTool,uncDistribution} from './runtime.mjs'
import {focusKey,resolveWorkspace} from './workspace.mjs'
import {orcaWebLink} from './review-links.mjs'

const unavailable='Could not open the Orca browser. Shift-click to use your system browser.'
const changed='The workspace changed. Click the link again.'
const missing=new Set(['browser_tab_not_found','browser_no_tab'])

// Never list, navigate or close the user's tabs. Remember only page IDs
// returned by our own creates and check the exact URL before switching.
export function registerBrowser(orca,runtime,{platform=process.platform,desktop=desktopBrowserCLI,execute}={}) {
  const pages=new Map(),pending=new Map()
  const context=()=>orca.host.call('workspace.readContext',{})
  let generation=0
  async function open(ctx,url,key,signal,version) {
    const {id,root}=await resolveWorkspace(orca,ctx,{runtime,platform,execute})
    const selector=/^(?:identity|folder):/.test(id)?id:'id:'+id
    const distro=uncDistribution(root)
    const cli=distro?(await runtime.get()).wsl?.orca:await desktop()
    if (!cli) return {error:unavailable}
    async function tab(action,...args) {
      signal?.throwIfAborted()
      const options={timeout:10000,signal,maxBuffer:256*1024}
      let reply
      try {
        const result=await executeTool(cli,['tab',action,'--worktree',selector,...args,'--json'],options,execute)
        reply=JSON.parse(result.stdout)
      } catch(error) {
        if (signal?.aborted || !error.stdout) throw error
        reply=JSON.parse(error.stdout)
      }
      if (reply.ok===true) return reply.result
      if (action==='show' && missing.has(reply.error?.code)) return null
      throw Error(unavailable)
    }
    const page=pages.get(key)
    const prior=page?(await tab('show','--page',page))?.tab:null
    if (focusKey(await context())!==focusKey(ctx) || version!==generation)
      return {error:changed}
    if (prior && prior.browserPageId===page && prior.url===url) {
      await tab('switch','--page',page,'--focus')
      return {opened:true}
    }
    const result=await tab('create','--url',url,'--focus')
    const next=result?.browserPageId
    if (typeof next!=='string' || !next || next.length>512) throw Error(unavailable)
    if (version===generation) {
      pages.delete(key)
      pages.set(key,next)
      if (pages.size>40) pages.delete(pages.keys().next().value)
    }
    return {opened:true}
  }
  orca.panels.handle('desk.openLink',async(input,{signal,panel})=>{
    try {
      const url=input?.url
      if (!['panel','editor'].includes(panel?.surface) || !orcaWebLink(url)) return {error:'Invalid review link.'}
      const version=generation
      const ctx=await context()
      if (!ctx?.workspaceId || version!==generation) return {error:changed}
      const key=JSON.stringify([focusKey(ctx),url])
      if (pending.has(key)) return await pending.get(key)
      if (pending.size>=3) return {error:'A page is already opening. Try again shortly.'}
      const job=open(ctx,url,key,signal,version)
      pending.set(key,job)
      try {return await job}
      finally {if (pending.get(key)===job) pending.delete(key)}
    } catch {return {error:unavailable}}
  })
  return ()=>{generation++;pages.clear();pending.clear()}
}
