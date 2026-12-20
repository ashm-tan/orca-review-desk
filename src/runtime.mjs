import {access,stat} from 'node:fs/promises'
import {constants} from 'node:fs'
import {execFile} from 'node:child_process'
import {homedir} from 'node:os'
import {posix,win32} from 'node:path'
import {promisify} from 'node:util'
import manifest from '../orca-plugin.json' with {type:'json'}

const run=promisify(execFile)
const names=['git','glab','gh']
const platforms={linux:'Linux',darwin:'macOS',win32:'Windows'}
export const validDistribution=value=>typeof value==='string' &&
  /^[a-z\d_][a-z\d_. -]{0,127}$/i.test(value) && !/[. ]$/.test(value) && !/^docker-desktop(?:-data)?$/i.test(value)

export function hostDistribution(id) {
  try {
    const value=/^runtime:wsl:(.+)$/i.exec(decodeURIComponent(id))?.[1]
    if (validDistribution(value)) return value
  } catch { /* Unknown host. */ }
}

export function uncDistribution(root) {
  const value=/^\\\\wsl(?:\.localhost|\$)\\([^\\]+)\\/i.exec(root)?.[1]
  if (validDistribution(value)) return value
}

function absolute(path,windows) {
  if (!path || /[\0\r\n"]/.test(path) || path.split(/[\\/]/).includes('..')) return false
  return windows?/^[A-Za-z]:[\\/]/.test(path) && !path.slice(2).includes(':'):
    /^\/(?!\/)/.test(path) && !path.includes('\\')
}

async function executable(path) {
  try {
    if (!(await stat(path)).isFile()) return false
    await access(path,constants.X_OK)
    return true
  } catch {return false}
}

function defaults() {
  return {platform:process.platform,home:homedir(),path:process.env.PATH || '',
    executable:process.execPath,resources:process.resourcesPath,
    programs:process.env.ProgramFiles,local:process.env.LOCALAPPDATA,system:process.env.SystemRoot,
    execute:run,exists:executable}
}

// Prefer the launcher distributed with the running desktop. On Linux, a
// bare "orca" in PATH can be the GNOME screen reader.
export async function desktopBrowserCLI(sys=defaults()) {
  const windows=sys.platform==='win32'
  const path=windows?win32:posix
  const name={darwin:'orca',linux:'orca-ide',win32:'orca.exe'}[sys.platform]
  if (!name) return
  const roots=[sys.resources]
  if (sys.executable) {
    const bin=path.dirname(sys.executable)
    roots.push(sys.platform==='darwin'?path.join(bin,'..','Resources'):path.join(bin,'resources'))
  }
  if (windows) {
    if (sys.local) roots.push(path.join(sys.local,'Programs','orca','resources'))
    if (sys.programs) roots.push(path.join(sys.programs,'orca','resources'))
  } else if (sys.platform==='darwin') {
    roots.push('/Applications/Orca.app/Contents/Resources',path.join(sys.home,'Applications/Orca.app/Contents/Resources'))
  }
  const choices=roots.filter(dir=>absolute(dir,windows)).map(dir=>path.join(dir,'bin',name))
  if (!windows) choices.push(path.join(sys.home,'.orca/cli/bin/orca'),'/usr/local/bin/'+name)
  if (sys.platform==='linux') choices.push('/usr/bin/orca-ide')
  for (const file of new Set(choices)) {
    if (await sys.exists(file)) return {file,exe:file,cwd:sys.home,prefix:[]}
  }
}

function candidates(name,sys,home,wsl,override) {
  const windows=!wsl && sys.platform==='win32'
  const path=windows?win32:posix
  const exe=windows?name+'.exe':name
  if (override) {
    if (!absolute(override,windows) || (windows?path.basename(override).toLowerCase():path.basename(override))!==exe)
      return []
    return [override]
  }
  const dirs=[]
  if (windows) {
    const folder={git:'Git\\cmd',gh:'GitHub CLI',glab:'glab'}[name]
    dirs.push(path.join(sys.programs || 'C:\\Program Files',folder))
    if (sys.local) dirs.push(path.join(sys.local,'Programs',folder),path.join(sys.local,'Microsoft','WinGet','Links'))
    dirs.push(path.join(home,'scoop','shims'))
  } else {
    dirs.push(path.join(home,'.local/bin'))
    if (sys.platform==='darwin') dirs.push('/opt/homebrew/bin')
    dirs.push('/usr/local/bin','/usr/bin','/bin','/snap/bin')
    if (name==='glab') dirs.push(path.join(home,'go/bin'))
  }
  if (!wsl) dirs.push(...sys.path.split(path.delimiter).filter(dir=>absolute(dir,windows) &&
    path.resolve(dir)!==path.resolve(process.cwd())).slice(0,48))
  return [...new Set(dirs.map(dir=>path.join(dir,exe)))]
}

async function scan(settings,sys,wsl) {
  const home=wsl?.home || sys.home
  const windows=!wsl && sys.platform==='win32'
  const path=windows?win32:posix
  const location=wsl?'WSL · '+wsl.distro:platforms[sys.platform] || 'Local'
  async function resolve(choices) {
    for (const file of choices) {
      const target=wsl?'\\\\wsl.localhost\\'+wsl.distro+file.replaceAll('/','\\'):file
      if (!await sys.exists(target)) continue
      return {file,location,exe:wsl?.exe || file,cwd:sys.home,
        prefix:wsl?['-d',wsl.distro,'--cd',home,'--exec',file]:[]}
    }
  }
  const bin=path.join(home,'.local','lib','orca-review-desk',manifest.version,
    windows?'review-desk-inbox.exe':'review-desk-inbox')
  const [git,glab,gh,helper,orca]=await Promise.all([
    ...names.map(name=>resolve(candidates(name,sys,home,wsl,settings[name+'Path']?.trim()))),
    resolve([bin]),wsl && resolve([path.join(home,'.orca/cli/bin/orca')])
  ])
  return {git,glab,gh,helper,orca,distro:wsl?.distro}
}

export function installedDistributions(output) {
  const bytes=Buffer.from(output)
  const text=bytes.toString(bytes.includes(0)?'utf16le':'utf8')
  return [...new Set(text.split(/\r?\n/).map(line=>line.trim()).filter(validDistribution))]
}

async function scanWSL(settings,sys,preferred) {
  const exe=win32.join(sys.system || 'C:\\Windows','System32','wsl.exe')
  const options={timeout:5500,encoding:'buffer',maxBuffer:65536,windowsHide:true,shell:false,cwd:sys.home}
  const selected=settings.distribution?.trim()
  try {
    const result=await sys.execute(exe,['--list','--quiet'],options)
    const list=installedDistributions(result.stdout)
    const target=selected || (list.length===1?list[0]:await preferred?.())
    const distro=list.find(name=>name.toLowerCase()===target?.toLowerCase())
    if (!distro) {
      if (selected) return {notice:'The configured WSL distribution is unavailable.'}
      if (list.length>1) return {notice:'Choose your WSL distribution in Review Desk settings.'}
      return {}
    }
    const pwd=await sys.execute(exe,['-d',distro,'--cd','~','--exec','/bin/pwd'],options)
    const home=pwd.stdout.toString('utf8').trim()
    if (!absolute(home,false)) throw Error()
    return await scan(settings,sys,{exe,distro,home})
  } catch {
    return {notice:'WSL is unavailable. Check the distribution in Review Desk settings.'}
  }
}

// Resolve tools once per settings generation. A CLI never changes accounts
// just because the user focused a different repository.
export async function detect(settings={},sys=defaults(),preferred) {
  const windows=sys.platform==='win32'
  const mode=windows?settings.runtime || 'auto':'local'
  const [local,wsl]=await Promise.all([
    mode==='wsl'?{}:scan(settings,sys),
    mode==='local'?{}:scanWSL(settings,sys,preferred)
  ])
  const preferWSL=!!wsl.distro && (mode==='wsl' || settings.distribution?.trim() || wsl.orca)
  const pick=name=>preferWSL?wsl[name] || local[name]:local[name] || wsl[name]
  const glab=pick('glab')
  const helper=glab && (glab===wsl.glab?wsl:local).helper
  const notice=mode==='wsl' && !wsl.distro?wsl.notice || 'No WSL distribution found.':
    (settings.distribution?.trim() || (!local.glab && !local.gh))?wsl.notice:''
  return {local,wsl,glab,gh:pick('gh'),git:pick('git'),helper,notice:notice || '',settings}
}

export function executeTool(tool,args,options={},execute=run) {
  return execute(tool.exe,[...tool.prefix,...args],{...options,cwd:tool.cwd,shell:false,windowsHide:true})
}

export function runtimeFor(orca,system) {
  let scan
  async function preferred() {
    const {workspaces}=await orca.host.call('workspace.list',{})
    const hosts=new Set(workspaces.map(w=>hostDistribution(w.hostId) || uncDistribution(w.path)).filter(Boolean))
    if (hosts.size===1) return [...hosts][0]
  }
  return {
    get() {
      return scan??=Promise.resolve().then(async()=>{
        const settings=await orca.settings?.get() || {}
        return detect(settings,system,preferred)
      }).catch(()=>{scan=null;throw Error('Could not read the Review Desk environment. Check plugin settings.')})
    },
    clear(){scan=null}
  }
}

// The setup page only receives a location label and a bounded status. Opening
// it reuses the current inbox result and never runs auth commands on its own.
export function registerEnvironment(orca,runtime,api,snapshotFor) {
  const states=new Map()
  let nextScan=0
  function record(provider,error) {
    states.set(provider,!error?'Connected':/Sign in/.test(error)?'Sign in required':
      /rate limit/.test(error)?'Rate limited':/Access denied/.test(error)?'Access denied':'Check connection')
  }
  orca.panels.handle('desk.environment',async(input,{signal})=>{
    if (input?.rescan===true && Date.now()>=nextScan) {
      nextScan=Date.now()+3000
      runtime.reset()
    }
    const tools=await runtime.get()
    const describe=(name,provider)=>{
      const command=tools[name]
      if (!command) return {state:tools.settings[name+'Path']?.trim()?'Check path':'Not installed'}
      return {location:command.location,state:provider?
        states.get(provider) || (snapshotFor(provider)?.login?'Connected':'Installed'):'Ready'}
    }
    if (input?.check==='github' || input?.check==='gitlab') {
      const provider=input.check
      const name=provider==='github'?'gh':'glab'
      if (tools[name] && !states.get(provider)) {
        try {
          const user=await api(name,['user'],signal)
          if (!(name==='gh'?user.login:user.username)) throw Error('Sign in')
          if (tools===await runtime.get()) record(provider)
        } catch(error) {
          if (tools===await runtime.get()) record(provider,error.message)
        }
      }
    }
    return {notice:tools.notice,git:describe('git'),glab:describe('glab','gitlab'),gh:describe('gh','github'),
      helper:tools.helper?{location:tools.helper.location,state:'Installed'}:{state:'Optional'}}
  })
  return {record,clear:()=>states.clear()}
}
