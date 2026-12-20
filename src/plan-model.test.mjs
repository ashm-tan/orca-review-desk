import test from 'node:test'
import assert from 'node:assert/strict'
import {parsePlan} from './terraform.mjs'
import {planModel,matchResources,describeResource} from './plan-model.mjs'

const update=[
  '  # awscc_organizations_policy.s3_audit[0] will be updated in-place',
  '  ~ resource "awscc_organizations_policy" "s3_audit" {',
  '      ~ content = jsonencode(',
  '          ~ description = "inside secret payload"',
  '      ~ tags = {',
  '          ~ role = "private tag"',
  '      ~ internal_key = "sensitive"',
  '      ~ password = (sensitive value)',
  '      ~ content = (known after apply)',
  '    }',
  '      ~ name = "unrelated"',
  'Plan: 0 to add, 1 to change, 0 to destroy.',
  '│ Error: service returned AccessDenied for private identity'
]

test('a failed job can contain a valid summary and safe field hints without a usable final plan',()=>{
  for (const trace of [update.join('\n'),update.map(s=>'2026-09-19T12:00:00.000000Z 00O \x1b[36m'+s+'\x1b[0m').join('\r\n')]) {
    const report=parsePlan(trace)
    assert.deepEqual(report.resources[0].fields,['content','tags'])
    assert.equal(report.diagnostic,'access')
    assert.doesNotMatch(JSON.stringify(report),/private|sensitive|secret|internal|password|unrelated|role|description/)
    const {rows,warning,counts}=planModel(report,'failed')
    assert.match(warning,/Access denied.*incomplete/)
    assert.deepEqual(counts,{add:0,change:1,destroy:0})
    assert.equal(rows[0].title,'S3 audit')
    assert.equal(rows[0].instance,'[0]')
    assert.equal(rows[0].resourceType,'AWS Cloud Control · Organizations policy')
    assert.equal(rows[0].fields,'Content, Tags')
    assert.equal(rows[0].group,'Root module')
    assert.equal(rows[0].address,'awscc_organizations_policy.s3_audit[0]')
  }
})

test('only a matching block contributes fields and user text is never a diagnostic label',()=>{
  const report=parsePlan(update.slice(0,-1).map(line=>line.replace('"s3_audit"','"other"')).join('\n')+
    '\nvalue = "Error: AccessDenied"\n│ Error: private details\n')
  assert.equal(report.resources[0].fields,undefined)
  assert.equal(report.diagnostic,undefined)
  for (const [detail,label] of [['acquiring the state lock','lock'],['timeout: context deadline exceeded','timeout'],
    ['ExpiredToken','auth'],['permission denied','access']]) {
    const row={type:'diagnostic',diagnostic:{severity:'error',detail:detail+' private data'}}
    const data=parsePlan(JSON.stringify(row))
    assert.equal(data.diagnostic,label)
    assert.doesNotMatch(JSON.stringify(data),/private/)
  }
})

test('a replacement appears once, contributes to both metrics and matches either filter',()=>{
  const report=parsePlan([
    '# module.api["hidden"].module.frontend[2].aws_instance.web["hidden"] must be replaced',
    '# module.api.aws_cloudwatch_log_group.logs will be created',
    '# aws_iam_role.runner will be destroyed',
    'Plan: 2 to add, 0 to change, 2 to destroy.'
  ].join('\n'))
  const {rows,counts,warning,replacements}=planModel(report,'success')
  assert.equal(rows.length,3)
  assert.equal(replacements,1)
  assert.equal(warning,'')
  assert.equal(rows[0].group,'api[*] / frontend[2]')
  assert.equal(rows[0].instance,'[*]')
  assert.doesNotMatch(JSON.stringify(rows),/hidden/)
  assert.equal(rows[1].resourceType,'AWS · CloudWatch log group')
  assert.deepEqual(counts,report.totals)
  assert.deepEqual(matchResources(rows,'add',''),rows.slice(0,2))
  assert.deepEqual(matchResources(rows,'destroy',''),[rows[0],rows[2]])
  assert.deepEqual(matchResources(rows,'destroy','WEB   frontend'),[rows[0]])
  assert.deepEqual(matchResources(rows,'add','aws_iam'),[])
  assert.deepEqual(matchResources(rows,'','replace'),[rows[0]])
})

test('missing, truncated, empty, partial and running plans remain distinct',()=>{
  const missing=planModel(parsePlan('No plan output.'),'failed')
  assert.equal(missing.totals,null)
  assert.equal(missing.noChanges,false)
  assert.match(missing.warning,/failed.*No plan totals/)
  const empty=planModel(parsePlan('No changes. Your infrastructure matches the configuration.'),'success')
  assert.equal(empty.noChanges,true)
  assert.equal(empty.warning,'')
  const countsOnly=planModel(parsePlan('Plan: 18 to add, 1 to change, 6 to destroy.'),'success')
  assert.equal(countsOnly.noChanges,false)
  assert.match(countsOnly.warning,/do not match/)
  const partial=planModel(parsePlan(update[0]+'\nJob log exceeded limit'),'running')
  assert.equal(partial.rows.length,1)
  assert.equal(partial.partial,true)
  assert.match(partial.warning,/running.*No plan totals/)
  const large=planModel(parsePlan('# aws_s3_bucket.logs will be created\n'.repeat(246)+'Plan: 246 to add, 0 to change, 0 to destroy.'),'success')
  assert.equal(large.rows.length,200)
  assert.equal(large.totals.add,246)
  assert.match(large.warning,/omitted/)
})

test('data sources and provider names are display text without inventing a resource dependency',()=>{
  const row=describeResource({address:'module.dev.data.aws_vpc.selected',action:'Read'})
  assert.equal(row.resourceType,'AWS · Data source · VPC')
  assert.equal(row.group,'dev')
  assert.equal(row.title,'Selected')
  assert.equal(describeResource({address:'example_widget.this',action:'Update'}).resourceType,'Example widget')
})

test('import and forget totals cannot turn a summary-only job into a no-op',()=>{
  const report=parsePlan('Plan: 2 to import, 0 to add, 0 to change, 0 to destroy, 1 to forget.')
  assert.equal(report.totals.import,2)
  assert.equal(report.totals.forget,1)
  const model=planModel(report,'success')
  assert.equal(model.noChanges,false)
  assert.match(model.warning,/do not match/)
})
