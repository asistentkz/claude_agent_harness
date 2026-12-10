#!/usr/bin/env node
// Согласие робота с человеком (шаг 5.6): каппа Коэна по пунктам, где человек на приёмке подтвердил или опроверг робота.
//   node qa-tochnost.mjs otmetit --scenario <имя> --n <номер> --chelovek da|net [--kommentar "…"] [--perezapisat]
//   node qa-tochnost.mjs svodka [--dney 90]        печать и запись отчёта (artifacts.json: qa_tochnost)
//   node qa-tochnost.mjs samoproverka              арифметика каппы на известных случаях
// Отметку ставит ЧЕЛОВЕК своей командой: агенту её блокирует ah-guard. Журнал — qa/tochnost.jsonl.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isMain } from './lib/cli.mjs';
import { NE_PODTVERDILOS, PROSHLA } from './qa/context.mjs';

const SHKALA = [[0.8, 'отличное'], [0.6, 'хорошее'], [0.4, 'среднее'], [0.2, 'слабое'], [-1, 'почти случайное']];

/** Каппа Коэна по парам [робот, человек]; null — меньше двух пар или оба всегда говорили одно (каппа не определена). */
export function kappa(pary) {
  const chistye = pary.filter(([a]) => a === PROSHLA || a === NE_PODTVERDILOS);
  const n = chistye.length;
  if (n < 2) return null;
  const soglasie = chistye.filter(([a, c]) => a === c).length / n;
  let sluchayno = 0;
  for (const m of [PROSHLA, NE_PODTVERDILOS]) {
    sluchayno += (chistye.filter(([a]) => a === m).length / n) * (chistye.filter(([, c]) => c === m).length / n);
  }
  if (sluchayno >= 1) return null;
  return (soglasie - sluchayno) / (1 - sluchayno);
}

const slovami = (k) => SHKALA.find(([porog]) => k >= porog)[1];
const verdiktCheloveka = (z) => (z.chelovek === 'подтвердил' ? z.robot : z.robot === PROSHLA ? NE_PODTVERDILOS : PROSHLA);

async function main() {
  const { argv, opt, qaProject } = await import('./qa/context.mjs');
  const cmd = argv[0];
  if (cmd === 'samoproverka') return samoproverka();
  const { root, manifest } = await qaProject();
  const zhurnal = join(root, 'qa', 'tochnost.jsonl');
  const read = () => (existsSync(zhurnal) ? readFileSync(zhurnal, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean) : []);

  if (cmd === 'otmetit') {
    const scenario = opt('scenario');
    const n = opt('n');
    const chelovek = opt('chelovek');
    if (!scenario || n === null || !['da', 'net'].includes(chelovek)) {
      console.error('Нужно: --scenario <имя> --n <номер> --chelovek da|net [--kommentar "…"]  (da — робот прав, net — ошибся)');
      process.exit(1);
    }
    const runs = join(root, 'qa', 'runs');
    const dni = existsSync(runs) ? readdirSync(runs).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse() : [];
    let nayden = null;
    for (const d of dni) {
      const f = join(runs, d, 'verdicts', `${scenario}.json`);
      if (!existsSync(f)) continue;
      const c = (JSON.parse(readFileSync(f, 'utf8')).checks ?? []).find((x) => String(x.n) === String(n));
      if (c) {
        nayden = { ...c, den: d };
        break;
      }
    }
    if (!nayden) {
      console.error(`Пункта ${n} сценария «${scenario}» нет ни в одном прогоне — сверь имя и номер с чек-листом приёмки.`);
      process.exit(1);
    }
    const zapis = {
      data: new Date().toISOString().slice(0, 10), den_progona: nayden.den, scenario, n: Number(n),
      punkt: String(nayden.title ?? '').slice(0, 80), robot: nayden.verdict,
      chelovek: chelovek === 'da' ? 'подтвердил' : 'опроверг', kommentar: (opt('kommentar') ?? '').slice(0, 200),
    };
    const bylo = read();
    const dubl = bylo.find((z) => z.scenario === scenario && String(z.n) === String(n));
    if (dubl && !argv.includes('--perezapisat')) {
      console.error(`Пункт ${n} сценария «${scenario}» уже размечен ${dubl.data} (робот «${dubl.robot}», человек ${dubl.chelovek}).`);
      console.error('Две разметки удваивают вес пункта. Прошлая ошибочна — добавь --perezapisat.');
      process.exit(1);
    }
    mkdirSync(dirname(zhurnal), { recursive: true });
    if (dubl) {
      const ost = bylo.filter((z) => z !== dubl);
      writeFileSync(zhurnal, ost.map((z) => JSON.stringify(z)).join('\n') + (ost.length ? '\n' : ''));
    }
    appendFileSync(zhurnal, `${JSON.stringify(zapis)}\n`);
    console.log(`Отмечено: ${scenario} п.${n} — робот «${zapis.robot}», человек ${zapis.chelovek}.`);
    if (zapis.robot === PROSHLA && chelovek === 'net') console.log('Это ПРОПУЩЕННЫЙ ДЕФЕКТ: робот сказал «прошло», человек нашёл поломку.');
    return;
  }

  if (cmd === 'svodka') {
    const { artifactPath } = await import('./lib/artifacts.mjs');
    const dney = Number(opt('dney', 90)) || 90;
    const granitsa = new Date(Date.now() - dney * 86_400_000).toISOString().slice(0, 10);
    const zapisi = read().filter((z) => (z.data ?? '') >= granitsa);
    const L = [];
    if (manifest?.acceptor?.self) L.push('Приёмщик = автор (acceptor.self): шаг 5.6 пропускается, согласие с роботом не проверяется.', '');
    if (!zapisi.length) {
      L.push(`Разметок за ${dney} дн. нет. Появляются на приёмке (5.5): человек идёт по тем же номерам и отмечает, прав ли робот:`);
      L.push('  node .harness/scripts/qa-tochnost.mjs otmetit --scenario <имя> --n <номер> --chelovek da|net');
    } else {
      const kresty = zapisi.filter((z) => z.robot === NE_PODTVERDILOS);
      const galki = zapisi.filter((z) => z.robot === PROSHLA);
      const propuski = galki.filter((z) => z.chelovek === 'опроверг');
      L.push(`Разметок за ${dney} дн.: ${zapisi.length}`);
      if (kresty.length) L.push(`Кресты: ${kresty.filter((z) => z.chelovek === 'подтвердил').length} из ${kresty.length} подтверждены человеком`);
      if (galki.length) L.push(`Зелёные: ${propuski.length} из ${galki.length} опровергнуты${propuski.length ? ' — ПРОПУЩЕННЫЕ ДЕФЕКТЫ' : ''}`);
      const k = kappa(zapisi.map((z) => [z.robot, verdiktCheloveka(z)]));
      if (k === null) L.push('Согласие с человеком: считать не из чего — нужны разметки и крестов, и зелёных.');
      else {
        const r = Number(k.toFixed(2));
        L.push(`Согласие с человеком сверх случайного (каппа): ${r.toFixed(2)} — ${slovami(r)}`);
        L.push(r < 0.4 ? 'Ниже 0,40: вердиктам робота нельзя верить без человека.' : r < 0.6 ? 'Среднее: робот полезен, человек на приёмке обязателен.' : 'Хорошее: расхождения разбираются поштучно.');
      }
      for (const z of propuski) L.push(`  · ${z.scenario} п.${z.n}: ${z.punkt}${z.kommentar ? ` — ${z.kommentar}` : ''} — заведи недостающую проверку в сценарий`);
    }
    console.log(L.join('\n'));
    const rel = artifactPath('qa_tochnost') ?? 'docs/51-qa-tochnost.md';
    const out = join(root, ...rel.split('/'));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `# Согласие робота с человеком\n\nСобрано ${new Date().toISOString().slice(0, 10)} скриптом qa-tochnost.mjs; руками не правится.\n\n${L.map((l) => (l ? `${l}  ` : '')).join('\n')}\n`);
    console.log(`\nЗаписано: ${rel}`);
    return;
  }

  console.error('Команды: otmetit | svodka | samoproverka');
  process.exit(1);
}

function samoproverka() {
  const P = PROSHLA;
  const N = NE_PODTVERDILOS;
  const sluchai = [
    { pary: [[P, P]], zhdem: null, chto: 'одна разметка — считать нечего' },
    { pary: [[P, P], [P, P]], zhdem: null, chto: 'все вердикты одинаковые — каппа не определена' },
    { pary: [[P, P], [N, N]], zhdem: 1, chto: 'полное согласие' },
    { pary: [[P, N], [N, P]], zhdem: -1, chto: 'полное расхождение' },
    { pary: [[P, P], [P, P], [P, N], [N, N]], zhdem: 0.5, chto: '3 из 4 совпало, случайное 0,5' },
  ];
  let bad = 0;
  for (const s of sluchai) {
    const k = kappa(s.pary);
    const ok = s.zhdem === null ? k === null : k !== null && Math.abs(k - s.zhdem) < 0.001;
    console.log(`  ${ok ? '+' : 'x'} ${s.chto}: ${k === null ? 'не определена' : k.toFixed(3)}`);
    if (!ok) bad += 1;
  }
  process.exit(bad ? 1 : 0);
}

if (isMain(import.meta.url)) await main();
