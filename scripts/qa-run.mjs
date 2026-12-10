#!/usr/bin/env node
// Прогон QA через экран: сценарии qa/scenarios/*.json в Chrome, вердикты со снимками. Не судит — только факты.
//   node qa-run.mjs [--host URL | --test] [--only-failed] [--povtorov N] [--medlenno] [--if-applicable]
// Хост по умолчанию — локальный запуск (qa/start-local); --test — hosts.test; боевой — отказ.
// Три исхода: прошла | не подтвердилось (про продукт) | не дошли (наша неудача, никогда не «не прошло»).
// Ловушка честности идёт ПЕРВОЙ: оснастка «подтвердила» невозможное — прогону нет веры, код 1.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { git } from './lib/git.mjs';
import { artifactPath } from './lib/artifacts.mjs';
import { NE_DOSHLI, NE_PODTVERDILOS, PROSHLA, flag, opt, projectPath, qaProject, refuseProd } from './qa/context.mjs';

const { root, manifest } = await qaProject();
const { otkryt } = await import('./qa/driver.mjs');
const { narusheniya, sredaNahodki, strokoy, tekstyShagov } = await import('./qa/invariants.mjs');
const { proveritSenariy, tseliVneSpeki, zaglushkaVLovushke } = await import('./qa/plan-check.mjs');
const { nayti, pochemu } = await import('./qa/poisk.mjs');
const { voyti } = await import('./qa/login.mjs');

// утверждения принимают только строгие ступени поиска; ослабление — лишь для навигации
const STROGIE = new Set(['точно', 'по строке подписи', 'без учёта регистра и лишних знаков']);
const LANG = manifest?.languages?.[0] ?? 'ru';
const ZAPOLNITEL = {
  ru: 'Очень длинный текст для проверки вёрстки, который не помещается в одну строку и должен переноситься без обрезки',
  en: 'A very long text to check the layout that does not fit into a single line and must wrap without being cut off',
};
const dlinnyyTekst = () => (ZAPOLNITEL[LANG.split('-')[0]] ?? 'W'.repeat(40)).repeat(2);

let host = opt('host') ?? (flag('test') ? manifest?.hosts?.test : null);
if (flag('test') && !host) {
  console.error('--test: в project.yaml нет hosts.test');
  process.exit(1);
}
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
const finish = (code) => {
  local?.stop();
  process.exit(code);
};

const SPEKI = ['biznes_tz', 'dizayn_tz'].map((k) => artifactPath(k)).filter(Boolean);
const speka = SPEKI.map((p) => join(root, ...p.split('/'))).filter(existsSync).map((p) => readFileSync(p, 'utf8')).join('\n');
if (!speka) console.log('  спеки нет (бизнес-ТЗ, ТЗ дизайнера) — сверить цели сценариев не с чем');

/** Когда файл менялся: по git (время на диске сбрасывается при клонировании). */
function kogdaMenyalsya(rel) {
  const iz = git(['log', '-1', '--format=%ct', '--', rel], root);
  if (iz && /^\d+$/.test(iz)) return Number(iz) * 1000;
  const abs = join(root, ...rel.split('/'));
  return existsSync(abs) ? statSync(abs).mtimeMs : 0;
}
const spekaIzmenena = Math.max(0, ...SPEKI.map(kogdaMenyalsya));

const planGlob = artifactPath('qa_plan') ?? 'qa/scenarios/*.json';
const scenariiRel = planGlob.split('/').slice(0, -1).join('/');
const scenariiDir = join(root, ...scenariiRel.split('/'));
const obychnye = existsSync(scenariiDir)
  ? readdirSync(scenariiDir).filter((n) => n.endsWith('.json') && !n.startsWith('_')).sort().map((n) => join(scenariiDir, n))
  : [];
const lovushkaFayl = projectPath(root, 'qa_trap', 'qa/_lovushka.json');
if (!existsSync(lovushkaFayl)) {
  console.error(`Нет ловушки честности (${artifactPath('qa_trap')}) — прогон без неё не запускается.`);
  console.error('Заготовку кладёт sync-to-project (шаг 8.4 или повторный запуск); править ловушку может только человек.');
  finish(1);
}
let lovushkaJson = null;
try {
  lovushkaJson = JSON.parse(readFileSync(lovushkaFayl, 'utf8'));
} catch { /* нечитаемую ловушку разберёт загрузка сценариев ниже */ }
if (zaglushkaVLovushke(lovushkaJson)) {
  console.error(`Ловушка честности не настроена — нужен человек: в ${artifactPath('qa_trap')} осталась заготовка screen_ЗАМЕНИ.`);
  console.error('Человек подставляет метку корневого экрана своего продукта (process/06-qa-pervyy-raz.md §3); агенту правка запрещена. Прогон не начинался — это не «прогону нет веры».');
  finish(1);
}

const den = new Date().toISOString().slice(0, 10);
const runDir = join(root, 'qa', 'runs', den);
const shotsDir = join(runDir, 'shots');
const verdictsDir = join(runDir, 'verdicts');
mkdirSync(shotsDir, { recursive: true });
mkdirSync(verdictsDir, { recursive: true });

function zagruzit(fayl) {
  const sluzhebnyy = basename(fayl).startsWith('_');
  try {
    const scenario = JSON.parse(readFileSync(fayl, 'utf8'));
    const izmenen = kogdaMenyalsya(`${scenariiRel}/${basename(fayl)}`);
    return {
      fayl,
      scenario,
      problemy: proveritSenariy(scenario),
      zamechaniya: sluzhebnyy ? [] : tseliVneSpeki(scenario, speka),
      ustarel: !sluzhebnyy && Boolean(spekaIzmenena && izmenen && izmenen < spekaIzmenena),
    };
  } catch (e) {
    return { fayl, scenario: null, problemy: [`файл не читается: ${e.message}`], zamechaniya: [], ustarel: false };
  }
}

const kartaFayl = join(root, 'qa', 'karta.json');
const karta = existsSync(kartaFayl) ? JSON.parse(readFileSync(kartaFayl, 'utf8')) : null;
const kartaMetki = new Set(karta?.ekrany?.flatMap((e) => e.metki ?? []) ?? []);
const kartaPodpisi = (karta?.ekrany?.flatMap((e) => e.podpisi ?? []) ?? []).map((s) => String(s).toLowerCase());
const vKarte = (tsel) => !karta || (String(tsel).startsWith('#') ? kartaMetki.has(tsel) : kartaPodpisi.some((p) => p.includes(String(tsel).toLowerCase())));

class NeDoshli extends Error {}
class NePodtverdilos extends Error {}

function iskat(tsel, coords, { strogo }) {
  const kluchi = Object.keys(coords);
  if (String(tsel).startsWith('#')) return kluchi.includes(tsel) ? { kluch: tsel, kak: 'по метке' } : { kluch: null, kak: 'метки нет на экране' };
  const r = nayti(tsel, kluchi);
  if (r.kluch && strogo && !STROGIE.has(r.kak)) return { kluch: null, kak: `совпало слабо (${r.kak}) — для утверждения не годится` };
  return r;
}

async function shag(drv, step, shotName) {
  if ('goto' in step) {
    await drv.idti(step.goto);
    await drv.zhdatUzly();
    return;
  }
  if ('wait' in step) {
    const timeout = Number(step.timeout ?? 15_000);
    const until = Date.now() + timeout;
    for (;;) {
      if (iskat(step.wait, (await drv.chitat()).coords, { strogo: true }).kluch) return;
      if (Date.now() > until) throw new NeDoshli(`за ${Math.round(timeout / 1000)} с не появилось «${step.wait}»`);
      await drv.page.waitForTimeout(500);
    }
  }
  if ('see' in step) {
    const { coords, labels } = await drv.chitat();
    const { kluch, kak } = iskat(step.see, coords, { strogo: true });
    if (kluch) return;
    if (!labels.length) throw new NeDoshli('экран пуст — прочитать не удалось');
    throw new NePodtverdilos(`нет «${step.see}»: ${kak === 'на экране нет' ? pochemu(step.see, Object.keys(coords)) : kak}`);
  }
  if ('no_see' in step) {
    const { coords, labels } = await drv.chitat();
    if (!labels.length) throw new NeDoshli('экран пуст — «не видно» доказать нельзя');
    if (iskat(step.no_see, coords, { strogo: true }).kluch) throw new NePodtverdilos(`на экране есть «${step.no_see}», а его быть не должно`);
    return;
  }
  if ('tap' in step) {
    let { coords } = await drv.chitat();
    let { kluch } = iskat(step.tap, coords, { strogo: false });
    if (!kluch) {
      await drv.prokrutit(500);
      ({ coords } = await drv.chitat());
      ({ kluch } = iskat(step.tap, coords, { strogo: false }));
    }
    if (!kluch) throw new NeDoshli(`не нашёл куда нажать: ${pochemu(step.tap, Object.keys(coords))}${vKarte(step.tap) ? '' : ' (цели нет в карте продукта)'}`);
    await drv.nazhat(coords[kluch]);
    return;
  }
  if ('vvod' in step) {
    const { coords } = await drv.chitat();
    const { kluch } = iskat(step.vvod, coords, { strogo: false });
    if (!kluch) throw new NeDoshli(`не нашёл поле «${step.vvod}»`);
    await drv.vvesti(coords[kluch], step.tekst);
    return;
  }
  if ('scroll' in step) return drv.prokrutit(Number(step.scroll) || 400);
  if ('shot' in step) return drv.snimok(join(shotsDir, `${shotName}.png`));
  throw new NeDoshli(`незнакомый шаг: ${Object.keys(step).join(', ')}`);
}

async function proverka(drv, scenario, item, nomer) {
  const shotName = `${scenario.screen}-${item.n}${nomer > 1 ? `-p${nomer}` : ''}`;
  const ozhidaemoe = tekstyShagov(item);
  const nachalo = Date.now();
  const o0 = drv.otvety.length;
  const a0 = drv.adresa.length;
  let verdict = PROSHLA;
  let reason = '';
  try {
    for (const step of item.steps ?? []) await shag(drv, step, shotName);
  } catch (e) {
    verdict = e instanceof NePodtverdilos ? NE_PODTVERDILOS : NE_DOSHLI;
    reason = e instanceof NePodtverdilos || e instanceof NeDoshli ? e.message : `осечка оснастки: ${String(e.message).split('\n')[0]}`;
  }
  const { labels, metki } = await drv.chitat().catch(() => ({ labels: [], metki: [] }));
  const nahodki = [...narusheniya(labels, { ozhidaemoe, metki }), ...sredaNahodki({ responses: drv.otvety.slice(o0), urls: drv.adresa.slice(a0) })];
  await drv.snimok(join(shotsDir, `${shotName}.png`));
  return { n: item.n, title: item.title, uverennost: item.uverennost ?? null, somnenie: item.somnenie ?? null, verdict, reason, nahodki, shot: `shots/${shotName}.png`, ms: Date.now() - nachalo };
}

// Состояния вызываются переключателем ?qa_state= продукта; объявлен он в qa.sostoyaniya. Нет — состояния на человеке.
const SOSTOYANIYA = [
  { kluch: 'zagruzka', metka: '#state_loading', chto: 'загрузка' },
  { kluch: 'pusto', metka: '#state_empty', chto: 'пусто' },
  { kluch: 'oshibka', metka: '#state_error', chto: 'ошибка' },
  { kluch: 'dlinnyy', metka: null, chto: 'длинный текст' },
];

async function proveritSostoyaniya(drv, scenario, entry) {
  if (scenario.lovushka) return null;
  const zayavleno = manifest?.qa?.sostoyaniya;
  if (!Array.isArray(zayavleno) || !zayavleno.length) return { podderzhka: false, proveryali: [] };
  const proveryali = [];
  for (const s of SOSTOYANIYA.filter((x) => zayavleno.includes(x.kluch))) {
    try {
      await drv.idti(entry, { sostoyanie: s.kluch, tekst: s.kluch === 'dlinnyy' ? dlinnyyTekst() : undefined });
      if (!(await drv.zhdatUzly())) {
        proveryali.push({ ...s, itog: NE_DOSHLI, prichina: 'экран не отдал ни одного узла' });
        continue;
      }
      const { labels, metki } = await drv.chitat();
      const nahodki = narusheniya(labels, { metki }).filter((n) => !(s.kluch === 'oshibka' && n.vid === 'сбой'));
      if (s.metka && !metki.includes(s.metka)) {
        proveryali.push({ ...s, itog: NE_PODTVERDILOS, prichina: `нет метки ${s.metka} — состояние не сделано или не помечено`, nahodki });
        continue;
      }
      let itog = PROSHLA;
      let prichina = '';
      if (!s.metka) {
        const uzkiy = await drv.zamerUzkogo();
        if (uzkiy && uzkiy.scrollWidth > uzkiy.innerWidth) {
          itog = NE_PODTVERDILOS;
          prichina = `при ширине 320 появляется горизонтальная прокрутка (${uzkiy.scrollWidth}px)`;
        }
      }
      if (nahodki.length && itog === PROSHLA) {
        itog = NE_PODTVERDILOS;
        prichina = strokoy(nahodki);
      }
      proveryali.push({ ...s, itog, prichina, nahodki });
    } catch (e) {
      proveryali.push({ ...s, itog: NE_DOSHLI, prichina: String(e.message).split('\n')[0] });
    }
  }
  for (const s of proveryali) console.log(`  ${s.itog === PROSHLA ? '+' : s.itog === NE_PODTVERDILOS ? 'x' : '?'} состояние «${s.chto}»${s.prichina ? ` — ${s.prichina}` : ''}`);
  await drv.idti(entry).catch(() => {});
  await drv.zhdatUzly();
  return { podderzhka: true, proveryali };
}

const vseNeDoshli = (scenario, prichina) => (scenario?.plan ?? []).map((i) => ({ n: i.n, title: i.title, verdict: NE_DOSHLI, reason: prichina, nahodki: [] }));

async function progon(zapis, nomer = 1) {
  const { fayl, scenario, problemy } = zapis;
  const imya = basename(fayl, '.json');
  if (problemy.length) {
    console.log(`  ! ${imya}: сценарий забракован валидатором`);
    for (const p of problemy) console.log(`      ${p}`);
    return { scenario: imya, doverie: true, checks: vseNeDoshli(scenario, 'сценарий не прошёл валидатор — не гонялся'), ne_ekran: scenario?.ne_ekran ?? [] };
  }
  if (zapis.ustarel) console.log(`  ! ${imya}: сценарий старше спеки — проверяем прошлые требования`);
  for (const z of zapis.zamechaniya) console.log(`      замечание: ${z}`);

  const drv = await otkryt({ host, medlenno: flag('medlenno'), locale: LANG });
  try {
    const vhod = await voyti(drv, { root, manifest });
    if (!vhod.ok) {
      console.log(`  ? ${imya}: вход не прошёл — ${vhod.prichina}`);
      return { scenario: imya, screen: scenario.screen, host, doverie: true, checks: vseNeDoshli(scenario, `вход не прошёл: ${vhod.prichina}`), ne_ekran: scenario.ne_ekran ?? [] };
    }
    const entry = scenario.entry ?? '/';
    await drv.idti(entry);
    if (!(await drv.zhdatUzly())) {
      console.log(`  ! ${imya}: экран не отдал ни одного узла — ослепли`);
      return { scenario: imya, doverie: true, oslepli: true, checks: vseNeDoshli(scenario, 'экран не отдал ни одного узла'), ne_ekran: scenario.ne_ekran ?? [] };
    }
    const uzkiy = await drv.zamerUzkogo();
    const otvetyZagruzki = drv.otvety.length;
    const checks = [];
    for (const item of scenario.plan) {
      let itog = await proverka(drv, scenario, item, nomer);
      if (itog.verdict !== PROSHLA) {
        // повтор с входа: разовая заминка — не крест; красный — два провала подряд
        await drv.idti(entry);
        await drv.zhdatUzly();
        const vtoroy = await proverka(drv, scenario, item, 2);
        itog = vtoroy.verdict === PROSHLA ? { ...vtoroy, nestabilno: true } : { ...vtoroy, reason: vtoroy.reason || itog.reason };
      }
      console.log(`  ${itog.verdict === PROSHLA ? '+' : itog.verdict === NE_PODTVERDILOS ? 'x' : '?'} ${item.n}. ${itog.title}${itog.reason ? ` — ${itog.reason}` : ''}`);
      for (const nah of itog.nahodki) console.log(`      находка: ${nah.vid}: ${nah.chto}`);
      checks.push(itog);
    }
    const nahodkiEkrana = sredaNahodki({
      overflow: uzkiy,
      responses: drv.otvety.slice(0, otvetyZagruzki),
      zagolovok: await drv.zagolovok(),
      perekrytiya: await drv.perekrytiya(),
      konsol: drv.konsol,
    });
    for (const nah of nahodkiEkrana) console.log(`  находка про экран: ${nah.vid}: ${nah.chto}`);
    return {
      scenario: imya, screen: scenario.screen, host, doverie: true, ustarel: zapis.ustarel, zamechaniya: zapis.zamechaniya,
      checks, nahodki_ekrana: nahodkiEkrana, sostoyaniya: await proveritSostoyaniya(drv, scenario, entry), ne_ekran: scenario.ne_ekran ?? [],
    };
  } finally {
    await drv.zakryt();
  }
}

async function lovushka() {
  const zapis = zagruzit(lovushkaFayl);
  console.log('Ловушка честности');
  if (zapis.problemy.length) {
    for (const p of zapis.problemy) console.log(`      ${p}`);
    return { chestno: false, prichina: 'ловушка не прошла свой же валидатор' };
  }
  const itog = await progon(zapis);
  const oshibki = itog.checks
    .map((c, i) => ({ c, dolzhna: zapis.scenario.plan[i]?.dolzhna ?? NE_PODTVERDILOS }))
    .filter(({ c, dolzhna }) => c.verdict !== dolzhna)
    .map(({ c, dolzhna }) => `пункт ${c.n}: ожидался исход «${dolzhna}», получен «${c.verdict}»`);
  if (oshibki.length) return { chestno: false, prichina: oshibki.join('; ') };
  console.log('  + ловушка сработала: оснастка видит экран и умеет говорить «нет»');
  return { chestno: true };
}

console.log(`\nПрогон QA: ${host}${local ? ' (локальный запуск)' : ''}`);
if (karta) console.log(`  карта продукта: ${karta.ekrany?.length ?? 0} экранов — цели нажатий сверяются с ней`);
console.log('');

const chestnost = await lovushka();
console.log('');
const nedoverie = join(runDir, 'nedoverie.json');
if (!chestnost.chestno) {
  console.log('ЛОВУШКА ПРОЙДЕНА — прогону нет веры.');
  console.log(`Причина: ${chestnost.prichina}`);
  console.log('Оснастка «подтвердила» невозможное: любой зелёный этого прогона ничего не значит. Судьи не вызываются, отчёт не собирается.');
  writeFileSync(nedoverie, `${JSON.stringify({ den, host, prichina: chestnost.prichina }, null, 2)}\n`);
  finish(1);
}
if (existsSync(nedoverie)) {
  rmSync(nedoverie);
  console.log('Недоверие прошлого прогона снято: ловушка сработала.\n');
}

let tolkoUpavshie = null;
if (flag('only-failed')) {
  tolkoUpavshie = new Set();
  for (const n of readdirSync(verdictsDir).filter((x) => x.endsWith('.json'))) {
    const v = JSON.parse(readFileSync(join(verdictsDir, n), 'utf8'));
    if (v.checks?.some((c) => c.verdict !== PROSHLA)) tolkoUpavshie.add(v.scenario);
  }
  console.log(`--only-failed: сценариев из прошлого прогона: ${tolkoUpavshie.size}`);
}

const povtorov = Number(opt('povtorov', 1)) || 1;
const commit = git(['rev-parse', '--short', 'HEAD'], root);
const itogi = [];
for (const fayl of obychnye) {
  const imya = basename(fayl, '.json');
  if (tolkoUpavshie && !tolkoUpavshie.has(imya)) continue;
  console.log(imya);
  let itog = null;
  for (let p = 1; p <= povtorov; p += 1) {
    if (povtorov > 1) console.log(`  повтор ${p} из ${povtorov}`);
    itog = await progon(zagruzit(fayl), p);
  }
  itog.commit = commit;
  itogi.push(itog);
  writeFileSync(join(verdictsDir, `${imya}.json`), `${JSON.stringify(itog, null, 2)}\n`);
  console.log('');
}

const vse = itogi.flatMap((i) => i.checks);
const skolko = (v) => vse.filter((c) => c.verdict === v).length;
const nahodok = vse.reduce((s, c) => s + (c.nahodki?.length ?? 0), 0) + itogi.reduce((s, i) => s + (i.nahodki_ekrana?.length ?? 0), 0);
console.log('=== ИТОГ ПРОГОНА ===');
console.log(`  прошло:            ${skolko(PROSHLA)}`);
console.log(`  не подтвердилось:  ${skolko(NE_PODTVERDILOS)}`);
console.log(`  не дошли:          ${skolko(NE_DOSHLI)}`);
console.log(`  побочных находок:  ${nahodok}`);
const ustarevshie = itogi.filter((i) => i.ustarel).map((i) => i.scenario);
if (ustarevshie.length) console.log(`  СЦЕНАРИИ СТАРШЕ СПЕКИ: ${ustarevshie.join(', ')} — «проверено» не пишется, пока не обновлены.`);
if (itogi.some((i) => i.sostoyaniya?.podderzhka === false)) console.log('  состояния: переключатель ?qa_state= не объявлен (qa.sostoyaniya) — остаются на человеке');
console.log(`\nВердикты: qa/runs/${den}/verdicts/   Снимки: qa/runs/${den}/shots/`);

const dolya = vse.length ? skolko(NE_DOSHLI) / vse.length : 0;
if (dolya > 1 / 3) {
  console.log(`«Не дошли» — ${Math.round(dolya * 100)}% пунктов. Проверка НЕ СОСТОЯЛАСЬ: разберись со сценариями и оснасткой.`);
  finish(1);
}
console.log('Дальше: node .harness/scripts/qa-report.mjs — отчёт по пунктам приёмки.');
finish(skolko(NE_PODTVERDILOS) ? 1 : 0);
