#!/usr/bin/env node
// Карта продукта (шаг 5.3б): обход экранов от точек входа сценариев. Отвечает на вопрос, которого сценарии
// не задают: нет ли в продукте того, чего никто не просил. Опасные кнопки не нажимаются (и qa/karta-stop.json).
//   node qa-map.mjs [--host URL | --test] [--glubina 2] [--predel 60] [--if-applicable]
// Пишет qa/karta.json (для qa-run) и карту для человека (artifacts.json: qa_map).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { artifactPath } from './lib/artifacts.mjs';
import { flag, opt, projectPath, qaProject, refuseProd } from './qa/context.mjs';

const { root, manifest } = await qaProject();
const { otkryt } = await import('./qa/driver.mjs');
const { voyti } = await import('./qa/login.mjs');

let host = opt('host') ?? (flag('test') ? manifest?.hosts?.test : null);
refuseProd(host, manifest);
let local = null;
if (!host) {
  const { startLocal } = await import('./qa/start-local.mjs');
  try {
    local = await startLocal({ root, manifest });
    host = local.host;
  } catch (e) {
    console.error(`Продукт не поднялся локально: ${e.message}`);
    process.exit(1);
  }
}

const glubina = Number(opt('glubina', 2)) || 2;
const predel = Number(opt('predel', 60)) || 60;
const OPASNOE = /удал|снять|отмен|оплат|плат|куп|отправ|сохран|подтверд|применить|выйти|выход|logout|log out|sign out|delete|remove|pay|submit|save|confirm|clear|очист|архив|заверш|сброс|reset|invite|пригла/i;
const stopFayl = projectPath(root, 'qa_stop', 'qa/karta-stop.json');
const stopList = existsSync(stopFayl) ? JSON.parse(readFileSync(stopFayl, 'utf8')) : {};
const stop = (stopList.ne_nazhimat ?? []).map((s) => String(s).toLowerCase());
const nelzyaNazhat = (podpis) => OPASNOE.test(podpis) || stop.some((s) => String(podpis).toLowerCase().includes(s));

const scenariiDir = dirname(projectPath(root, 'qa_plan', 'qa/scenarios/*.json'));
const vhody = new Set(['/']);
if (existsSync(scenariiDir)) {
  for (const n of readdirSync(scenariiDir).filter((x) => x.endsWith('.json') && !x.startsWith('_'))) {
    try {
      const s = JSON.parse(readFileSync(join(scenariiDir, n), 'utf8'));
      if (s.entry) vhody.add(s.entry);
    } catch { /* сломанный сценарий разберёт валидатор */ }
  }
}

const pathOf = (url) => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};
const opoznat = (metki, url) => metki.find((m) => m.startsWith('#screen_')) ?? pathOf(url);

function knopki({ coords, metki }) {
  const tseli = new Set();
  for (const m of metki) if (/^#(btn|tab|card|list|link|nav|menu)_/.test(m) && !nelzyaNazhat(m)) tseli.add(m);
  for (const k of Object.keys(coords)) {
    if (k.startsWith('#')) continue;
    const podpis = k.replace(/ ⟨\d+⟩$/, '').trim();
    if (podpis.length >= 2 && podpis.length <= 40 && !nelzyaNazhat(podpis)) tseli.add(podpis);
  }
  return [...tseli].sort();
}

const ekrany = new Map();
let putey = 0;
let nazhatiy = 0;
const drv = await otkryt({ host, locale: manifest?.languages?.[0] ?? 'ru' });
console.log(`\nОбход продукта: ${host}\n  точек входа: ${vhody.size}, глубина ${glubina}, предел путей ${predel}\n`);
try {
  const vhod = await voyti(drv, { root, manifest });
  if (!vhod.ok) {
    console.error(`Вход не прошёл: ${vhod.prichina}`);
    throw new Error('vhod');
  }
  const ochered = [...vhody].map((v) => ({ vhod: v, shagi: [] }));
  const proydeno = new Set();
  while (ochered.length) {
    const { vhod: v, shagi } = ochered.shift();
    const k = `${v}|${shagi.join('>')}`;
    if (proydeno.has(k)) continue;
    proydeno.add(k);
    if (++putey > predel) {
      console.log(`  предел путей ${predel} достигнут — обход остановлен`);
      break;
    }
    await drv.idti(v);
    if (!(await drv.zhdatUzly())) {
      console.log(`  ? ${v}: экран не отдал ни одного узла — пропускаю`);
      continue;
    }
    let sorvalos = false;
    for (const s of shagi) {
      const t = (await drv.chitat()).coords[s];
      if (!t) {
        sorvalos = true;
        break;
      }
      await drv.nazhat(t);
      nazhatiy += 1;
      await drv.zhdatUzly();
    }
    if (sorvalos) continue;
    const ekran = await drv.chitat();
    const id = opoznat(ekran.metki, drv.page.url());
    const bylo = ekrany.get(id);
    if (bylo) {
      for (const m of ekran.metki) if (!bylo.metki.includes(m)) bylo.metki.push(m);
      for (const l of ekran.labels) if (!bylo.podpisi.includes(l)) bylo.podpisi.push(l);
    } else {
      ekrany.set(id, { id, put: pathOf(drv.page.url()), otkuda: shagi.length ? `${v} → ${shagi.join(' → ')}` : v, metki: [...ekran.metki], podpisi: [...ekran.labels] });
      console.log(`  + ${id}, подписей: ${ekran.labels.length}`);
    }
    if (shagi.length < glubina) for (const t of knopki(ekran)) ochered.push({ vhod: v, shagi: [...shagi, t] });
  }
} catch (e) {
  if (e.message !== 'vhod') throw e;
} finally {
  await drv.zakryt();
  local?.stop();
}

const trebovaniya = ['biznes_tz', 'dizayn_tz', 'tz_obshchee', 'tz_front']
  .map((key) => artifactPath(key)).filter(Boolean)
  .map((p) => join(root, ...p.split('/'))).filter(existsSync)
  .map((p) => readFileSync(p, 'utf8')).join('\n').toLowerCase();
const lishnee = [];
if (trebovaniya) {
  for (const e of ekrany.values()) {
    if (e.id.startsWith('#') && !trebovaniya.includes(e.id.slice(1).toLowerCase())) lishnee.push({ vid: 'экран', chto: e.id, gde: e.otkuda });
    for (const m of e.metki) if (m !== e.id && !trebovaniya.includes(m.slice(1).toLowerCase())) lishnee.push({ vid: 'элемент', chto: m, gde: e.id });
  }
} else console.log('  требований в docs/ нет — сверить карту не с чем');

const den = new Date().toISOString().slice(0, 10);
const karta = { den, host, glubina, ekrany: [...ekrany.values()], lishnee };
mkdirSync(join(root, 'qa'), { recursive: true });
writeFileSync(join(root, 'qa', 'karta.json'), `${JSON.stringify(karta, null, 2)}\n`);

const mdRel = artifactPath('qa_map') ?? 'docs/52-karta-produkta.md';
const md = [
  `# Карта продукта`,
  '',
  `Собрана ${den} скриптом qa-map.mjs (${host}); руками не правится. Глубина обхода ${glubina}, экранов ${karta.ekrany.length}, нажатий ${nazhatiy}.`,
  '',
  '## Экраны',
  '',
  '| Экран | Путь | Как попасть | Меток | Подписей |',
  '|---|---|---|---|---|',
  ...karta.ekrany.map((e) => `| \`${e.id}\` | ${e.put} | ${String(e.otkuda).replace(/\|/g, '/')} | ${e.metki.length} | ${e.podpisi.length} |`),
  '',
  '## Есть в продукте, нет в требованиях',
  '',
  ...(lishnee.length ? ['| Что | Где |', '|---|---|', ...lishnee.map((l) => `| ${l.vid} \`${l.chto}\` | ${String(l.gde).replace(/\|/g, '/')} |`)] : ['Пусто.']),
  '',
  'Каждая строка — либо забытое требование, либо лишний код: разбирается до поставки.',
  '',
].join('\n');
mkdirSync(dirname(join(root, ...mdRel.split('/'))), { recursive: true });
writeFileSync(join(root, ...mdRel.split('/')), md);

console.log(`\n=== КАРТА ===\n  экранов: ${karta.ekrany.length}\n  нажатий: ${nazhatiy}\n  обещает лишнее: ${lishnee.length}`);
for (const l of lishnee.slice(0, 20)) console.log(`  · ${l.vid} ${l.chto} (${l.gde})`);
console.log(`\nКарта: qa/karta.json и ${mdRel}`);
process.exit(0);
