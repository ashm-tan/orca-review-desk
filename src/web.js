import {orcaWebLink} from './review-links.mjs'

const pending=new Set()

// The host requires a fresh gesture for a system-browser link. Resolve the
// preference before the click and never auto-replay a failed navigation.
let system=false
let revision=0
async function readPreference() {
  const current=++revision
  try {
    const choice=await orca.settings?.get('browser')
    if (current===revision) system=choice==='system'
  } catch { /* The in-app browser is the default. */ }
}
orca.settings?.onDidChange?.(({key})=>{if (key==='browser') readPreference()})
readPreference()

export function webClick(url) {
  return async event=>{
    event.preventDefault()
    if (!event.isTrusted || !url || pending.has(url)) return
    const button=event.currentTarget
    const notice=button.closest('dialog')?.querySelector('#setup-notice,.plan-notice') || button.closest('#mr')?.querySelector('.notice')
    const external=system || event.shiftKey || !orcaWebLink(url)
    pending.add(url)
    button.setAttribute('aria-busy','true')
    try {
      const result=external?await orca.shell.openExternal(url):
        await orca.plugin.request('desk.openLink',{url},{timeoutMs:30000})
      if (result?.reason==='cancelled' || result?.opened) return
      if (result?.error && notice) {notice.textContent=result.error;notice.classList.remove('ok');return}
      throw Error()
    } catch {
      if (notice) {
        notice.classList.remove('ok')
        notice.textContent=external?'Could not open the system browser. Check Orca link permissions.':
          'Could not confirm the Orca tab. Check your tabs or Shift-click to open in your system browser.'
      }
    } finally {
      pending.delete(url)
      button.removeAttribute('aria-busy')
    }
  }
}
