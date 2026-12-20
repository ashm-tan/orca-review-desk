// Keep navigation and the agent handoff pinned to a canonical provider URL.
// A title, branch, comment or job log must never become part of a prompt.
export function reviewLink(item,view='review') {
  if (item?.kind!=='reviews' || typeof item.url!=='string') return null
  const gl=item.provider==='gitlab'
  if (!gl && item.provider!=='github') return null
  const match=(gl?/^https:\/\/gitlab\.com\/([\w.-]+(?:\/[\w.-]+)+)\/-\/merge_requests\/([1-9]\d*)$/:
    /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)$/).exec(item.url)
  if (!match || match[1].length>512 || match[2].length>18 || new URL(item.url).href!==item.url ||
    match[1].split('/').some(part=>part==='.' || part==='..')) return null
  if (view==='changes') return item.url+(gl?'/diffs':'/files')
  if (view==='checks') return item.url+(gl?'/pipelines':'/checks')
  return item.url
}

// URLs are visible to local process inspection when passed to the CLI. Keep
// unrelated hosts, credentials and signed/query links on Orca's consent path.
export function orcaWebLink(value) {
  if (typeof value!=='string' || value.length>2048) return false
  if (['https://cli.github.com/','https://git-scm.com/downloads','https://docs.gitlab.com/cli/'].includes(value)) return true
  if (!/^https:\/\/(?:gitlab|github)\.com\/[^\s\\?#]+(?:#[\w.:-]{1,180})?$/.test(value)) return false
  try {
    const url=new URL(value)
    return url.href===value && !url.pathname.startsWith('//') && !/%(?:00|0[ad]|5c)/i.test(value)
  } catch {return false}
}
