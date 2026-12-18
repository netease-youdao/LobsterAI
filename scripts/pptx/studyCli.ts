import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';

import { descendants, remove } from '../../src/renderer/services/office/slides/slidesXml';
import { publishNew, readFileBounded } from './files';
import { assessFollowup, followupForm } from './followup';
import { openPresentation } from './nativePackage';
import { assessStudy, assignReviewers, Choice, Reviewer, type Study } from './study';

const Command = { Pack: 'pack', Score: 'score', Form: 'form', Followup: 'followup' } as const;
const json = async (path: string) => JSON.parse((await readFileBounded(path, 2 * 1024 * 1024)).toString('utf8'));
const write = (path: string, data: string) => writeFile(path, data, { flag: 'wx', mode: 0o600 });
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const attachment = (code: string, index: number, file: string) => code + '-' + (index + 1) + extname(file).toLowerCase();

/** Only remove origin metadata in a disposable review copy. No content, numbers, graphics or editing features are flattened. */
async function blind(path: string) {
  const pkg = openPresentation(await readFileBounded(path), true);
  if (pkg.parts.some(p => /(?:comments|persons|customXml|vbaProject|digital-signature)/i.test(p)
    || (p.endsWith('.rels') && descendants(pkg.xml(p), 'rel:Relationship').some(r => r.getAttribute('TargetMode')?.toLowerCase() === 'external')))) {
    throw new Error('Use pre-screened, self-contained trial materials.');
  }
  for (const part of pkg.parts.filter(p => /^docProps\/.*\.xml$/.test(p))) {
    const root = pkg.edit(part).documentElement;
    for (const node of Array.from(root.childNodes)) remove(node);
  }
  const bytes = pkg.toBytes();
  openPresentation(bytes, true);
  return bytes;
}

const reviewFields = ['content', 'accuracy', 'design', 'editing', 'seconds'] as const;
function sheet(study: Study, role: string) {
  const trials = new Map(study.protocol.trials.map(t => [t.id, t]));
  const rows = study.pairs.filter(pair => pair.reviewer === role).sort((a, b) => a.code.localeCompare(b.code)).map(pair => {
    const task = trials.get(pair.id)!;
    const cells = [Choice.Left, Choice.Right].map(side => {
      const file = (side === pair.candidate ? task.candidate : task.baseline).file;
      const max = [30, 25, 25, 20, 0];
      return file ? '<div class="scores" data-side="' + side + '"><a href="' + pair.code + '-' + side + '.pptx" download>' + side + ' · PPTX</a>'
        + reviewFields.map((name, i) => '<label>' + ['内容', '证据', '视觉', '编辑', '修改秒数'][i] +
          '<input aria-label="' + side + ' ' + name + '" name="' + name + '" required type="number" '
          + (max[i] ? 'min="0" step="1" max="' + max[i] + '" placeholder="0–' + max[i] + '"' : 'min="0.01" step="0.01"') + '></label>').join('')
        + '</div>' : '<p>' + side + ' · 未交付</p>';
    });
    const options = [Choice.Left, Choice.Right].filter(side => (side === pair.candidate ? task.candidate : task.baseline).file);
    const materials = task.materials?.map((m, i) =>
      '<a href="' + attachment(pair.code, i, m.file) + '" download>' + escape(m.label) + '</a>').join(' · ');
    return '<section data-code="' + pair.code + '"><h2>' + escape(task.task) + '</h2><p>指定修改 · ' + escape(task.revision)
      + '</p>' + (materials ? '<p>核对材料 · ' + materials + '</p>' : '') + cells.join('') + '<label>更愿意直接使用 <select required><option value="">请选择</option>'
      + options.map(side => '<option>' + side + '</option>').join('')
      + '<option value="tie">平局</option></select></label></section>';
  });
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<title>演示文稿独立评审</title>
<style>body{margin:3rem auto;padding:0 5%;max-width:950px;font:16px/1.7 system-ui;color:#17353e;background:#f5f8f7}
section{background:white;padding:1.5rem;margin:2rem 0;border:1px solid #c7dad8;border-radius:12px}h2{font-size:20px;margin:0}
.scores{display:grid;gap:10px;grid-template-columns:110px repeat(5,1fr);align-items:center;margin:20px 0}
input,button,select{box-sizing:border-box;border:1px solid #a6c1bb;border-radius:6px;padding:9px;font-size:16px}
input{width:100%;display:block}label{font-size:14px}button{color:white;background:#076158;padding:12px 20px}
a{color:#006053}@media(max-width:720px){.scores{grid-template-columns:repeat(2,1fr)}}</style>
<h1>演示文稿独立评审</h1><p>请独立查看整套文稿，核对结论与证据，再分别完成指定修改并计时。内容与行动建议占 30 分，证据准确性占 25 分，视觉与可读性占 25 分，可编辑与复用占 20 分。两份都未交付时请选择平局。</p>
<p>本页离线运行。提交会在本机保存一份反馈文件，请使用同一评审代号。关闭前请先保存。</p>
<form><label>评审代号 <input id="identity" required minlength="4" maxlength="80" autocomplete="off"></label>
${rows.join('')}<button type="submit">保存本机评分文件</button><p id="message" role="status"></p></form>
<script>
document.querySelector('form').onsubmit=async e=>{
  e.preventDefault()
  const token=document.getElementById('identity').value.trim().normalize().toLowerCase()
  if(token.length<4)return
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))
  const identity=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')
  const records=Array.from(document.querySelectorAll('section'),s=>{
    const item={code:s.dataset.code,reviewer:${JSON.stringify(role)},identity,preferred:s.querySelector('select').value,A:null,B:null}
    for(const side of s.querySelectorAll('.scores'))item[side.dataset.side]=Object.fromEntries(Array.from(side.querySelectorAll('input'),input=>[input.name,input.valueAsNumber]))
    return item
  })
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([JSON.stringify(records)],{type:'application/json'}))
  a.download='review-'+records[0].code+'.json'
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),5000)
  document.getElementById('message').textContent='已请求保存，请核实下载的评分文件。'
}
</script></html>`;
}

async function main([action, input, ...files]: string[]) {
  if (action === Command.Form && input && !files.length && /\.html$/i.test(input)) {
    await write(input, followupForm());
    return { created: true };
  }
  if (action === Command.Followup && input) {
    const records: unknown[] = [];
    for (const path of files) records.push(await json(path));
    return assessFollowup(await json(input), records.flat());
  }
  if (action === Command.Pack && files.length === 1) {
    const study = assignReviewers(await json(input));
    const out = files[0];
    await mkdir(out, { mode: 0o700 });
    for (const role of Object.values(Reviewer)) await mkdir(join(out, role), { mode: 0o700 });
    for (const trial of study.protocol.trials) {
      for (const [i, m] of (trial.materials ?? []).entries()) {
        const bytes = await readFileBounded(resolve(dirname(input), m.file), 12 * 1024 * 1024);
        if (createHash('sha256').update(bytes).digest('hex') !== m.sha256) throw new Error('Review material changed.');
        if (extname(m.file).toLowerCase() === '.png') {
          if (!bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw new Error('Expected PNG.');
        } else if (new TextDecoder('utf-8', { fatal: true }).decode(bytes).includes('\0')) throw new Error('Expected UTF-8 text.');
        for (const pair of study.pairs.filter(p => p.id === trial.id)) {
          await writeFile(join(out, pair.reviewer, attachment(pair.code, i, m.file)), bytes, { flag: 'wx', mode: 0o600 });
        }
      }
      for (const variant of [trial.baseline, trial.candidate]) {
        if (!variant.file) continue;
        const bytes = await blind(resolve(dirname(input), variant.file));
        for (const pair of study.pairs.filter(p => p.id === trial.id)) {
          const side = variant === trial.candidate ? pair.candidate : pair.candidate === Choice.Left ? Choice.Right : Choice.Left;
          await publishNew(join(out, pair.reviewer, pair.code + '-' + side + '.pptx'), bytes);
        }
      }
    }
    await write(join(out, 'private-key.json'), JSON.stringify(study, null, 2));
    for (const role of Object.values(Reviewer)) await write(join(out, role, 'index.html'), sheet(study, role));
    return { packets: 3, expected: study.pairs.length };
  }
  if (action === Command.Score && input) {
    const study: Study = await json(input);
    const submissions = await Promise.all(files.map(json));
    return assessStudy(study, submissions.flat());
  }
  throw new Error('pack STUDY.json NEW_DIR | score private-key.json [SUBMISSIONS.json ...] | form NEW.html | followup COHORT.json [RESPONSES.json ...]');
}

main(process.argv.slice(2)).then(data => console.log(JSON.stringify(data, null, 2)), (error: unknown) => {
  console.error((error instanceof Error ? error.message : 'Evaluation failed').slice(0, 900));
  process.exitCode = 1;
});
