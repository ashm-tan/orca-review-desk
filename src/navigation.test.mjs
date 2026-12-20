import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,mkdir,readFile,writeFile,symlink,readdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {markerFor,workspaceRoot,registerNavigation} from './navigation.mjs'
import {focusKey} from './workspace.mjs'

const item={url:'https://gitlab.com/group/app/-/merge_requests/57',kind:'reviews',provider:'gitlab',title:'Private MR'}
const panel={panel:{surface:'panel'}},editor={panel:{surface:'editor'}}
const launcher='.orca/Review Desk'
async function temporary(t) {
  const dir=await mkdtemp(join(tmpdir(),'desk-route-'))
  t.after(()=>rm(dir,{force:true,recursive:true}))
  return dir
}

test('the + menu opens an empty, disposable document while the palette command targets the named editor',async()=>{
  const manifest=JSON.parse(await readFile(new URL('../orca-plugin.json',import.meta.url),'utf8'))
  const {newFiles,commands,customEditors}=manifest.contributes
  assert.equal(newFiles.length,1)
  const [shortcut]=newFiles
  assert.equal(shortcut.id,'desk')
  assert.equal(shortcut.title,'Review Desk')
  assert.equal(shortcut.icon,manifest.icon)
  assert.equal(shortcut.extension,'.review-desk')
  // Orca keeps template content on disk, even when the tab was untouched.
  assert.equal(Object.hasOwn(shortcut,'template'),false)
  assert.deepEqual(commands.find(c=>c.id==='openDesk'),{id:'openDesk',title:'Open Review Desk',when:'workspace'})
  const desk=customEditors.find(e=>e.id==='desk')
  assert.ok(desk.extensions.includes(shortcut.extension))
  assert.deepEqual(desk.filenames,['Review Desk'])
  assert.deepEqual(desk.extensions,['.review-desk','.gitlab-desk','.github-desk'])
})

test('WSL resolution accepts only this paired host or an explicit local path',()=>{
  const path='/home/alex/repo'
  assert.equal(workspaceRoot({hostId:'runtime:wsl%3Aubuntu-24.04',path},'win32','Ubuntu-24.04'),'\\\\wsl.localhost\\Ubuntu-24.04\\home\\alex\\repo')
  assert.equal(workspaceRoot({hostId:'runtime:wsl:debian',path},'win32','Debian'),'\\\\wsl.localhost\\Debian\\home\\alex\\repo')
  assert.throws(()=>workspaceRoot({hostId:'runtime:wsl:other',path},'win32','Debian'))
  assert.throws(()=>workspaceRoot({hostId:'local',path:'\\\\wsl$\\other\\home\\repo'},'win32','Debian'))
  assert.throws(()=>workspaceRoot({hostId:'ssh:remote',path},'win32'))
  assert.throws(()=>workspaceRoot({hostId:'local',path:'\\\\external\\share'},'win32'))
  assert.throws(()=>workspaceRoot({hostId:'local',path:'/repo/../folder'},'linux'))
})

test('a marker has no review data and is never overwritten or written through a linked directory',async t=>{
  const dir=await temporary(t)
  const marker=await markerFor(dir)
  assert.match(marker,/^review-desk:[a-f0-9-]{36}$/)
  assert.equal(await markerFor(dir),marker)
  const path=join(dir,launcher)
  assert.equal(await readFile(path,'utf8'),marker+'\n')
  await writeFile(path,'user document')
  await assert.rejects(markerFor(dir))
  assert.equal(await readFile(path,'utf8'),'user document')
  const other=await temporary(t)
  const target=join(dir,'outside')
  await mkdir(target)
  await symlink(target,join(other,'.orca'),'junction')
  await assert.rejects(markerFor(other))
  assert.deepEqual(await readdir(target),[])
})

test('a new and an existing tab can each claim a sidebar selection once',async t=>{
  const root=await temporary(t)
  const handlers={},opens=[],seen=[]
  let marker,busy=false
  const take=payload=>handlers['desk.take']({...payload,busy},editor)
  const orca={
    host:{call:async(name,args)=>{
      if (name==='workspace.readContext') return {workspaceId:'a'}
      if (name==='workspace.list') return {workspaces:[{id:'a',hostId:'local',path:root}]}
      assert.equal(name,'editor.open')
      assert.deepEqual(args,{workspaceId:'a',path:launcher})
      opens.push(args)
      marker=(await readFile(join(root,args.path),'utf8')).trim()
      assert.deepEqual(handlers['desk.take']({marker},panel),{})
      assert.deepEqual(take({marker:'unrelated'}),{})
      if (opens.length===1) seen.push(take({marker}).item)
    }},
    panels:{handle:(name,fn)=>{handlers[name]=fn},post:(name,payload)=>{
      assert.equal(name,'desk.navigate')
      assert.deepEqual(payload,{marker})
      seen.push(take(payload).item)
    }}
  }
  registerNavigation(orca,url=>url===item.url?item:undefined)
  assert.deepEqual(handlers['desk.surface']({},panel),{surface:'panel'})
  assert.deepEqual(handlers['desk.surface']({},editor),{surface:'editor'})
  const open=()=>handlers['desk.open'](item,panel)
  assert.ok((await handlers['desk.open']({url:'https://example.org'},panel)).error)
  assert.ok((await handlers['desk.open'](item,editor)).error)
  assert.deepEqual(await open(),{opened:true})
  assert.deepEqual(take({marker}),{})
  assert.deepEqual(await open(),{opened:true})
  assert.equal(opens.length,2)
  assert.deepEqual(seen,[item,item])
  busy=true
  assert.ok((await open()).error)
  assert.equal(seen.at(-1),undefined)
  assert.deepEqual(take({marker}),{})
})

test('a workspace switch during navigation cannot create a marker or open the wrong editor',async t=>{
  const root=await temporary(t)
  const handlers={}
  let id='before',opens=0
  const host={call:async name=>{
    if (name==='workspace.readContext') return {workspaceId:id}
    if (name==='workspace.list') {
      const entry={id,path:root,hostId:'local'}
      id='after'
      return {workspaces:[entry]}
    }
    opens++
  }}
  registerNavigation({host,panels:{handle:(key,fn)=>handlers[key]=fn}},()=>item)
  assert.deepEqual(await handlers['desk.open']({...item,scopeKey:'old'},panel),{changed:true})
  assert.deepEqual(await handlers['desk.open'](item,panel),{changed:true})
  assert.equal(opens,0)
  assert.deepEqual(await readdir(root),[])
})

test('palette, sidebar and review reuse one file per workspace, including concurrent opens',async t=>{
  const roots={a:await temporary(t),b:await temporary(t)}
  const handlers={},commands={},opened=[],seen=[]
  let id='a',busy=false
  const take=({marker})=>seen.push(handlers['desk.take']({marker,busy},editor))
  registerNavigation({
    commands:{register:(name,fn)=>commands[name]=fn},
    panels:{handle:(name,fn)=>handlers[name]=fn,post:(_,payload)=>take(payload)},
    host:{call:async(name,args)=>{
      if (name==='workspace.readContext') return {workspaceId:id}
      if (name==='workspace.list') return {workspaces:Object.entries(roots).map(([id,path])=>({id,path,hostId:'local'}))}
      assert.equal(name,'editor.open')
      assert.deepEqual(args,{workspaceId:id,path:launcher})
      opened.push(args)
      if (opened.length===1) take({marker:(await readFile(join(roots[id],launcher),'utf8')).trim()})
    }}
  },url=>url===item.url?item:undefined)
  const input={provider:'github',scopeKey:focusKey({workspaceId:'a'}),path:'not-a-launcher'}
  const open=()=>handlers['desk.openTab'](input,panel)
  assert.ok((await handlers['desk.openTab'](input,editor)).error)
  assert.ok((await handlers['desk.openTab']({provider:'unknown'},panel)).error)
  assert.equal(opened.length,0)
  const batch=await Promise.all(Array.from({length:10},open))
  assert.ok(batch.every(result=>result.opened))
  assert.equal(opened.length,1)
  assert.deepEqual(seen,[{inbox:true,provider:'github'}])
  const first=await readFile(join(roots.a,launcher),'utf8')
  assert.equal(await commands.openDesk(),'Review Desk opened.')
  assert.deepEqual(seen.at(-1),{inbox:true})
  assert.deepEqual(await handlers['desk.open'](item,panel),{opened:true})
  assert.deepEqual(seen.at(-1),{item})
  busy=true
  assert.match((await open()).error,/busy/)
  assert.deepEqual(seen.at(-1),{})
  busy=false
  id='b'
  assert.deepEqual(await open(),{changed:true})
  assert.deepEqual(await readdir(roots.b),[])
  assert.equal(await commands.openDesk(),'Review Desk opened.')
  assert.notEqual(await readFile(join(roots.b,launcher),'utf8'),first)
  assert.equal(opened.length,5)
  assert.equal(await readFile(join(roots.a,launcher),'utf8'),first)
  for (const root of Object.values(roots)) {
    assert.deepEqual(await readdir(root),['.orca'])
    assert.deepEqual(await readdir(join(root,'.orca')),['Review Desk'])
  }
})

test('an unrelated file or missing workspace never causes a renamed fallback launcher',async t=>{
  const root=await temporary(t)
  const commands={}
  let focus={workspaceId:'a'},opens=0
  registerNavigation({
    commands:{register:(name,fn)=>commands[name]=fn},
    panels:{handle:()=>{}},
    host:{call:async name=>{
      if (name==='workspace.readContext') return focus
      if (name==='workspace.list') return {workspaces:[{id:'a',path:root,hostId:'local'}]}
      opens++
    }}
  },()=>{})
  await mkdir(join(root,'.orca'))
  await writeFile(join(root,launcher),'private notes')
  assert.match(await commands.openDesk(),/Could not open/)
  focus=null
  assert.match(await commands.openDesk(),/Could not open/)
  assert.equal(opens,0)
  assert.equal(await readFile(join(root,launcher),'utf8'),'private notes')
  assert.deepEqual(await readdir(join(root,'.orca')),['Review Desk'])
})
