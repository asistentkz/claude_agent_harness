#!/usr/bin/env node
// Пакет приёмки одной страницей для человека (шаги 1.4, 1.5, 2.8, 5.5): бизнес-ТЗ, макеты картинками (если есть экран),
// вопросы с ответом по умолчанию, предложения галочками, кнопка «Скопировать мой ответ». Страница самодостаточна.
// Источник правды — бизнес-ТЗ; страница пересобирается из него и руками не правится.
//   node paket-page.mjs [--bez-snimkov]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { dep } from './lib/deps.mjs';
import { artifactPath } from './lib/artifacts.mjs';
import { findProjectRoot, loadManifest } from './lib/project.mjs';

const root = findProjectRoot();
if (!root) {
  console.error('Не нашёл project.yaml со строкой «harness: agent-harness» — запусти из папки проекта.');
  process.exit(1);
}
const manifest = await loadManifest(root);
const P = (key, fb) => join(root, ...(artifactPath(key) ?? fb).split('/'));
const mdPath = P('biznes_tz', 'docs/10-biznes-tz.md');
if (!existsSync(mdPath)) {
  console.error(`Нет ${artifactPath('biznes_tz')} — страницу собирать не из чего (шаг 1.2).`);
  process.exit(1);
}
const sEkranom = (manifest?.frontend?.kind ?? 'none') !== 'none';
const bezSnimkov = process.argv.includes('--bez-snimkov') || !sEkranom;
const md = readFileSync(mdPath, 'utf8').replace(/<!--[\s\S]*?-->/g, '');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

function blocks(text) {
  const out = [];
  const ls = text.split(/\r?\n/);
  let i = 0;
  while (i < ls.length) {
    const l = ls[i];
    if (!l.trim() || /^---\s*$/.test(l) || /^#/.test(l)) { i += 1; continue; }
    if (/^\|/.test(l)) {
      const rows = [];
      while (i < ls.length && /^\|/.test(ls[i])) rows.push(ls[i++]);
      const body = rows.filter((r) => !/^\|\s*:?-{2,}/.test(r)).map(cells);
      if (body.length) out.push({ t: 'table', head: body[0], rows: body.slice(1) });
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s/.test(l)) {
      const items = [];
      const ordered = /^\s*\d+\./.test(l);
      while (i < ls.length && /^\s*([-*]|\d+\.)\s/.test(ls[i])) items.push(ls[i++].replace(/^\s*([-*]|\d+\.)\s+/, '').replace(/^\[[ x]\]\s*/, ''));
      out.push({ t: ordered ? 'ol' : 'ul', items });
      continue;
    }
    const para = [];
    while (i < ls.length && ls[i].trim() && !/^(\||#|\s*([-*]|\d+\.)\s|---\s*$)/.test(ls[i])) para.push(ls[i++]);
    if (para.length) out.push({ t: 'p', text: para.join(' ') });
    else i += 1;
  }
  return out;
}

const renderBlocks = (bs) => bs.map((b) => {
  if (b.t === 'p') return `<p>${inline(b.text)}</p>`;
  if (b.t === 'ul' || b.t === 'ol') return `<${b.t}>${b.items.map((x) => `<li>${inline(x)}</li>`).join('')}</${b.t}>`;
  const head = `<tr>${b.head.map((h) => `<th>${inline(h)}</th>`).join('')}</tr>`;
  return `<div class="tablitsa"><table>${head}${b.rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</table></div>`;
}).join('\n');

const title = (md.match(/^#\s+(.+)$/m)?.[1] ?? manifest?.name ?? 'Бизнес-ТЗ').replace(/^Бизнес-ТЗ:\s*/, '');
const sections = md.split(/^##\s+/m).slice(1).map((chunk) => {
  const nl = chunk.indexOf('\n');
  return nl === -1 ? { head: chunk.trim(), body: '' } : { head: chunk.slice(0, nl).trim(), body: chunk.slice(nl + 1) };
});
const find = (re) => sections.find((s) => re.test(s.head));
const SLUZHEBNYE = /^(Вопросы бизнесу|Решено|8\.)/i;

function voprosy() {
  const s = find(/^Вопросы бизнесу/i);
  if (!s) return [];
  return s.body.split(/^###\s+/m).slice(1).map((q, idx) => {
    const nl = q.indexOf('\n');
    const head = (nl === -1 ? q : q.slice(0, nl)).replace(/^Вопрос\s*\d+:\s*/i, '').trim();
    const pole = (name) => {
      const v = q.match(new RegExp(`\\*\\*${name}[^*\\n]*:\\*\\*[ \\t]*(.*)`))?.[1]?.trim() ?? '';
      return /^<.*>$/.test(v) ? '' : v;
    };
    return { n: Number(q.match(/^Вопрос\s*(\d+)/i)?.[1] ?? idx + 1), head, razvilka: pole('Развилка'), poUmolch: pole('Предлагаемый ответ'), otvet: pole('Ответ') };
  }).filter((q) => q.head && !/^<.*>$/.test(q.head) && !q.otvet);
}

function predlozheniya() {
  const t = blocks(find(/^8\./)?.body ?? '').find((b) => b.t === 'table');
  if (!t) return [];
  const idx = (re) => t.head.findIndex((h) => re.test(h));
  const [iN, iChto, iZachem, iTsena] = [/#/, /Что/, /Зачем/, /Цена/].map(idx);
  return t.rows.filter((r) => r[iChto] && r[iChto] !== '…').map((r) => ({ n: r[iN], chto: r[iChto], zachem: r[iZachem], tsena: r[iTsena] }));
}

function chekList() {
  const p = P('dizayn_tz', 'docs/20-dizayn-tz.md');
  const src = sEkranom && existsSync(p) ? readFileSync(p, 'utf8') : md;
  const m = src.match(/^#{1,3}\s+[^\n]*(Чек-лист|приёмк|Признаки готовности)[^\n]*\n([\s\S]*?)(?=^#{1,3}\s|(?![\s\S]))/im);
  if (!m) return [];
  return m[2].split(/\r?\n/).map((l) => l.match(/^\s*(?:[-*]|\d+\.)\s+(?:\[[ x]\]\s*)?(.+)/)?.[1]).filter((x) => x && x !== '…');
}

async function snimki() {
  if (bezSnimkov) return [];
  const file = [P('maket_itog', 'design/maket-itog.html'), P('maket', 'design/maket.html')].find(existsSync);
  if (!file) return [];
  const { chromium } = await dep('playwright-core');
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch (e) {
    console.error(`  ! браузер не запустился — страница без макетов: ${String(e.message).split('\n')[0]}`);
    return [];
  }
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    await page.goto(pathToFileURL(file).href);
    await page.waitForLoadState('load');
    const meta = await page.$$eval('.ekran, [data-qa^="screen_"]', (els) => els.map((el, i) => {
      el.setAttribute('data-snimok', String(i));
      const sec = el.closest('section');
      return { i, razdel: sec?.querySelector('h2')?.textContent?.trim() ?? '', podpis: el.parentElement?.querySelector('.podpis')?.textContent?.trim() ?? el.getAttribute('data-qa') ?? '', shirokiy: el.getBoundingClientRect().width > 600 };
    }));
    const kadry = [];
    for (const m of meta) {
      if (/не выбрано|отклон/i.test(m.razdel)) continue;
      kadry.push({ ...m, png: (await page.locator(`[data-snimok="${m.i}"]`).screenshot()).toString('base64') });
      if (kadry.length >= 16) break;
    }
    return kadry;
  } finally {
    await browser.close();
  }
}

const kadry = await snimki();
const qs = voprosy();
const pr = predlozheniya();
const chek = chekList();

const razdely = sections.filter((s) => !SLUZHEBNYE.test(s.head)).map((s) => {
  const bs = blocks(s.body).map((b) => {
    if (b.t === 'ul' || b.t === 'ol') return { ...b, items: b.items.filter((x) => x.trim() && x.trim() !== '…') };
    if (b.t === 'table') return { ...b, rows: b.rows.filter((r) => r.some((c) => c && c !== '…')) };
    return b;
  }).filter((b) => (b.t === 'table' ? b.rows.length : b.t === 'p' ? b.text.trim() !== '…' : b.items.length));
  return bs.length ? `<section><h2>${esc(s.head.replace(/^\d+\.\s*/, ''))}</h2>${renderBlocks(bs)}</section>` : '';
}).filter(Boolean);

const makety = kadry.length ? `<section id="makety"><h2>Как это будет выглядеть</h2>
<p class="pod">Нарисовано по ответам по умолчанию. Места, которые зависят от вашего ответа, подписаны «зависит от вопроса N».</p>
<div class="kadry">${kadry.map((k) => `<figure class="${k.shirokiy ? 'shirokiy' : ''}"><img alt="${esc(k.podpis)}" src="data:image/png;base64,${k.png}"><figcaption>${esc(k.razdel)}${k.podpis ? ` — ${esc(k.podpis)}` : ''}</figcaption></figure>`).join('\n')}</div></section>` : '';

const voprosyHtml = qs.length ? `<section id="voprosy"><h2>Вопросы к вам</h2>
<p class="pod">У каждого вопроса уже есть предложенный ответ. Согласны — ничего не меняйте.</p>
${qs.map((q) => `<div class="vopros" data-n="${q.n}"><h3>${q.n}. ${inline(q.head)}</h3>${q.razvilka ? `<p class="razvilka">${inline(q.razvilka)}</p>` : ''}
<label class="variant"><input type="radio" name="v${q.n}" value="def" checked> Согласен: ${inline(q.poUmolch || 'как предложено')}</label>
<label class="variant"><input type="radio" name="v${q.n}" value="svoy"> Мой ответ:</label>
<textarea name="t${q.n}" rows="2" placeholder="напишите своими словами"></textarea></div>`).join('\n')}</section>` : '';

const predlHtml = pr.length ? `<section id="predlozheniya"><h2>Что предлагаем сверх сказанного</h2><p class="pod">Отметьте, что берём. Неотмеченное делать не будем.</p>
${pr.map((x) => `<label class="predl"><input type="checkbox" data-n="${esc(x.n)}"><span><b>${inline(x.chto)}</b>${x.zachem ? `<br><span class="seroe">${inline(x.zachem)}</span>` : ''}</span><span class="tsena">${inline(x.tsena || '')}</span></label>`).join('\n')}</section>` : '';

const chekHtml = chek.length ? `<section id="chek"><h2>По чему будем принимать</h2><ol>${chek.map((c) => `<li>${inline(c)}</li>`).join('')}</ol></section>` : '';

const resheno = (() => {
  const t = blocks(find(/^Решено/)?.body ?? '').find((b) => b.t === 'table');
  return t && t.rows.some((r) => r.join('').trim()) ? `<section><h2>Уже решено</h2>${renderBlocks([t])}</section>` : '';
})();

const lang = manifest?.languages?.[0] ?? 'ru';
const html = `<!doctype html>
<html lang="${esc(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
:root { color-scheme: light; --fon: #f5f6f8; --tekst: #15181e; --seroe: #5a6472; --liniya: #e3e6eb; --akcent: #2f6fde; --ok: #2e8b57; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--fon); color: var(--tekst); font: 16px/1.55 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; }
main { max-width: 860px; margin: 0 auto; padding: 32px 16px 120px; }
header h1 { font-size: 28px; line-height: 1.2; margin: 0 0 6px; }
header p, .pod, .seroe { color: var(--seroe); }
.pod, .seroe { font-size: 14px; }
section { background: #fff; border-radius: 16px; padding: 20px 24px; margin: 16px 0; }
h2 { font-size: 20px; margin: 0 0 10px; }
h3 { font-size: 16px; margin: 0 0 6px; }
.tablitsa { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; font-size: 14px; }
th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--liniya); vertical-align: top; }
th { color: var(--seroe); font-weight: 600; }
.kadry { display: flex; gap: 16px; overflow-x: auto; padding: 4px 2px 12px; }
figure { margin: 0; flex: 0 0 auto; width: 240px; }
figure.shirokiy { width: 520px; }
figure img { width: 100%; border-radius: 14px; box-shadow: 0 2px 12px rgba(19,24,32,.14); display: block; }
figcaption { font-size: 13px; color: var(--seroe); margin-top: 6px; }
.vopros { border-top: 1px solid var(--liniya); padding: 14px 0 6px; }
.vopros:first-of-type { border-top: 0; }
.variant { display: block; margin: 4px 0; cursor: pointer; }
textarea { width: 100%; font: inherit; font-size: 14px; padding: 8px; border: 1px solid var(--liniya); border-radius: 8px; margin-top: 4px; display: none; }
.vopros.svoy textarea { display: block; }
.predl { display: grid; grid-template-columns: 24px 1fr auto; gap: 10px; padding: 10px 0; border-top: 1px solid var(--liniya); cursor: pointer; }
.tsena { font-size: 13px; color: var(--seroe); white-space: nowrap; }
input[type=checkbox], input[type=radio] { accent-color: var(--akcent); width: 18px; height: 18px; }
#otvet { position: sticky; bottom: 0; box-shadow: 0 -4px 16px rgba(19,24,32,.08); }
.ryad { display: flex; gap: 12px; flex-wrap: wrap; align-items: center; }
button { font: inherit; font-weight: 600; background: var(--akcent); color: #fff; border: 0; border-radius: 12px; padding: 12px 20px; cursor: pointer; }
#gotovo { color: var(--ok); font-weight: 600; display: none; }
#tekst { display: none; margin-top: 10px; font-size: 13px; }
@media (max-width: 600px) { section { padding: 16px; } figure.shirokiy { width: 300px; } }
</style>
</head>
<body>
<main>
<header><h1>${esc(title)}</h1><p>Что делаем и зачем — на одной странице. Прочитайте, ответьте на вопросы и нажмите «Скопировать мой ответ».</p></header>
${razdely.join('\n')}
${makety}
${chekHtml}
${voprosyHtml}
${predlHtml}
${resheno}
<section id="otvet">
  <h2>Ваш ответ</h2>
  <div class="ryad">
    <label><input type="radio" name="goditsya" value="da" checked> Всё описано верно</label>
    <label><input type="radio" name="goditsya" value="net"> Есть замечания</label>
  </div>
  <textarea id="zamechaniya" rows="3" placeholder="замечания — по номерам пунктов, если удобно"></textarea>
  <div class="ryad" style="margin-top:12px"><button type="button" id="kopirovat">Скопировать мой ответ</button><span id="gotovo"></span></div>
  <textarea id="tekst" rows="8" readonly></textarea>
</section>
</main>
<script>
(() => {
  const nazvanie = ${JSON.stringify(title).replace(/</g, '\\u003c')};
  document.querySelectorAll('.vopros').forEach((v) => v.addEventListener('change', () => v.classList.toggle('svoy', v.querySelector('input[value=svoy]').checked)));
  const zam = document.getElementById('zamechaniya');
  document.querySelectorAll('input[name=goditsya]').forEach((r) => r.addEventListener('change', () => {
    zam.style.display = document.querySelector('input[name=goditsya][value=net]').checked ? 'block' : 'none';
  }));
  function sobrat() {
    const out = ['Ответ по «' + nazvanie + '»', ''];
    const vs = [...document.querySelectorAll('.vopros')];
    if (vs.length) {
      const svoi = vs.filter((v) => v.classList.contains('svoy'));
      out.push(svoi.length ? 'Вопросы: остальные — по умолчанию.' : 'Вопросы: всё по умолчанию.');
      svoi.forEach((v) => out.push('  ' + v.dataset.n + '. ' + (v.querySelector('textarea').value.trim() || '(ответ не написан)')));
      out.push('');
    }
    const ps = [...document.querySelectorAll('.predl input')];
    if (ps.length) {
      const berem = ps.filter((p) => p.checked).map((p) => p.dataset.n);
      out.push('Берём из предложений: ' + (berem.length ? berem.join(', ') : 'ничего'), '');
    }
    const net = document.querySelector('input[name=goditsya][value=net]').checked;
    out.push(net ? 'Есть замечания: ' + (zam.value.trim() || '(не написаны)') : 'Всё описано верно.');
    return out.join('\\n');
  }
  document.getElementById('kopirovat').addEventListener('click', async () => {
    const t = sobrat();
    const pole = document.getElementById('tekst');
    pole.value = t;
    pole.style.display = 'block';
    let ok = false;
    try { await navigator.clipboard.writeText(t); ok = true; } catch (e) { pole.select(); try { ok = document.execCommand('copy'); } catch (e2) { ok = false; } }
    const g = document.getElementById('gotovo');
    g.textContent = ok ? 'Скопировано — вставьте в сообщение и отправьте' : 'Скопировать не вышло — выделите текст ниже вручную';
    g.style.display = 'inline';
  });
})();
</script>
</body>
</html>
`;

const outRel = artifactPath('paket_priyomki') ?? 'design/paket-priyomki.html';
const out = join(root, ...outRel.split('/'));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, html);
console.log(`Собрано: ${outRel}`);
console.log(`  разделов: ${razdely.length} · макетов: ${kadry.length}${sEkranom ? '' : ' (экрана нет)'} · вопросов: ${qs.length} · предложений: ${pr.length} · пунктов приёмки: ${chek.length}`);
if (sEkranom && !kadry.length && !process.argv.includes('--bez-snimkov')) console.log('  ! макетов нет — человек увидит только текст');
if (!qs.length) console.log('  ! вопросов нет — проверь раздел «Вопросы бизнесу»');
