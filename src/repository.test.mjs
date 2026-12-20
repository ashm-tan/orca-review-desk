import test from 'node:test'
import assert from 'node:assert/strict'
import {gitDirectory,matchRemotes,remoteProject,repositoryAt} from './repository.mjs'
import {registerNavigation} from './navigation.mjs'

const project={provider:'gitlab',repo:'org/cloud/Platform'}
const gitlab='git@gitlab.com:org/cloud/Platform.git'
const github='ssh://git@github.com:22/team/app.git'

test('match the complete project, never a basename or a credential-bearing string',()=>{
  for (const url of [gitlab,'https://someone:private@gitlab.com/org/cloud/Platform.git/',
    'ssh://git@GITLAB.COM/org/cloud/Platform']) assert.deepEqual(remoteProject(url),project)
  assert.deepEqual(remoteProject(github),{provider:'github',repo:'team/app'})
  for (const url of ['gitlab.com.local:x/y.git','https://gitlab.com@other.test/x/y',
    'ssh://gitlab.com/../../x/y','https://github.com/a/b/c.git','file:///tmp/app',
    'ssh://localhost/app','git@gitlab.com:x/../b','https://gitlab.com/a/b?q=secret'])
    assert.equal(remoteProject(url),null)
})

test('use the fetch origin, or one unambiguous supported fetch remote',()=>{
  const fork='fork\t'+github+' (fetch)\r\n'
  const line='origin\t'+gitlab+' (fetch)\n'
  assert.deepEqual(matchRemotes(fork+line),project)
  assert.deepEqual(matchRemotes(line.replace('origin','upstream')+fork.replace('fetch','push')),project)
  assert.equal(matchRemotes(line.replace('origin','upstream')+fork),null)
  assert.equal(matchRemotes(''),null)
})

test('resolve only local and known WSL paths through a fixed, read-only git operation',async()=>{
  assert.equal(gitDirectory('C:\\Code\\my repo'),'/mnt/c/Code/my repo')
  assert.equal(gitDirectory('D:/Code/app'),'/mnt/d/Code/app')
  assert.equal(gitDirectory('\\\\wsl$\\Ubuntu-24.04\\home\\a'),'/home/a')
  for (const path of ['\\\\remote\\share','/tmp/../etc','bad','//bad/sub','/root\narg'])
    assert.equal(gitDirectory(path),null)
  let calls=0
  const local={git:{exe:'/usr/bin/git',prefix:[]}}
  const wsl={distro:'Ubuntu-24.04',git:{exe:'C:\\Windows\\System32\\wsl.exe',
    prefix:['-d','Ubuntu-24.04','--cd','/home/me','--exec','/usr/bin/git']}}
  const found=await repositoryAt('\\\\wsl.localhost\\Ubuntu-24.04\\home\\my repo',{local,wsl},async(cmd,args,opts)=>{
    calls++
    assert.equal(cmd,'C:\\Windows\\System32\\wsl.exe')
    assert.equal(opts.shell,false)
    assert.deepEqual(args.slice(-6),['/usr/bin/git','--no-optional-locks','-C','/home/my repo','remote','-v'])
    return {stdout:'origin\t'+gitlab+' (fetch)\n'}
  })
  assert.deepEqual(found,project)
  assert.equal(calls,1)
  const plain=async()=>{throw Object.assign(Error(),{code:128,stderr:'fatal: not a git repository'})}
  assert.equal(await repositoryAt('/tmp',{local,wsl},plain),null)
  assert.equal(await repositoryAt('/tmp',{local:{},wsl:{}}),null)
  assert.equal(await repositoryAt('\\\\wsl$\\Other\\home\\test',{local,wsl},plain),null)
  await assert.rejects(repositoryAt('/tmp',{local,wsl},async()=>{throw Error('private details')}),
    {message:'Repository lookup unavailable.'})
})

test('only sidebar can follow the host focus and frame paths are ignored',async()=>{
  const panels={},paths=[]
  const current={id:'active',path:process.platform==='win32'?'C:\\work\\real':'/work/real',hostId:'local'}
  const host={call:async op=>op==='workspace.readContext'?{workspaceId:'active'}:{workspaces:[current]}}
  registerNavigation({panels:{handle:(key,fn)=>panels[key]=fn},host},()=>{},async path=>{
    paths.push(path)
    return project
  })
  const read=surface=>panels['desk.scope']({path:'/untrusted',force:true},{panel:{surface}})
  assert.deepEqual(await read('editor'),{project:null})
  assert.deepEqual((await read('panel')).project,project)
  current.hostId='remote'
  assert.equal((await read('panel')).unavailable,true)
  assert.deepEqual(paths,[current.path])
})
