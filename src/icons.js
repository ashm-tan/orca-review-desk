import {icons} from './vendor/icons.js'

// Only SVG shipped with the plugin is parsed. Provider text always uses textContent.
const templates=new Map()
export function icon(name) {
  if (!templates.has(name)) {
    const t=document.createElement('template')
    t.innerHTML=icons[name]
    const svg=t.content.firstElementChild
    svg.classList.add('symbol')
    svg.setAttribute('aria-hidden','true')
    templates.set(name,svg)
  }
  return templates.get(name).cloneNode(true)
}
