#!/usr/bin/env node
// Отчёт QA из вердиктов последнего прогона — арифметика, а не суждение модели.
//   node qa-report.mjs [--den ГГГГ-ММ-ДД] [--verify] [--if-applicable]
// --verify ничего не пишет: проверяет годность к поставке (ловушка, доля «проверить нельзя» ≤ 1/3, текущий коммит).
// Колонку «Человек (5.5)» и раздел «Известные ограничения» пересборка не стирает.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { git } from './lib/git.mjs';
import { artifactPath } from './lib/artifacts.mjs';
import { NE_PODTVERDILOS, PROSHLA, flag, latestRun, projectPath, qaProject } from './qa/context.mjs';

const { root, manifest } = await qaProject();
const { den, runDir } = latestRun(root);
const reportRel = artifactPath('qa_report') ?? 'docs/50-qa-report.md';

if (existsSync(join(runDir, 'nedoverie.json'))) {
  const n = JSON.parse(readFileSync(join(runDir, 'nedoverie.json'), 'utf8'));
  console.error('ЛОВУШКА ПРОЙДЕНА — отчёт не собирается.');
  console.error(`Причина: ${n.prichina}`);
  console.error('Разберись с оснасткой и прогони заново: отчёту по недостоверному прогону нельзя верить.');
  process.exit(1);
}

const scenariiDir = dirname(projectPath(root, 'qa_plan', 'qa/scenarios/*.json'));
const vdir = join(runDir, 'verdicts');
const verdicts = (existsSync(vdir) ? readdirSync(vdir).filter((x) => x.endsWith('.json')) : [])
  .map((n) => JSON.parse(readFileSync(join(vdir, n), 'utf8')))
  .filter((v) => existsSync(join(scenariiDir, `${v.scenario}.json`)));
if (!verdicts.length) {
  console.error(`В прогоне ${den} нет вердиктов.`);
  process.exit(1);
}

const vse = verdicts.flatMap((v) => (v.checks ?? []).map((c) => ({ ...c, scenario: v.scenario, screen: v.screen })));
const proshlo = vse.filter((c) => c.verdict === PROSHLA);
const neProshlo = vse.filter((c) => c.verdict === NE_PODTVERDILOS);
const nelzya = vse.filter((c) => c.verdict !== PROSHLA && c.verdict !== NE_PODTVERDILOS);
const neEkran = verdicts.flatMap((v) => v.ne_ekran ?? []);
const nahodki = [
  ...vse.flatMap((c) => (c.nahodki ?? []).map((n) => ({ ...n, n: c.n, screen: c.screen, shot: c.shot }))),
  ...verdicts.flatMap((v) => (v.nahodki_ekrana ?? []).map((n) => ({ ...n, n: 'экран целиком', screen: v.screen, shot: null }))),
];
// ne_ekran тоже «проверить нельзя»: иначе правило трети обходится переносом пунктов в ne_ekran
const nelzyaVsego = nelzya.length + neEkran.length;
const vsegoPunktov = vse.length + neEkran.length;
const dolya = vsegoPunktov ? nelzyaVsego / vsegoPunktov : 0;
const perebor = dolya > 1 / 3;

const SUD_VERDIKTY = ['провал подтверждаю', 'спорно', 'осечка оснастки'];
const sud = new Map();
let sudBrak = 0;
const sudFayl = join(runDir, 'sud', 'vtoroy.json');
if (existsSync(sudFayl)) {
  try {
    for (const k of JSON.parse(readFileSync(sudFayl, 'utf8')).kresty ?? []) {
      if (SUD_VERDIKTY.includes(k.verdict)) sud.set(`${k.scenario}|${k.n}`, k);
      else sudBrak += 1;
    }
  } catch {
    sudBrak += 1;
  }
}
const sudPo = (c) => sud.get(`${c.scenario}|${c.n}`) ?? null;

const sostoyaniya = verdicts.flatMap((v) => (v.sostoyaniya?.proveryali ?? []).map((s) => ({ ...s, screen: v.screen ?? v.scenario })));
const sostoyaniyaNet = verdicts.some((v) => v.sostoyaniya?.podderzhka === false);
const kartaFayl = join(root, 'qa', 'karta.json');
const karta = existsSync(kartaFayl) ? JSON.parse(readFileSync(kartaFayl, 'utf8')) : null;
const ustarevshie = verdicts.filter((v) => v.ustarel).map((v) => v.scenario);
const zamechaniya = verdicts.flatMap((v) => (v.zamechaniya ?? []).map((z) => ({ scenario: v.scenario, chto: z })));
const commit = git(['rev-parse', '--short', 'HEAD'], root);
const svezhiy = verdicts.every((v) => !v.commit || v.commit === commit);

if (flag('verify')) {
  const problemy = [];
  if (perebor) problemy.push(`«проверить нельзя» — ${nelzyaVsego} из ${vsegoPunktov} (${Math.round(dolya * 100)}%), это больше трети`);
  if (!svezhiy) problemy.push(`прогон делался на другом коммите, текущий — ${commit}`);
  if (!vse.length) problemy.push('в прогоне нет ни одного результата');
  if (ustarevshie.length) problemy.push(`сценарии старше спеки: ${ustarevshie.join(', ')}`);
  if (problemy.length) {
    console.error('Отчёт к поставке не годится:');
    for (const p of problemy) console.error(`  · ${p}`);
    process.exit(1);
  }
  console.log(`Отчёт от ${den} годится к поставке: ловушка сработала, «проверить нельзя» ${nelzyaVsego} из ${vsegoPunktov}, коммит ${commit ?? 'неизвестен'}.`);
  process.exit(0);
}

const out = join(root, ...reportRel.split('/'));
const bylo = existsSync(out) ? readFileSync(out, 'utf8') : '';
const kolonkaCheloveka = new Map();
for (const s of bylo.split(/\r?\n/)) {
  const y = s.split('|');
  if (y.length >= 8 && /^\d+$/.test(y[1].trim()) && y[6].trim()) kolonkaCheloveka.set(y[1].trim(), y[6].trim());
}
const OGR = '## Известные ограничения';
const ogranicheniya = bylo.includes(OGR) ? bylo.slice(bylo.indexOf(OGR)).trimEnd() : null;

const shagSlovami = (st) => {
  if ('goto' in st) return `открыть ${st.goto}`;
  if ('wait' in st) return `дождаться «${st.wait}»`;
  if ('see' in st) return `увидеть «${st.see}»`;
  if ('no_see' in st) return `убедиться, что нет «${st.no_see}»`;
  if ('tap' in st) return `нажать «${st.tap}»`;
  if ('vvod' in st) return `ввести «${st.tekst}» в «${st.vvod}»`;
  if ('scroll' in st) return 'прокрутить';
  return null;
};
const rezultat = (c) => (c.verdict === PROSHLA ? (c.nestabilno ? 'прошло *(со второй попытки)*' : 'прошло') : c.verdict === NE_PODTVERDILOS ? '**не прошло**' : 'проверить нельзя');
const cell = (s) => String(s ?? '').replace(/\|/g, '/');

const L = [];
const p = (s = '') => L.push(s);
p(`# Отчёт QA: ${manifest?.name ?? manifest?.id ?? ''}`);
p();
p(`- **Дата:** ${den}`);
p(`- **Коммит:** ${commit ?? '—'}`);
p(`- **Где проверяли:** ${verdicts[0]?.host ?? '—'}`);
p();
p('## Матрица покрытия');
p();
p('Три результата, четвёртого нет. Колонку «Человек (5.5)» заполняет человек на приёмке по тем же номерам.');
p();
p('| # | Требование | Экран | Результат | Доказательство | Человек (5.5) |');
p('|---|---|---|---|---|---|');
for (const c of [...vse].sort((a, b) => (a.n ?? 0) - (b.n ?? 0))) {
  const dok = c.shot ? `\`qa/runs/${den}/${c.shot}\`` : "—";
  p(`| ${c.n} | ${cell(c.title)} | ${cell(c.screen ?? c.scenario)} | ${rezultat(c)} | ${dok} | ${kolonkaCheloveka.get(String(c.n)) ?? ''} |`);
}
p();
p(`Итого: прошло ${proshlo.length}, не прошло ${neProshlo.length}, проверить нельзя ${nelzyaVsego} (из них ${neEkran.length} не проверяются через экран вовсе).`);
p();
if (ustarevshie.length) {
  p(`> **Сценарии старше спеки:** ${ustarevshie.join(', ')}. Часть вердиктов может быть про прошлые требования — обнови сценарии и прогони заново.`);
  p();
}
if (neProshlo.length) {
  p('## Не прошло');
  p();
  for (const c of neProshlo) {
    p(`### ${c.n}. ${c.title ?? ''}`);
    p();
    p(`- **Получилось:** ${c.reason || '—'}`);
    const sv = sudPo(c);
    if (sv) p(`- **Второй судья:** ${sv.verdict}${sv.vidno ? ` — ${sv.vidno}` : ''}`);
    const sf = join(scenariiDir, `${c.scenario}.json`);
    const item = existsSync(sf) ? JSON.parse(readFileSync(sf, 'utf8')).plan?.find((i) => i.n === c.n) : null;
    const shagi = (item?.steps ?? []).map(shagSlovami).filter(Boolean);
    if (shagi.length) p(`- **Шаги повтора:** ${shagi.map((s, i) => `${i + 1}. ${s}`).join(' ')}`);
    if (c.shot) p(`- **Снимок:** \`qa/runs/${den}/${c.shot}\``);
    if (c.uverennost === 'домысел') p(`- **Осторожно:** пункт помечен «домысел» (${c.somnenie ?? 'без пояснения'}) — сначала проверь, верно ли его понял сценарий.`);
    p();
  }
}
p('## Проверить нельзя');
p();
if (nelzya.length || neEkran.length) {
  p('| # | Почему нельзя | Что нужно, чтобы стало можно |');
  p('|---|---|---|');
  for (const c of nelzya) p(`| ${c.n} | ${cell(c.reason || 'не дошли')} | поправить сценарий или оснастку |`);
  for (const e of neEkran) p(`| ${e.punkt ?? '—'} | ${cell(e.prichina ?? 'не проверяется через экран')} | ручная проверка на 5.5 |`);
} else p('Пусто — все пункты удалось проверить.');
p();
p(`Доля «проверить нельзя»: ${nelzyaVsego} из ${vsegoPunktov}.${perebor ? ' **Больше трети — проверка не состоялась**: обычно признак готовности в тех-задании непроверяем (возврат к 3.1).' : ''}`);
p();
p('## Побочные находки');
p();
p('То, о чём проверка не спрашивала. Вердикты пунктов от этого не меняются.');
p();
if (nahodki.length) {
  p('| Что нашли | Где | Снимок |');
  p('|---|---|---|');
  for (const n of nahodki) p(`| ${cell(`${n.vid}: ${n.chto}`)}${n.preduprezhdenie ? ' *(предупреждение)*' : ''} | ${cell(n.screen ?? '—')}, пункт ${n.n} | \`${n.shot ?? '—'}\` |`);
} else p('Пусто.');
p();
p('## Пересуд крестов');
p();
if (!neProshlo.length) p('Крестов нет — пересуживать нечего.');
else if (!sud.size) p('Пересуд не проводился: `node .harness/scripts/qa-kresty.mjs`, затем агент `ah-qa-second-judge`. До этого каждый крест неподтверждён.');
else {
  p('| # | Требование | Второй судья | Что видно на снимке |');
  p('|---|---|---|---|');
  for (const c of neProshlo) p(`| ${c.n} | ${cell(c.title)} | ${sudPo(c)?.verdict ?? '*не судился*'} | ${cell(sudPo(c)?.vidno ?? '—')} |`);
}
if (sudBrak) p(`\n> Записей пересуда с недопустимым вердиктом: ${sudBrak} — не учтены.`);
p();
p('## Состояния экрана');
p();
if (sostoyaniya.length) {
  p('| Состояние | Экран | Результат | Почему |');
  p('|---|---|---|---|');
  for (const s of sostoyaniya) p(`| ${s.chto} | ${cell(s.screen)} | ${s.itog} | ${cell(s.prichina || '—')} |`);
} else if (sostoyaniyaNet) p('Переключатель `?qa_state=` не объявлен (`qa.sostoyaniya` в project.yaml) — состояния проходит человек на демо.');
else p('Не проверялись.');
p();
if (karta) {
  p('## Продукт обещает лишнее');
  p();
  p(`Карта от ${karta.den}: экранов ${karta.ekrany?.length ?? 0}.`);
  p();
  if (karta.lishnee?.length) {
    p('| Что | Где |');
    p('|---|---|');
    for (const l of karta.lishnee.slice(0, 30)) p(`| ${l.vid} \`${l.chto}\` | ${cell(l.gde)} |`);
  } else p('Пусто: всё найденное описано в требованиях.');
  p();
}
if (zamechaniya.length) {
  p('## Замечания к сценариям');
  p();
  for (const z of zamechaniya) p(`- \`${z.scenario}\`: ${z.chto}`);
  p();
}
p('## Что проверяли');
p();
p('| Сценарий | Экран | Пунктов |');
p('|---|---|---|');
for (const v of verdicts) p(`| ${v.scenario} | ${cell(v.screen ?? '—')} | ${(v.checks ?? []).length} |`);
p();
p('Ловушка честности сработала до сценариев: оснастка видит экран и умеет говорить «нет».');
p();
p('## Где проверка слепа');
p();
p('| Что | Почему |');
p('|---|---|');
p('| нативные диалоги, перетаскивание | вне DOM |');
p('| точность до пикселя, звук | робот читает текст и метки |');
p('| скорость на слабых устройствах и медленной сети | замер на машине разработчика — не вердикт |');
p('| почта, платежи, внешние сервисы | экран их не показывает |');
p('| верность самих данных | робот видит экран, а не правду сервера |');
p();
if (ogranicheniya) p(ogranicheniya);
else {
  p(OGR);
  p();
  p('Единственный раздел, который дописывает человек: что выпускаем с недоделками и кто согласовал (шаг 5.5).');
  p();
  p('| Ограничение | Почему выпускаем так | Кто согласовал |');
  p('|---|---|---|');
  p('| | | |');
}
p();
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, L.join('\n'));

console.log(`Отчёт собран: ${reportRel}`);
console.log(`  прошло: ${proshlo.length} · не прошло: ${neProshlo.length} · проверить нельзя: ${nelzyaVsego} из ${vsegoPunktov}${perebor ? ' — больше трети!' : ''} · находок: ${nahodki.length}`);
if (neProshlo.length && !sud.size) console.log('Кресты не пересужены: node .harness/scripts/qa-kresty.mjs, затем ah-qa-second-judge.');
if (perebor) process.exit(1);
console.log('Дальше: человек проходит те же номера на демо и заполняет «Человек (5.5)»; согласие считает qa-tochnost (отметки ставит сам человек).');
process.exit(0);
