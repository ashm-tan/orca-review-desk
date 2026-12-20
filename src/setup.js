import {icon} from './icons.js'
import {webClick} from './web.js'

const labels={git:'Git',glab:'GitLab CLI',gh:'GitHub CLI',helper:'Native accelerator'}
const docs={git:'https://git-scm.com/downloads',glab:'https://docs.gitlab.com/cli/',gh:'https://cli.github.com/'}
const provider={gh:'github',glab:'gitlab'}
const $=selector=>document.querySelector(selector)
function node(tag,cls,text) {
  const el=document.createElement(tag)
  el.className=cls
  el.textContent=text
  return el
}

export function setupPanel(orca,choose) {
  const dialog=$('#setup'),list=$('#environment'),notice=$('#setup-notice')
  let sequence=0,first=false,checking=false
  function close() {
    if (dialog.open) dialog.close()
  }
  dialog.onclose=()=>{
    if (first) {
      first=false
      orca.settings?.set('showSetup',false).catch(()=>{notice.textContent='Could not save the setup preference.'})
    }
  }
  function render(result) {
    list.replaceChildren()
    for (const [key,label] of Object.entries(labels)) {
      const {state,location}=result[key]
      const ready=['Ready','Connected'].includes(state) || key==='helper' && location
      const optional=key==='helper' || state==='Installed'
      const row=node('div','setup-row','')
      const title=node('strong','',label)
      title.prepend(icon({git:'git-branch',glab:'gitlab',gh:'mark-github',helper:'workflow'}[key]))
      row.append(title,node('span','setup-state '+(ready?'aqua':optional?'muted':'ochre'),state))
      if (location) row.append(node('small','',location))
      else if (key==='helper') row.append(node('small','','Built-in JavaScript reader enabled'))
      else {
        const install=node('button','link','Install '+label+' ↗')
        install.onclick=webClick(docs[key])
        row.append(install)
        if (key==='git') row.append(node('small','','All projects shown without Git'))
      }
      if (provider[key] && location && !ready) {
        if (state==='Installed') {
          const test=node('button','link','Check sign-in')
          test.onclick=()=>load({check:provider[key]})
          row.append(test)
        } else if (state==='Sign in required') row.append(node('code','',key+' auth login'))
        else if (state==='Access denied') row.append(node('small','','Check SSO and project access'))
      }
      list.append(row)
    }
    notice.textContent=result.notice
  }
  async function load(input={}) {
    if (checking && !input.check && !input.rescan) return
    const id=++sequence
    checking=Boolean(input.check || input.rescan)
    if (checking) {
      notice.textContent='Checking…'
      for (const b of list.querySelectorAll('button')) b.disabled=true
      $('#setup-recheck').disabled=true
    }
    try {
      const result=await orca.plugin.request('desk.environment',input,{timeoutMs:45000})
      if (id!==sequence) return
      render(result)
      choose(result)
    } catch {
      if (id===sequence) notice.textContent='Setup is unavailable. Recheck the tools or refresh Orca.'
    } finally {
      if (id===sequence) {
        checking=false
        $('#setup-recheck').disabled=false
        for (const b of list.querySelectorAll('button')) b.disabled=false
      }
    }
  }
  function open() {
    if (!dialog.open && !document.body.classList.contains('reading')) dialog.showModal()
    return load()
  }
  for (const b of document.querySelectorAll('.setup-button')) b.onclick=()=>open()
  $('#setup-close').onclick=$('#setup-done').onclick=close
  $('#setup-recheck').onclick=()=>load({rescan:true})
  return {open,close,sync(){if (dialog.open) load()},async start(){
    if (!orca.settings) return
    try {first=await orca.settings.get('showSetup')===true}
    catch { /* Explicit setup is available on older frames. */ }
    if (first && !document.hidden) open()
    else load()
  }}
}
