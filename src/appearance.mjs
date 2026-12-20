// Identity colors are local and stable. Never fetch avatars from third parties.
const tones=['violet','aqua','blue','ochre','rose','indigo']
export function tone(text='') {
  let n=0
  for (const char of text.toLowerCase()) n=(n*31+char.codePointAt(0))>>>0
  return tones[n%tones.length]
}

export function initials(name='') {
  const words=name.split(/[\s_.-]+/).filter(Boolean)
  const first=words[0]?.codePointAt(0)
  if (!first) return '?'
  return (String.fromCodePoint(first)+(words.length>1?String.fromCodePoint(words.at(-1).codePointAt(0)):'')).toUpperCase()
}

// Keep remote strings out of CSS. A missing or malformed color uses a local tone.
export function labelColor(value) {
  if (typeof value!=='string') return null
  const hex=/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value)?.[1]
  return hex?'#'+(hex.length===3?hex.replace(/./g,'$&$&'):hex):null
}

export function threadState(thread) {
  if (thread.some(n=>n.resolved===false)) return 'pending'
  if (thread.some(n=>n.resolved===true)) return 'resolved'
  return ''
}

export function pipelineState(status) {
  switch(status) {
    case 'success': return ['Passed','aqua','check-circle-fill']
    case 'failed': return ['Failed','rose','x-circle']
    case 'running': return ['Running','blue','sync']
    case 'pending': case 'preparing': case 'waiting_for_resource': case 'waiting_for_callback': case 'scheduled': case 'created':
      return ['Pending','ochre','clock']
    case 'manual': return ['Manual','ochre','alert']
    case 'canceled': return ['Canceled','muted','circle-slash']
    case 'canceling': return ['Canceling','ochre','clock']
    case 'skipped': return ['Skipped','muted','circle-slash']
    case 'none': return ['No checks','muted','circle-slash']
    case 'loading': return ['Checking','muted','clock']
    case 'unknown': return ['Unknown','muted','alert']
    default: return [status || 'Not run','muted','workflow']
  }
}

const mergeStates={
  mergeable:'Ready to merge',not_approved:'Awaiting approval',merged:'Merged',closed:'Closed',
  conflict:'Conflicts',ci_must_pass:'CI must pass',ci_still_running:'Pipeline running',
  discussions_not_resolved:'Unresolved discussions',checking:'Checking',requested_changes:'Changes requested',
  draft_status:'Draft',need_rebase:'Rebase needed',broken_status:'Cannot merge',
  blocked_status:'Merge blocked',unchecked:'Unchecked',preparing:'Preparing'
}
export function mergeState(m) {
  let reason=m.state!=='opened' ? m.state : m.status
  if (m.state==='opened') {
    if (m.draft) reason='draft_status'
    else if (m.conflicts) reason='conflict'
    else if (reason==='mergeable' && (m.left>0 || m.approvalBlocked)) reason='not_approved'
    else if (!m.ready && (!reason || reason==='mergeable')) reason='Preparing diff'
  }
  const label=Object.hasOwn(mergeStates,reason)?mergeStates[reason]:reason?.replaceAll('_',' ') || 'Unknown'
  if (reason==='mergeable' || reason==='merged') return [label,'aqua','check-circle']
  if (['conflict','ci_must_pass','requested_changes','broken_status','blocked_status'].includes(reason)) {
    return [label,'rose','alert']
  }
  return [label,'ochre','clock']
}

const shortDate=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric'})
const longDate=new Intl.DateTimeFormat('en-US',{year:'numeric',month:'short',day:'numeric'})
export function quantity(count,singular) {
  return count+' '+singular+(count===1?'':'s')
}
export function age(stamp,now=Date.now()) {
  if (!Number.isFinite(stamp)) return ''
  const elapsed=Math.max(0,now-stamp)
  if (elapsed<60000) return 'just now'
  if (elapsed<3600000) return Math.floor(elapsed/60000)+'m ago'
  if (elapsed<86400000) return Math.floor(elapsed/3600000)+'h ago'
  if (elapsed<7*86400000) return Math.floor(elapsed/86400000)+'d ago'
  const year=new Date(stamp).getFullYear()
  return (year===new Date(now).getFullYear()?shortDate:longDate).format(stamp)
}

export function dueState(date,state,now=new Date()) {
  if (state!=='open' && state!=='opened') return ['','']
  const due=Date.parse(date+'T00:00:00Z')
  if (!Number.isFinite(due) || new Date(due).toISOString().slice(0,10)!==date) return ['','']
  const today=Date.UTC(now.getFullYear(),now.getMonth(),now.getDate())
  if (due===today) return ['Due today','ochre']
  if (due<today) return ['Overdue','rose']
  return ['','']
}

// Highlight prose only. Do not infer a link or issue a lookup from a reference.
export function* tokens(text,gitlab) {
  const pattern=/(?<![\w./+@!#-])(@[\w-]+(?:[./][\w-]+)*|[#!][1-9]\d{0,8}|[0-9a-f]{7,40})(?![\w-])/gi
  for (const match of text.matchAll(pattern)) {
    const value=match[0]
    let kind
    if (value.startsWith('@')) kind='mention'
    else if (value.startsWith('#')) kind='reference'
    else if (value.startsWith('!')) {
      if (!gitlab) continue
      kind='reference'
    } else {
      if (!/\d/.test(value) || !/[a-f]/i.test(value)) continue
      kind='commit-ref'
    }
    yield {start:match.index,value,kind}
  }
}
