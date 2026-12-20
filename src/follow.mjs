// A workspace event is a hint. The worker verifies the current focus before
// returning a project. Orca can miss events or briefly have no focused tab.
export function followWorkspace(orca,apply,view=window) {
  const page=view.document
  const visible=()=>!page.hidden && view.innerWidth>0 && view.innerHeight>0
  let generation=0,busy=false,timer,retries=0,disposed=false
  let wasVisible=visible()
  let manual=false,resumed=true,lastFailure

  function schedule(delay=45) {
    ++generation
    busy=false
    view.clearTimeout(timer)
    if (visible() && !disposed) timer=view.setTimeout(check,delay)
  }
  async function check() {
    if (disposed || busy || !visible()) return
    const id=++generation
    busy=true
    let result
    try {
      result=await orca.plugin.request('desk.scope',{force:manual},{timeoutMs:12000})
    } catch {result={unavailable:true}}
    if (id!==generation || disposed) return
    busy=false
    if (!visible()) return
    const failure=result.unavailable?'error:'+(result.key || ''):result.key===''?'empty':null
    if (result.changed || failure) {
      if ((result.changed || failure!==lastFailure) && retries<2) {
        schedule([180,650][retries++])
        return
      }
      if (result.changed) return
    }
    lastFailure=failure
    retries=0
    const force=manual
    manual=false
    apply(result,force,resumed)
    resumed=false
  }
  function changed() {
    retries=0
    schedule()
  }
  function visibility() {
    const shown=visible()
    if (shown===wasVisible) return
    wasVisible=shown
    if (shown) resumed=true
    changed()
  }
  let subscription
  try {subscription=orca.on?.('workspace.changed',changed)}
  catch { /* Focus, visibility and the local check below also cover older hosts. */ }
  view.addEventListener('focus',changed)
  view.addEventListener('pageshow',changed)
  view.addEventListener('resize',visibility)
  page.addEventListener('visibilitychange',visibility)
  const poll=view.setInterval(check,5000)
  check()
  return {
    check:changed,
    refresh() {manual=true;schedule(0)},
    dispose() {
      disposed=true
      view.clearTimeout(timer)
      view.clearInterval(poll)
      subscription?.dispose?.()
      view.removeEventListener('focus',changed)
      view.removeEventListener('pageshow',changed)
      view.removeEventListener('resize',visibility)
      page.removeEventListener('visibilitychange',visibility)
    }
  }
}
