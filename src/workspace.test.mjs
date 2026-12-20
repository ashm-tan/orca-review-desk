import test from 'node:test'
import assert from 'node:assert/strict'
import {focusKey,resolveWorkspace,workspaceScope} from './workspace.mjs'

const path='/home/viewer/work/project'
const identity={key:'wt2:local:known-id',executionHostId:'local'}
const row={id:'repo::'+path,identity,path,hostId:'local',displayName:'feature',branch:'refs/heads/feature'}
const identityId='identity:'+identity.key
const root='\\\\wsl.localhost\\Ubuntu-24.04\\home\\viewer\\work\\project'
const repo={provider:'gitlab',repo:'team/product'}
function fixture() {
  const f={rows:[],focus:{workspaceId:identityId},paired:[row],calls:[],commands:[]}
  f.orca={host:{call:async name=>{
    f.calls.push(name)
    if (name==='workspace.readContext') return f.focus
    assert.equal(name,'workspace.list')
    return {workspaces:f.rows,truncated:f.truncated}
  }}}
  const orca={exe:'C:\\Windows\\System32\\wsl.exe',
    prefix:['-d','Ubuntu-24.04','--cd','/home/viewer','--exec','/home/viewer/.orca/cli/bin/orca']}
  const runtime={get:async()=>({wsl:{distro:'Ubuntu-24.04',orca}})}
  f.options={platform:'win32',runtime,execute:async(cmd,args,options)=>{
    assert.equal(cmd,'C:\\Windows\\System32\\wsl.exe')
    assert.equal(options.shell,false)
    assert.deepEqual(args.slice(0,7),['-d','Ubuntu-24.04','--cd','/home/viewer','--exec','/home/viewer/.orca/cli/bin/orca','worktree'])
    f.commands.push(args.slice(7))
    const result=args[7]==='list'?{worktrees:f.paired,truncated:f.pairedTruncated}:{worktree:f.paired[0]}
    return {stdout:JSON.stringify({result})}
  }}
  f.resolve=(options={})=>resolveWorkspace(f.orca,f.focus,{...f.options,...options})
  return f
}

test('the paired runtime accepts verified legacy and identity selectors even without a terminal',async()=>{
  const f=fixture()
  for (const id of [identityId,row.id]) {
    f.focus={workspaceId:id,terminals:[]}
    assert.deepEqual(await f.resolve(),{id:row.id,root})
    assert.ok(!focusKey(f.focus).includes(path))
  }
  assert.deepEqual(f.commands,[['show','--worktree',identityId,'--json'],['show','--worktree','id:'+row.id,'--json']])
  f.rows=[{...row,hostId:'runtime:wsl%3Aubuntu-24.04'}]
  assert.deepEqual(await f.resolve(),{id:row.id,root})
  assert.equal(f.commands.length,2)
})

test('never substitute a same-named tree on a different host, or trust a mismatched WSL response',async()=>{
  const f=fixture()
  f.rows=[{...row,hostId:'ssh:another-host'}]
  await assert.rejects(f.resolve(),/unavailable/)
  assert.equal(f.commands.length,0)
  f.rows=[]
  for (const fields of [{identity:{key:'other'}},{hostId:'ssh:elsewhere'},{isArchived:true},
      {path:'/other'},{identity:{...identity,executionHostId:'ssh:elsewhere'}},{id:'unknown'}]) {
    f.paired=[{...row,...fields}]
    await assert.rejects(f.resolve(),/unavailable/)
  }
  const previous=f.commands.length
  for (const id of ['identity:malformed\nvalue','folder:unknown','--worktree','identity:../bad']) {
    f.focus={workspaceId:id,displayName:'feature',branch:'feature'}
    await assert.rejects(f.resolve(),/unavailable/)
  }
  assert.equal(f.commands.length,previous)
})

test('legacy name and branch matching is read-only, exact, and fails closed on ambiguity or truncation',async()=>{
  const f=fixture()
  f.focus={displayName:'feature',branch:'feature',terminals:[]}
  await assert.rejects(f.resolve(),/unavailable/)
  assert.equal(f.commands.length,0)
  const read=()=>f.resolve({readOnly:true})
  assert.equal((await read()).root,root)
  f.rows=[{id:'local',name:'feature',path:'D:\\work',branch:'feature',hostId:'local'}]
  await assert.rejects(read(),/unavailable/)
  f.rows[0].branch='different'
  assert.equal((await read()).root,root)
  f.pairedTruncated=true
  await assert.rejects(read(),/unavailable/)
  f.pairedTruncated=false
  f.truncated=true
  await assert.rejects(read(),/unavailable/)
})

test('polling checks only local focus, reuses a verified project and refreshes on demand',async()=>{
  const f=fixture()
  let now=1,git=0
  const read=workspaceScope(f.orca,async path=>{
    assert.equal(path,root)
    git++
    return repo
  },{...f.options,now:()=>now})
  const [one,two]=await Promise.all([read(),read()])
  assert.deepEqual(one,two)
  assert.deepEqual(one.project,repo)
  assert.equal(git,1)
  assert.equal(f.commands.length,1)
  const start=f.calls.length
  for (let i=0;i<10;i++) {
    now+=5000
    assert.deepEqual(await read(),one)
  }
  assert.deepEqual(f.calls.slice(start),Array(10).fill('workspace.readContext'))
  assert.equal(git,1)
  await read(true)
  assert.equal(git,2)
  now+=61000
  await read()
  assert.equal(git,3)
})

test('focus moving while Git is in flight discards the old response and a plain folder stays global',async()=>{
  const f=fixture()
  const gate=Promise.withResolvers(),started=Promise.withResolvers()
  const read=workspaceScope(f.orca,async path=>{
    if (path!==root) return null
    started.resolve()
    await gate.promise
    return repo
  },f.options)
  const first=read()
  await started.promise
  f.rows=[{id:'folder:docs',path:'D:\\docs',kind:'folder',hostId:'local'}]
  f.focus={workspaceId:'folder:docs'}
  const folder=await read()
  gate.resolve()
  assert.deepEqual(await first,{changed:true})
  assert.deepEqual(folder,{key:focusKey(f.focus),project:null})
  f.focus=null
  assert.deepEqual(await read(),{key:'',project:null})
})

test('a failed host lookup is retryable and command errors never leak into the UI',async()=>{
  const f=fixture()
  let attempts=0
  const execute=async(...args)=>{
    if (!attempts++) throw Error('temporary failure with private details')
    return f.options.execute(...args)
  }
  const read=workspaceScope(f.orca,async()=>repo,{...f.options,execute})
  const result=await read()
  assert.equal(result.unavailable,true)
  assert.ok(!JSON.stringify(result).includes('private'))
  assert.deepEqual((await read()).project,repo)
})
