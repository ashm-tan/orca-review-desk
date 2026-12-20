import {marked,Renderer} from 'marked'
import purify from 'dompurify'
// Preserve task state without allowing form controls in repository content.
const renderer=new Renderer()
renderer.checkbox=({checked})=>checked?'☑ ':'☐ '
export function fragment(text) {
  return purify.sanitize(marked.parse(text,{gfm:true,breaks:true,renderer}),{
    ALLOWED_TAGS:'p h1 h2 h3 h4 h5 h6 ul ol li a pre code strong em blockquote br hr del table thead tbody tr th td s details summary'.split(' '),
    ALLOWED_ATTR:['href','title'],ALLOW_DATA_ATTR:false,RETURN_DOM_FRAGMENT:true
  })
}
