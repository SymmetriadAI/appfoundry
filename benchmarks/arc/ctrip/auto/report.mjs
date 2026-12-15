// The evaluator renders this offline. No browser data is sent to the author.
import assert from 'node:assert/strict';

const escape = text => String(text).replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const pct = (n,d) => (100*n/d).toFixed(2)+'%';
const statuses = { passed:'通过', failed:'失败', timedOut:'超时', skipped:'跳过', interrupted:'中断' };

export function renderReport({score,report,discovery,stops,study}) {
  assert.equal(study.hash,score.protocol);
  assert.deepEqual(score.cases.map(r=>r.id),study.cases.map(r=>r.id));
  const {totals:t,groups} = score;
  const {conversation} = discovery.request;
  const questions = conversation.flatMap(round=>round.questions);
  const asked = new Set(questions.map(q=>q.id));
  const topics = report.scope.items;
  const recoveries = discovery.recoveries ?? [];
  const manual = (discovery.retries ?? []).filter(r=>!r.automatic).length;
  const locations = new Map(stops.flatMap(s=>s.ids.map(id=>[id,s.location])));
  const cases = score.cases.map((row,i)=>{
    const group = groups.find(g=>row.requirement.startsWith(g.id+'.'));
    const label = study.cases[i].title.slice(row.requirement.length+2);
    assert(group && Object.hasOwn(statuses,row.status));
    const where = locations.get(row.id) ?? '';
    return `<tr data-group="${escape(group.id)}" data-result="${row.status}" data-step="${escape(where)}">
      <td><strong class="${row.status}">${statuses[row.status]}</strong></td>
      <td><code>${escape(row.id)}</code><br>${escape(label)}</td>
      <td>${escape(group.name)}</td><td><code>${escape(where)||'—'}</code></td><td>${(row.ms/1000).toFixed(2)} s</td></tr>`;
  });
  const groupRows = groups.map(g=>`<tr>
    <td><button data-pick="${escape(g.id)}">${escape(g.name)}</button></td>
    <td>${g.passed} / ${g.total}</td><td><meter value="${g.passed}" max="${g.total}"></meter> ${pct(g.passed,g.total)}</td>
    <td>${g.failed}</td><td>${g.timedOut}</td><td>${g.completeRequirements} / ${g.requirements}</td></tr>`);
  const select = (id,title,items)=>`<select id="${id}" aria-label="${title}"><option value="">${title}</option>`+
    items.map(([value,label])=>`<option value="${escape(value)}">${escape(label)}</option>`).join('')+'</select>';
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>携程机票 · ARC-Bench 评测</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#fafaf7;color:#142e33;font:15px/1.65 system-ui,sans-serif;font-variant-numeric:tabular-nums}
main{max-width:1110px;margin:auto;padding:32px 24px 64px}h1,h2,h3,p{margin:0}h1{font-size:clamp(26px,4vw,38px);line-height:1.3;margin:8px 0}
h2{margin:30px 0 10px;font-size:21px}p,small,code{color:#516569}code{font-size:13px}a,button{color:#00655a;text-underline-offset:4px}
button,select,input{cursor:pointer;background:none;color:#075f54;border:none;font:inherit;padding:0}button:hover{text-decoration:underline}
nav,.filters,header{display:flex;align-items:center;flex-wrap:wrap;gap:10px 18px}header{justify-content:space-between;border-bottom:1px solid #c5d2ce;padding-bottom:14px;margin-bottom:24px}
.metrics{display:grid;grid-template-columns:repeat(4,1fr);gap:1px;background:#32605d;margin:22px 0;border-radius:12px;overflow:hidden;color:#e3ffff}
.metrics div{padding:18px;background:#103e3c}.metrics b{display:block;color:#e4ffa6;font-size:clamp(24px,3vw,36px);line-height:1.4}.metrics small{color:#cfdfdc}
.scroll{overflow:auto;background:white;border:1px solid #d9e1de;border-radius:10px}table{width:100%;border-collapse:collapse;text-align:left;white-space:nowrap}
td,th{padding:9px 14px}th{background:#edf2ef;font-size:14px;font-weight:500}tr+tr{border-top:1px solid #e8edeb}
tr:hover{background:#f7fbf7}meter{width:96px;accent-color:#097364;margin-right:7px;vertical-align:middle}
#cases td:nth-child(2){white-space:normal;min-width:245px}#cases tr td{vertical-align:top}
.failed{color:#a63427}.timedOut{color:#87570d}.passed{color:#006154}
.filters{margin:16px 0;gap:8px}select,input{min-width:0;max-width:100%;padding:7px 10px;background:white;border:1px solid #b7c9c5;border-radius:7px}
input{flex:1;min-width:150px;cursor:text;color:inherit}summary{cursor:pointer;font-weight:600}details{border-bottom:1px solid #d9e1de;padding:14px 0}
details p{margin-top:8px;overflow-wrap:anywhere}.screens{display:grid;grid-template-columns:3fr 1fr;gap:14px;margin-top:14px}img{width:100%;border:1px solid #d9e1de}
@media(max-width:720px){main{padding:18px 14px}.metrics{grid-template-columns:1fr 1fr}.metrics div{padding:12px}td,th{padding:8px}meter{display:none}.screens{grid-template-columns:1fr}}
</style></head><body><main>
<header><b>AppFoundry　/　ARC-Bench</b><nav><a href="#groups">模块</a><a href="#details">逐项结果</a><a href="discovery.json">问答记录</a><a href="PRODUCT.md">PRD</a><a href="score.json">原始分数</a></nav></header>
<small>携程机票　·　${escape(score.track)}　·　应用提交 ${escape(score.commit.slice(0,10))}</small>
<h1>首次生成应用的浏览器评测</h1>
<p>Chromium 串行执行，每条限时 10 秒，零重试。末级需求下的全部用例通过才算完成。</p>
<div class="metrics">
<div>用例通过率<b>${pct(t.passed,t.total)}</b><small>${t.passed} / ${t.total} 条通过</small></div>
<div>末级需求通过率<b>${pct(t.completeRequirements,t.requirements)}</b><small>${t.completeRequirements} / ${t.requirements} 项完成</small></div>
<div>断言或执行失败<b>${t.failed}</b><small>另有 ${t.unrun} 条未执行</small></div>
<div>执行超时<b>${t.timedOut}</b><small>计入总用例数</small></div></div>
<p>模拟用户作答 ${conversation.length} 轮，共 ${questions.length} 问。独立复核覆盖 ${discovery.confirmation.sources} 条来源，确认 ${report.rows.length} 个功能，追加 ${discovery.probes?.length ?? 0} 条验收用例。规格确认不计入浏览器得分。</p>
<details><summary>澄清主题与已确认的入口功能</summary>
<p>题面答复由评测者整理。仅统计在对话中实际提问并写入规格的主题。</p>
<p>从已有文件恢复 ${recoveries.length} 次，其中需求草稿 ${recoveries.filter(r=>r.stage==='discovery').length} 次、应用源码 ${recoveries.filter(r=>r.stage==='prototype').length} 次。手动重新启动失败阶段 ${manual} 次。</p>
${topics.filter(s=>asked.has('scope-air-'+s.id) && s.status==='included').map(s=>`<p><code>${escape(s.feature)}</code>　${escape(s.label)}</p>`).join('')}</details>
<details><summary>查看桌面和手机首页截图</summary><div class="screens">
${[1440,390].map(width=>`<a href="${width}.png"><img alt="${width} 像素宽首页" src="${width}.png"></a>`).join('')}</div></details>
<h2 id="groups">按模块查看</h2>
<div class="scroll"><table><thead><tr><th>模块</th><th>用例通过</th><th>通过率</th><th>失败</th><th>超时</th><th>末级需求完成</th></tr></thead>
<tbody>${groupRows.join('')}</tbody></table></div>
<h2 id="details">逐项结果　<small id="count" aria-live="polite"></small></h2>
<p>停止位置取自追踪文件中最后开始的原题步骤。多个场景可能在同一个前置操作停下，根因需结合错误信息判断。</p>
<div class="filters">
${select('group','所有模块',groups.map(g=>[g.id,g.name]))}
${select('result','所有结果',Object.entries(statuses).filter(([state])=>score.cases.some(r=>r.status===state)))}
${select('step','所有停止位置',stops.map(s=>[s.location,s.location+' · '+s.count]))}
<input type="search" id="query" placeholder="搜索用例编号或名称" aria-label="搜索用例编号或名称"><button id="clear">重置</button></div>
<div class="scroll"><table><thead><tr><th>结果</th><th>用例</th><th>模块</th><th>停止位置</th><th>时长</th></tr></thead><tbody id="cases">${cases.join('')}</tbody></table></div>
<script>
const get = id=>document.getElementById(id);
const rows = Array.from(get('cases').rows);
const keys = ['group','result','step'];
function update(){
  const q = get('query').value.trim().toLowerCase();
  let visible = 0;
  for(const row of rows){
    row.hidden = keys.some(key=>get(key).value && get(key).value!==row.dataset[key]) || !row.textContent.toLowerCase().includes(q);
    if(!row.hidden) visible++;
  }
  get('count').textContent = visible+' / '+rows.length;
}
function reset(group=''){
  for(const key of [...keys,'query']) get(key).value = '';
  get('group').value = group;
  update();
}
get('clear').onclick = ()=>reset();
document.querySelector('.filters').addEventListener('input',update);
for(const pick of document.querySelectorAll('[data-pick]')) pick.onclick = ()=>{
  reset(pick.dataset.pick);
  get('details').scrollIntoView();
};
update();
</script></main></body></html>\n`;
}
