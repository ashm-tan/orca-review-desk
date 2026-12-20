import {build} from 'esbuild'
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
const result=await build({
  entryPoints:['markdown.js'],outdir:'vendor',format:'esm',bundle:true,minify:true,
  target:'chrome125',legalComments:'eof',metafile:true
})
const packages=new Set(Object.keys(result.metafile.inputs).map(k=>k.match(/^node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0]).filter(Boolean))
const notices=[]
packages.add('node_modules/@primer/octicons')
packages.add('node_modules/@gitlab/svgs')
await import('./icons.mjs')
for (const dir of packages) {
  const {name,version,license}=JSON.parse(readFileSync(dir+'/package.json'))
  const file=['LICENSE','LICENSE.md','LICENSE.txt','license','license.md','LICENSE-MIT','LICENSE-MIT.md'].map(n=>dir+'/'+n).find(existsSync)
  notices.push(name+' '+version+' ('+license+')\n'+(file?readFileSync(file,'utf8'):''))
  if (!file) console.log('License file not bundled by package:',name)
}
writeFileSync('vendor/NOTICES.txt',notices.join('\n\n').replace(/[ \t]+$/gm,''))
