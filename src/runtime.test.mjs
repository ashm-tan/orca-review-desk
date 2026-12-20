import test from 'node:test'
import assert from 'node:assert/strict'
import {detect,executeTool,hostDistribution,installedDistributions,registerEnvironment,runtimeFor,uncDistribution} from './runtime.mjs'
import {repositoryAt} from './repository.mjs'
import manifest from '../orca-plugin.json' with {type:'json'}

function system(platform,files=[],distros=['Debian']) {
  const commands=[],checks=[]
  return {
    platform,system:'D:\\Windows',programs:'D:\\Program Files',local:'D:\\Users\\jo\\AppData\\Local',
    home:platform==='win32'?'D:\\Users\\jo':'/Users/jo',commands,checks,path:'',
    exists:async file=>{checks.push(file);return files.includes(file)},
    execute:async(exe,args,options)=>{
      assert.equal(exe,'D:\\Windows\\System32\\wsl.exe')
      assert.equal(options.shell,false)
      assert.equal(options.windowsHide,true)
      commands.push(args)
      if (args[0]==='--list') return {stdout:Buffer.from(distros.join('\r\n')+'\r\n','utf16le')}
      assert.deepEqual(args.slice(2),['--cd','~','--exec','/bin/pwd'])
      return {stdout:Buffer.from('/home/jo\n')}
    }
  }
}

test('Linux, Homebrew on Intel and Apple Silicon and an isolated GitHub-only install',async()=>{
  for (const [platform,dir] of [['linux','/usr/bin'],['darwin','/usr/local/bin'],['darwin','/opt/homebrew/bin']]) {
    const sys=system(platform,[dir+'/gh'])
    const tools=await detect({},sys)
    assert.equal(tools.gh.exe,dir+'/gh')
    assert.deepEqual(tools.gh.prefix,[])
    assert.equal(tools.glab,undefined)
    assert.equal(tools.git,undefined)
    assert.equal(tools.helper,undefined)
    assert.deepEqual(sys.commands,[])
  }
})

test('explicit path is an absolute executable name, never a shell string or a silent account fallback',async()=>{
  const glab='/opt/CLI tools/glab'
  const sys=system('linux',[glab,'/usr/bin/glab','/opt/bin/gh','./git'])
  sys.path='.:/opt/bin:relative'
  const tools=await detect({glabPath:glab},sys)
  assert.equal(tools.git,undefined)
  assert.equal(tools.gh.file,'/opt/bin/gh')
  await executeTool(tools.glab,['api','user'],{shell:true},async(exe,args,opts)=>{
    assert.equal(exe,glab)
    assert.equal(opts.shell,false)
    assert.equal(opts.cwd,sys.home)
    assert.deepEqual(args,['api','user'])
  })
  for (const value of ['relative/glab','/bin/glab -v','/tmp/../usr/bin/glab','/bin/bash','/opt/missing/glab','//server/glab'])
    assert.equal((await detect({glabPath:value},sys)).glab,undefined)
})

test('native Windows keeps drive paths, executes .exe directly and never probes WSL in local mode',async()=>{
  const git='D:\\Program Files\\Git\\cmd\\git.exe'
  const gh='D:\\Program Files\\GitHub CLI\\gh.exe'
  const sys=system('win32',[git,gh])
  const tools=await detect({runtime:'local'},sys)
  assert.equal(tools.gh.file,gh)
  assert.equal(tools.glab,undefined)
  assert.deepEqual(sys.commands,[])
  const path='D:\\workspace\\a & b'
  const repo=await repositoryAt(path,tools,async(exe,args,opts)=>{
    assert.equal(exe,git)
    assert.equal(opts.shell,false)
    assert.deepEqual(args,['--no-optional-locks','-C',path,'remote','-v'])
    return {stdout:'origin\thttps://github.com/example/tools.git (fetch)\r\n'}
  })
  assert.deepEqual(repo,{provider:'github',repo:'example/tools'})
})

test('Windows auto detects the paired WSL home and versioned accelerator without mixing CLI environments',async()=>{
  const native='D:\\Program Files\\GitHub CLI\\gh.exe'
  const unc='\\\\wsl.localhost\\Debian'
  const folder='/home/jo/.local/lib/orca-review-desk/'+manifest.version
  const paths=['/home/jo/.local/bin/glab','/usr/bin/git','/home/jo/.orca/cli/bin/orca',folder+'/review-desk-inbox']
  const sys=system('win32',[native,...paths.map(p=>unc+p.replaceAll('/','\\'))],['docker-desktop','Debian'])
  const tools=await detect({},sys)
  assert.equal(tools.gh.exe,native)
  assert.equal(tools.wsl.distro,'Debian')
  assert.equal(tools.glab.file,paths[0])
  assert.equal(tools.helper.file,paths[3])
  assert.deepEqual(tools.glab.prefix,['-d','Debian','--cd','/home/jo','--exec',paths[0]])
  assert.equal(sys.commands.length,2)
  assert.equal((await detect({runtime:'wsl'},sys)).gh,undefined)
  assert.equal((await detect({runtime:'local'},sys)).helper,undefined)
})

test('unknown, ambiguous and malformed distribution names never become command arguments',async()=>{
  const sys=system('win32',[],['Debian','Ubuntu','-d bad','\\\\share','../escape','docker-desktop'])
  assert.match((await detect({},sys)).notice,/Choose/)
  for (const distribution of ['Unknown','-d bad','../escape'])
    assert.equal((await detect({runtime:'wsl',distribution},sys)).wsl.distro,undefined)
  assert.ok(sys.commands.every(args=>args[0]==='--list'))
  assert.equal((await detect({distribution:'uBuNtU'},sys)).wsl.distro,'Ubuntu')
  assert.equal((await detect({},sys,async()=>'Debian')).wsl.distro,'Debian')
  assert.deepEqual(installedDistributions('Fedora\n\nDebian\r\nFedora\n'),['Fedora','Debian'])
  assert.equal(hostDistribution('runtime:wsl%3ADebian'),'Debian')
  assert.equal(hostDistribution('%bad'),undefined)
  assert.equal(uncDistribution('\\\\server\\share\\repo'),undefined)
})

test('discovery is shared across panels and allows an explicit rescan after installation',async()=>{
  let reads=0
  const files=[]
  const runtime=runtimeFor({settings:{get:async()=>{reads++;return {}}}},system('linux',files))
  const snapshots=await Promise.all(Array.from({length:12},()=>runtime.get()))
  assert.equal(reads,1)
  assert.ok(snapshots.every(s=>s===snapshots[0] && !s.glab))
  files.push('/usr/bin/glab')
  runtime.clear()
  assert.equal((await runtime.get()).glab.file,'/usr/bin/glab')
  assert.equal(reads,2)
})

test('setup is passive, separates provider sign-ins and never returns executable paths or CLI errors',async()=>{
  const tools=await detect({},system('linux',['/usr/bin/gh','/usr/bin/glab']))
  let handler,reset=0,calls=0
  const orca={panels:{handle:(name,fn)=>{assert.equal(name,'desk.environment');handler=fn}}}
  const state=registerEnvironment(orca,{get:async()=>tools,reset:()=>{reset++;state.clear()}},
    async(name,args)=>{calls++;assert.equal(name,'gh');assert.deepEqual(args,['user']);throw Error('Sign in · private detail')},
    provider=>provider==='gitlab'?{login:'private login'}:null)
  const first=await handler({},{})
  assert.equal(first.git.state,'Not installed')
  assert.equal(first.glab.state,'Connected')
  assert.equal(first.gh.state,'Installed')
  assert.equal(first.helper.state,'Optional')
  assert.equal(calls,0)
  const next=await handler({check:'github',path:'private path'},{})
  assert.equal(next.gh.state,'Sign in required')
  assert.doesNotMatch(JSON.stringify(next),/private|\/usr\/bin/)
  await handler({check:'github'},{})
  assert.equal(calls,1)
  await handler({rescan:true},{})
  await handler({rescan:true},{})
  assert.equal(reset,1)
})

test('runtime selection cannot dispatch Windows shell scripts or credentials via a host path',async()=>{
  const sys=system('win32',['C:\\Tools\\gh.exe','C:\\Tools\\gh.cmd','C:\\Tools\\gh.bat'])
  for (const ghPath of ['C:\\Tools\\gh.cmd','C:\\Tools\\gh.bat','C:\\Tools\\gh.exe /test','\\\\host\\bin\\gh.exe','C:\\bad:folder\\gh.exe'])
    assert.equal((await detect({runtime:'local',ghPath},sys)).gh,undefined)
  const tool=(await detect({runtime:'local',ghPath:'C:\\Tools\\gh.exe'},sys)).gh
  assert.equal(tool.exe,'C:\\Tools\\gh.exe')
})
