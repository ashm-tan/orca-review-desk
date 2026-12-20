import {stripVTControlCharacters} from 'node:util'
import {decodePayload} from './requests.mjs'

// Never forward the trace, configuration, attribute values, or for_each keys.
// Keep only validated addresses, fixed labels and aggregate counts.
const count=n=>Number.isSafeInteger(n) && n>=0 && n<100000000
const actions={create:'Create',update:'Update',delete:'Destroy',replace:'Replace',read:'Read',import:'Import',move:'Move',forget:'Forget'}
const fields=new Set(('name description content policy policy_document assume_role_policy permissions_boundary role tags '+
  'enabled version engine_version instance_type ami desired_capacity max_size min_size retention_in_days '+
  'ingress egress security_groups vpc_security_group_ids cidr_block subnet_ids block_public_acls block_public_policy '+
  'ignore_public_acls restrict_public_buckets bucket runtime image memory_size timeout replicas').split(' '))
function problem(line) {
  if (/AccessDenied|UnauthorizedOperation|access denied|not authorized to perform|permission denied/i.test(line)) return 'access'
  if (/acquiring the state lock|releasing the state lock/i.test(line)) return 'lock'
  if (/timed out|context deadline exceeded|i\/o timeout/i.test(line)) return 'timeout'
  if (/ExpiredToken|InvalidClientTokenId|no valid credential sources/i.test(line)) return 'auth'
}
const summary=/\bPlan:\s*(?:(\d+) to import, )?(\d+) to add, (\d+) to change, (\d+) to destroy(?:, (\d+) to forget)?\./
const change=/#\s+([a-zA-Z_].{0,699}?) (will be created|will be updated in-place|will be destroyed|must be replaced|is tainted, so must be replaced|will be replaced|will be read during apply|will be imported|has moved to|will no longer be managed by Terraform)(?:\s|$)/
const verbs={'will be created':'create','will be updated in-place':'update','will be destroyed':'delete',
  'must be replaced':'replace','will be replaced':'replace','is tainted, so must be replaced':'replace',
  'will be read during apply':'read','will be imported':'import','has moved to':'move',
  'will no longer be managed by Terraform':'forget'}
function address(raw) {
  if (typeof raw!=='string' || raw.length>700) return
  const value=raw.replace(/\["(?:[^"\\]|\\.)*"\]/g,'[*]')
  if (value.length<=300 && /^(?:[a-zA-Z_][\w-]*(?:\[(?:\d+|\*)\])?\.)+[a-zA-Z_][\w-]*(?:\[(?:\d+|\*)\])?$/.test(value))
    return value
}

export function parsePlan(trace) {
  const resources=[],totals={add:0,change:0,destroy:0}
  let plans=0,omitted=0,truncated=false
  let diagnostic,current,indent
  function add(raw,action) {
    const name=address(raw)
    if (!name || typeof action!=='string' || !Object.hasOwn(actions,action) || resources.length>=200) {omitted++;return}
    const row={address:name,action:actions[action]}
    resources.push(row)
    return row
  }
  function total(a,c,d,imports=0,forget=0) {
    if (![a,c,d,imports,forget].every(count)) return
    totals.add+=a
    totals.change+=c
    totals.destroy+=d
    if (imports) totals.import=(totals.import || 0)+imports
    if (forget) totals.forget=(totals.forget || 0)+forget
    plans++
  }
  for (let pos=0;pos<trace.length;) {
    const end=trace.indexOf('\n',pos)
    const size=(end<0?trace.length:end)-pos
    const raw=trace.slice(pos,pos+Math.min(size,16384))
    pos+=size+1
    if (size>16384) {truncated=true;current=null;continue}
    if (!raw.includes('#') && !raw.includes('Plan:') && !raw.includes('No changes.') &&
        !raw.includes('planned_change') && !raw.includes('change_summary') && !raw.includes('exceeded limit') &&
        !current && !raw.includes('Error:') && !raw.includes('"diagnostic"')) continue
    const clean=stripVTControlCharacters(raw).replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z (?:\d\d[OE] )?/,'')
    const line=clean.trim()
    if (line.includes('exceeded limit')) truncated=true
    if (!diagnostic && /^(?:│\s*)?Error:/.test(line)) diagnostic=problem(line)
    if (line.startsWith('{')) {
      try {
        const row=JSON.parse(line)
        if (row.type==='planned_change') add(row.change?.resource?.addr,row.change?.action)
        if (row.type==='diagnostic' && row.diagnostic?.severity==='error' && !diagnostic)
          diagnostic=problem([row.diagnostic.summary,row.diagnostic.detail].join(' '))
        if (row.type==='change_summary' && row.changes?.operation==='plan')
          total(row.changes.add,row.changes.change,row.changes.remove,row.changes.import,row.changes.forget)
      } catch { /* Ignore other JSON and invalid lines. */ }
      continue
    }
    const values=summary.exec(line)
    if (values) {
      current=null
      total(Number(values[2]),Number(values[3]),Number(values[4]),Number(values[1] || 0),Number(values[5] || 0))
    } else if (/\bNo changes\. (?:Your infrastructure matches the configuration|Infrastructure is up-to-date)/.test(line))
      total(0,0,0)
    else if (line.includes('#') && /will be|must be|has moved|will no longer/.test(line)) {
      const match=change.exec(line)
      if (match) {
        const row=add(match[1],verbs[match[2]])
        current=row && ['Update','Replace'].includes(row.action)?row:null
        indent=null
      }
    } else if (current) {
      // Only recognize changed top-level keys under the matching resource.
      // Nested documents, map keys, values and unknown field names stay local.
      const block=/^\s*[~+/-]{1,3}\s+resource "([\w-]+)" "([\w-]+)" \{/.exec(clean)
      if (block) {
        const typeAndName=current.address.replace(/\[(?:\d+|\*)\]$/,'').split('.').slice(-2).join('.')
        if (typeAndName!==block[1]+'.'+block[2]) current=null
        else indent=clean.indexOf('resource')+4
      } else if (indent!=null) {
        if (line==='}' && clean.indexOf('}')<indent) current=null
        const field=/^\s*[+~-]\s+([\w-]+)\s+=/.exec(clean)
        if (current && field && fields.has(field[1]) && clean.indexOf(field[1])===indent) {
          const names=current.fields??=[]
          if (names.length<6 && !names.includes(field[1])) names.push(field[1])
        }
      }
    }
  }
  return {totals:plans?totals:null,plans,resources,omitted,truncated,...(diagnostic?{diagnostic}:{})}
}

export function decodePlan(stdout='',stderr='',failed=false) {
  const split=/\r?\n\r?\n/.exec(stdout)
  const header=split && stdout.startsWith('HTTP/')?stdout.slice(0,split.index):''
  const ok=!failed && /^HTTP\/\S+ 200\b/.test(header)
  return decodePayload(header,ok?parsePlan(stdout.slice(split.index+split[0].length)):null,!ok,stderr)
}
