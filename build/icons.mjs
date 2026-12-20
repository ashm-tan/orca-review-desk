import {readFileSync,writeFileSync} from 'node:fs'
import octicons from '@primer/octicons'
import {Resvg} from '@resvg/resvg-js'

const gl='node_modules/@gitlab/svgs/dist/'
const icons={
  gitlab:readFileSync(gl+'illustrations/gitlab_logo.svg','utf8').trim(),
  mr:readFileSync(gl+'sprite_icons/merge-request.svg','utf8').trim()
}
const names=[
  'mark-github git-pull-request git-pull-request-draft git-branch issue-opened tasklist inbox person pencil mention eye sync',
  'list-unordered project search repo organization filter sort-asc sort-desc chevron-down chevron-right chevron-left arrow-up-right',
  'link-external x check comment-discussion file-diff file-directory sidebar-collapse sidebar-expand file-code check-circle clock alert dot-fill rows',
  'package graph stack diff-modified plus dash arrow-switch info',
  'tag calendar milestone people workflow shield-check code-review arrow-right git-commit x-circle circle-slash comment reply check-circle-fill'
].join(' ').split(' ')
for (const name of names) {
  if (!octicons[name]) throw Error(name)
  icons[name]=octicons[name].toSVG()
}
writeFileSync('vendor/icons.js','export const icons='+JSON.stringify(icons)+'\n')
// Stacked review cards with a check mark. Keep the silhouette legible at 16 px.
const desk=`<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192" viewBox="0 0 24 24">
  <defs><linearGradient id="blue" x1="0%" y1="0%" x2="90%" y2="100%">
    <stop stop-color="#589dff"/><stop offset="1" stop-color="#4851d9"/>
  </linearGradient></defs>
  <path d="M2 15V5a3 3 0 0 1 3-3h10" fill="none" stroke="#40ceb5" stroke-width="2.8" stroke-linecap="round"/>
  <rect x="5" y="5" width="18.5" height="18.5" rx="4.5" fill="url(#blue)"/>
  <path d="M9.2 14.35l3.4 3.35 6.6-7.1" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
</svg>`
writeFileSync('vendor/desk.png',new Resvg(desk).render().asPng())
