import {executeTool,uncDistribution} from './runtime.mjs'

// The caller never supplies a path or a remote. Strip credentials and keep
// only the forge and the complete namespace, including nested GitLab groups.
export function remoteProject(value) {
  const scp=/^(?:[^/@:\s]+@)?(github\.com|gitlab\.com):([^/].*)$/i.exec(value)
  let host,path
  if (scp) [,host,path]=scp
  else {
    if (!/^(?:https?|ssh|git):\/\//i.test(value) || /[?#\\]|\s|\/\.{1,2}\//.test(value)) return null
    try {
      const url=new URL(value)
      if (url.port && url.port!=='22') return null
      host=url.hostname
      path=url.pathname.slice(1)
    } catch {return null}
  }
  host=host.toLowerCase()
  if (!['github.com','gitlab.com'].includes(host)) return null
  const repo=path.replace(/\/+$/,'').replace(/\.git$/i,'')
  const parts=repo.split('/')
  if (parts.length<2 || (host==='github.com' && parts.length!==2) ||
      parts.some(part=>!/^[\w.-]+$/.test(part) || part==='.' || part==='..')) return null
  return {provider:host==='github.com'?'github':'gitlab',repo}
}

export function matchRemotes(text) {
  const candidates=new Map()
  for (const line of text.split(/\r?\n/)) {
    const entry=/^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line)
    if (!entry) continue
    const project=remoteProject(entry[2])
    if (!project) continue
    if (entry[1]==='origin') return project
    candidates.set(project.provider+'/'+project.repo.toLowerCase(),project)
  }
  return candidates.size===1?[...candidates.values()][0]:null
}

export function gitDirectory(root) {
  if (typeof root!=='string' || /[\0\r\n]/.test(root)) return null
  const unc=uncDistribution(root) && /^\\\\wsl(?:\.localhost|\$)\\[^\\]+\\(.+)$/i.exec(root)
  const drive=/^([A-Za-z]):[\\/](.*)$/.exec(root)
  const path=unc?'/'+unc[1].replaceAll('\\','/'):
    drive?'/mnt/'+drive[1].toLowerCase()+'/'+drive[2].replaceAll('\\','/'):root
  if (!/^\/(?!\/)/.test(path) || path.includes('\\') || path.split('/').includes('..')) return null
  return path
}

export async function repositoryAt(root,tools,execute) {
  let path=gitDirectory(root)
  if (!path) return null
  const distro=uncDistribution(root)
  if (distro && distro.toLowerCase()!==tools.wsl.distro?.toLowerCase()) return null
  const drive=/^[a-z]:[\\/]/i.test(root)
  const git=distro?tools.wsl.git:tools.local.git || (drive && tools.wsl.git)
  if (!git) return null
  if (drive && git===tools.local.git) path=root
  try {
    const {stdout}=await executeTool(git,['--no-optional-locks','-C',path,'remote','-v'],
      {timeout:4500,maxBuffer:256*1024},execute)
    return matchRemotes(stdout)
  } catch (error) {
    if (error.code===128 && /not a git repository/i.test(error.stderr || '')) return null
    // A failed WSL invocation is not proof the folder is unversioned. Do not
    // cache it as a global scope or expose the raw command or its output.
    throw Error('Repository lookup unavailable.')
  }
}
