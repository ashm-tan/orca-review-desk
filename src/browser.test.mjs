import test from 'node:test'
import assert from 'node:assert/strict'
import {desktopBrowserCLI} from './runtime.mjs'
import {registerBrowser} from './browser.mjs'
import {orcaWebLink} from './review-links.mjs'
import manifest from '../orca-plugin.json' with {type:'json'}

const url='https://gitlab.com/team/app/-/merge_requests/17/diffs'
const pr='https://github.com/team/app/pull/17/files'
const home='/home/viewer'
const cli={exe:'/opt/Orca/resources/bin/orca-ide',prefix:[],cwd:home}
function fixture() {
  const f={id:'repo::/worktree',tabs:new Map(),calls:[],contexts:0}
  const host={call:async name=>{
    if (name==='workspace.readContext') {
      f.contexts++
      return {workspaceId:f.focus || f.id}
    }
    assert.equal(name,'workspace.list')
    await f.wait
    return {workspaces:[{id:f.id,path:'/worktree',hostId:'local'}]}
  }}
  const execute=async(exe,args,options)=>{
    assert.equal(exe,cli.exe)
    assert.equal(options.cwd,home)
    assert.equal(options.shell,false)
    assert.equal(args[0],'tab')
    assert.equal(args.at(-1),'--json')
    f.calls.push(args)
    const op=args[1]
    const page=args[5]
    const ok=result=>({stdout:JSON.stringify({ok:true,result})})
    if (f.error) throw Error('private browser failure')
    if (op==='create') {
      const browserPageId='page-'+f.calls.length
      f.tabs.set(browserPageId,page)
      return ok({browserPageId})
    }
    if (op==='switch') return ok({})
    assert.equal(op,'show')
    if (!f.tabs.has(page)) throw Object.assign(Error('closed'),{stdout:JSON.stringify({
      ok:false,error:{code:'browser_tab_not_found'}
    })})
    return ok({tab:{browserPageId:page,url:f.tabs.get(page)}})
  }
  let request
  const panels={handle(name,fn){assert.equal(name,'desk.openLink');request=fn}}
  f.reset=registerBrowser({panels,host},null,{desktop:async()=>f.missing?undefined:cli,platform:'linux',execute})
  f.open=(link=url,surface='editor',signal)=>request({url:link,workspaceId:'other',exe:'fake',args:['goto']},{panel:{surface},signal})
  return f
}

test('only canonical review links and known setup pages go through Orca CLI',async()=>{
  assert.equal(manifest.contributes.settings.find(s=>s.key==='browser').default,'orca')
  for (const link of [url,pr,pr.replace('files','checks'),url.replace('/diffs','#note_44'),
    'https://gitlab.com/team/sub/app/-/jobs/35','https://github.com/team/app/issues/5#issuecomment-53',
    'https://git-scm.com/downloads','https://docs.gitlab.com/cli/','https://cli.github.com/'])
    assert.equal(orcaWebLink(link),true)
  const f=fixture()
  for (const link of ['file:///tmp/test','javascript:alert(1)','http://github.com/team/app','https://github.com@outside.test/a',
    'https://github.com.evil.test/a','https://name:secret@github.com/team/app',url+'?token=test',
    url+'#token=secret',url+'\n',url+'%0d','https://github.com/foo/../admin','https://gitlab.com//third.party',
    'https://example.com/page',url+'x'.repeat(2048),{},null]) assert.ok((await f.open(link)).error)
  assert.ok((await f.open(url,'other')).error)
  assert.equal(f.contexts,0)
  assert.equal(f.calls.length,0)
})

test('sidebar and editor coalesce opens and switch only to the same page in the same worktree',async()=>{
  const f=fixture()
  const clicks=await Promise.all([f.open(),f.open(url,'panel'),f.open()])
  assert.ok(clicks.every(x=>x.opened))
  assert.deepEqual(f.calls,[['tab','create','--worktree','id:'+f.id,'--url',url,'--focus','--json']])
  assert.equal((await f.open()).opened,true)
  assert.deepEqual(f.calls.slice(1),[
    ['tab','show','--worktree','id:'+f.id,'--page','page-1','--json'],
    ['tab','switch','--worktree','id:'+f.id,'--page','page-1','--focus','--json']
  ])
  f.id='identity:wt2:local:other'
  await f.open()
  assert.deepEqual(f.calls.at(-1).slice(1,4),['create','--worktree',f.id])
  f.id='folder:folder-name'
  await f.open(pr)
  assert.deepEqual(f.calls.at(-1).slice(1,4),['create','--worktree',f.id])
})

test('a closed or navigated tab is left alone and failed commands never trigger a second create',async()=>{
  const f=fixture()
  await f.open()
  f.tabs.set('page-1','https://github.com/elsewhere')
  await f.open()
  assert.deepEqual(f.calls.map(a=>a[1]),['create','show','create'])
  assert.equal(f.tabs.get('page-1'),'https://github.com/elsewhere')
  f.tabs.delete('page-3')
  await f.open()
  assert.deepEqual(f.calls.slice(-2).map(a=>a[1]),['show','create'])
  f.error=true
  const failure=await f.open(pr)
  assert.match(failure.error,/Shift-click/)
  assert.doesNotMatch(failure.error,/private/)
  assert.equal(f.calls.length,6)
  assert.ok((await f.open()).error)
  assert.equal(f.calls.at(-1)[1],'show')
  assert.equal(f.calls.length,7)
})

test('a missing launcher, aborted gesture, switched workspace or reset prevents navigation',async()=>{
  for (const change of [f=>f.missing=true,f=>f.focus='different',f=>f.reset(),(_,c)=>c.abort()]) {
    const f=fixture(),gate=Promise.withResolvers(),controller=new AbortController()
    f.wait=gate.promise
    const pending=f.open(pr,'editor',controller.signal)
    await new Promise(resolve=>setImmediate(resolve))
    change(f,controller)
    gate.resolve()
    assert.ok((await pending).error)
    assert.equal(f.calls.length,0)
  }
})

test('desktop browser discovery uses the bundled CLI paths and avoids the Linux screen reader',async()=>{
  for (const [platform,resources,exe] of [
    ['linux','/opt/Orca/resources','/opt/Orca/resources/bin/orca-ide'],
    ['darwin','/Applications/Orca.app/Contents/Resources','/Applications/Orca.app/Contents/Resources/bin/orca'],
    ['win32','C:\\Orca\\resources','C:\\Orca\\resources\\bin\\orca.exe']
  ]) {
    const cli=await desktopBrowserCLI({home,platform,resources,exists:async path=>path===exe})
    assert.equal(cli.exe,exe)
    assert.deepEqual(cli.prefix,[])
  }
  const checked=[]
  assert.equal(await desktopBrowserCLI({home,platform:'linux',exists:async file=>{checked.push(file);return false}}),undefined)
  assert.ok(!checked.includes('/usr/bin/orca'))
})
