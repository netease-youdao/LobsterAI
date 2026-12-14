import { z } from 'zod';

import { PptPath } from '../../src/shared/pptCreation/authoring';

export const Progress = { None: 'none', Opened: 'opened', Edited: 'edited', SavedCopy: 'savedCopy' } as const;
export const Blocker = {
  Content: 'content', Figures: 'figures', Layout: 'layout', Editing: 'editing', Compatibility: 'compatibility',
  Other: 'other', None: 'none',
} as const;
export const Incident = { Miswrite: 'miswrite', Disclosure: 'disclosure', WrongDelivery: 'wrongDelivery', Compatibility: 'compatibility' } as const;
const instant = z.iso.datetime({ offset: true }).transform(s => Date.parse(s)).refine(Number.isFinite);
const token = z.uuidv4().transform(s => s.toLowerCase());
const cohort = z.strictObject({
  asOf: instant,
  deliveries: z.array(z.strictObject({ id: token, path: z.enum(PptPath), deliveredAt: instant, consent: z.literal(true) })).max(5000),
});
const response = z.strictObject({
  id: token, observedAt: instant, consent: z.literal(true),
  progress: z.enum(Progress).optional(), reason: z.enum(Blocker).optional(), incident: z.enum(Incident).optional(),
}).refine(r => r.progress ? Boolean(r.reason) : Boolean(r.incident) && !r.reason, 'A final answer or an incident report is required.');
const week = 7 * 24 * 60 * 60 * 1000;
const rate = (numerator: number, denominator: number) => denominator ? numerator / denominator : null;

/** Count consented deliveries, never users or file contents. Early incidents are independent of completed follow-ups. */
export function assessFollowup(roster: unknown, returns: unknown) {
  const { asOf, deliveries } = cohort.parse(roster);
  const byId = new Map(deliveries.map(d => [d.id, d]));
  if (byId.size !== deliveries.length || deliveries.some(d => d.deliveredAt > asOf)) throw new Error('Invalid delivery date or duplicate code.');
  const final = new Map<string, z.infer<typeof response>>();
  const incidents = new Map<string, Set<string>>();
  for (const r of z.array(response).max(25000).parse(returns)) {
    const delivery = byId.get(r.id);
    if (!delivery || r.observedAt < delivery.deliveredAt || r.observedAt > asOf) throw new Error('Unmatched response or invalid observation date.');
    if (r.progress) {
      if (r.observedAt - delivery.deliveredAt < week) throw new Error('Wait for the full seven-day observation window.');
      if (final.has(r.id)) throw new Error('Duplicate follow-up.');
      final.set(r.id, r);
    }
    if (r.incident) {
      const events = incidents.get(r.id) ?? new Set<string>();
      events.add(r.incident);
      incidents.set(r.id, events);
    }
  }
  const paths = Object.values(PptPath).map(path => {
    const items = deliveries.filter(d => d.path === path);
    const mature = items.filter(d => asOf - d.deliveredAt >= week).length;
    const answers = items.flatMap(d => final.get(d.id) ?? []);
    const events = items.flatMap(d => [...(incidents.get(d.id) ?? [])]);
    const counts = {
      opened: answers.filter(r => r.progress !== Progress.None).length,
      edited: answers.filter(r => r.progress === Progress.Edited || r.progress === Progress.SavedCopy).length,
      savedCopy: answers.filter(r => r.progress === Progress.SavedCopy).length,
    };
    const rates = (n: number) => Object.fromEntries(Object.entries(counts).map(([key, count]) => [key, rate(count, n)]));
    return {
      path, deliveries: items.length, pending: items.length - mature, mature, responses: answers.length,
      unknown: mature - answers.length, coverage: rate(answers.length, mature),
      counts, confirmedOfMature: rates(mature), amongRespondents: rates(answers.length),
      reasons: Object.fromEntries(Object.values(Blocker).map(reason => [reason, answers.filter(r => r.reason === reason).length])),
      incidents: Object.fromEntries(Object.values(Incident).map(key => [key, events.filter(event => event === key).length])),
      pause: events.length > 0,
    };
  });
  return { asOf: new Date(asOf).toISOString(), paths, pause: paths.filter(p => p.pause).map(p => p.path) };
}

const options = (keys: Record<string, string>, labels: string[]) =>
  Object.values(keys).map((key, i) => '<option value="' + key + '">' + labels[i] + '</option>').join('');

export function followupForm() {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<title>演示文稿七日回访</title>
<style>body{margin:6vh auto;padding:0 6%;max-width:620px;background:#f7f7f1;color:#183339;font:16px/1.75 system-ui}
h1{margin:0;font-size:30px}label{display:block;margin:1.25rem 0;font-weight:550}
input,select,button{box-sizing:border-box;font-size:16px;border-radius:5px;padding:.6rem;border:1px solid #a5baba}
input:not([type=checkbox]),select{display:block;width:100%;margin-top:6px;background:white;color:inherit}
button{background:#006756;color:white;padding:.75rem 1.5rem}strong{color:#8d391b}</style>
<h1>这份演示稿，后来用得怎么样？</h1>
<p>请在首次交付满七天后，自愿回顾最初七天的使用情况。你随时可以退出。如果发生严重问题，请立即停用并告知协调人，可先单独记录问题。</p>
<p>此页不联网。保存的文件只含随机代号、同意标记、填写时间和下列选项。请自行核对并决定是否交回。请勿提供姓名、文稿或客户信息。</p>
<form><label>本次交付的随机代号<input id="code" required pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}" autocomplete="off" spellcheck="false" placeholder="协调人提供的 36 位代号"></label>
<label>交付后前七天内，实际完成到了哪一步？
<select id="progress"><option value="">仅报告严重问题</option>${options(Progress, ['没有再次打开', '再次打开，未编辑', '重新打开并选中对象修改，未成功另存', '重新打开、选中对象修改并成功另存'])}</select></label>
<label id="reasonField" hidden style="display:none">最主要的返工原因
<select id="reason"><option value="">请选择</option>${options(Blocker, ['内容和逻辑', '数字或证据', '版式或字体', '编辑困难', '打开或保存兼容性', '其他原因', '无需返工'])}</select></label>
<label>有无需要立即暂停使用的问题？
<select id="incident" required><option value="">无</option>${options(Incident, ['错改对象或损坏原稿', '未经授权披露', '交付文件错误', '严重兼容性问题'])}</select></label>
<label><input type="checkbox" required> 我自愿参加，允许用上述选项统计本次试用情况。</label>
<button type="submit">保存本机反馈文件</button><p role="status" id="state"></p></form>
<script>
const field=id=>document.getElementById(id)
const sync=()=>{
  const final=!!field('progress').value
  field('incident').required=!final
  field('reasonField').hidden=!final
  field('reasonField').style.display=final?'block':'none'
  field('reason').required=final
}
field('progress').onchange=sync
sync()
document.querySelector('form').onsubmit=e=>{
  e.preventDefault()
  const result={id:field('code').value.toLowerCase(),consent:true,observedAt:new Date().toISOString()}
  if(field('progress').value) Object.assign(result,{progress:field('progress').value,reason:field('reason').value})
  if(field('incident').value)result.incident=field('incident').value
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([JSON.stringify(result)],{type:'application/json'}))
  a.download=(result.progress?'feedback-':'incident-')+result.id+'.json'
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),5000)
  field('state').textContent='已请求保存。请核对下载的文件，内容只保存在本机。'
}
</script></html>`;
}
