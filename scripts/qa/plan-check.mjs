// Валидатор сценария: ловит пустые проверки до прогона. Сценарий, не прошедший валидатор, не гоняется:
// проверка без утверждений даёт зелёный, ничего не доказав.

const YAKOR_MIN = 6;
const UVERENNOST = ['из спеки', 'домысел'];
// персональные данные в шагах: сценарий лежит в репозитории, история его не забывает
const PD = [
  { re: /\b\d{12}\b/, chto: 'похоже на номер документа (12 цифр)' },
  { re: /\+\d{10,14}\b/, chto: 'похоже на телефон' },
  { re: /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, chto: 'похоже на адрес почты' },
];
const METKA = /^#[a-z][a-z0-9_-]{2,}$/i;

/** Слабый якорь: короче предела или только цифры. */
export function slabyyYakor(text) {
  const t = String(text ?? '').trim();
  return t.length < YAKOR_MIN || /^[\d\s]+$/.test(t);
}

const yakorOk = (text) => METKA.test(String(text ?? '').trim()) || !slabyyYakor(text);

/** Неподставленные {ключи} в шагах. */
export function nerazreshennye(item) {
  const keys = new Set();
  for (const step of item.steps ?? []) {
    for (const v of Object.values(step)) {
      if (typeof v === 'string') for (const m of v.matchAll(/\{(\w+)\}/g)) keys.add(m[1]);
    }
  }
  return [...keys];
}

/**
 * Проблемы плана. У проверки есть see/wait и не все якоря слабые; no_see — только после первого see/wait;
 * после последнего vvod идёт see/wait (ввод доказан).
 */
export function proveritPlan(plan) {
  const out = [];
  for (const item of plan ?? []) {
    const n = item.n;
    const steps = item.steps ?? [];
    const yakorya = steps.filter((s) => 'see' in s || 'wait' in s).map((s) => s.see ?? s.wait);
    if (!yakorya.length) out.push(`проверка ${n}: нет ни одного see/wait`);
    else if (!yakorya.some(yakorOk)) out.push(`проверка ${n}: все якоря слабые (коротко или только цифры)`);
    const perv = steps.findIndex((s) => 'see' in s || 'wait' in s);
    for (const [i, s] of steps.entries()) {
      if (!('no_see' in s)) continue;
      if (perv === -1 || i < perv) {
        out.push(`проверка ${n}: no_see раньше первого see/wait (экран не подтверждён)`);
        break;
      }
      if (!yakorOk(s.no_see)) {
        out.push(`проверка ${n}: слабый текст в no_see «${s.no_see}»`);
        break;
      }
    }
    const posl = steps.reduce((acc, s, i) => ('vvod' in s ? i : acc), -1);
    if (posl !== -1) {
      const s = steps[posl];
      if (!String(s.vvod ?? '').trim() || !String(s.tekst ?? '').trim()) out.push(`проверка ${n}: у vvod пустое поле или текст`);
      else if (!steps.slice(posl + 1).some((x) => 'see' in x || 'wait' in x)) out.push(`проверка ${n}: после vvod нет see/wait (ввод не доказан)`);
    }
  }
  return out;
}

/** Структура сценария: обязательные поля, номера, уверенность, данные людей, план. */
export function proveritSenariy(scenario) {
  const out = [];
  for (const pole of ['screen', 'entry', 'plan']) {
    if (scenario?.[pole] === undefined) out.push(`нет обязательного поля «${pole}»`);
  }
  if (!Array.isArray(scenario?.plan)) return out;
  const nomera = new Set();
  for (const item of scenario.plan) {
    if (item.n === undefined) out.push('у проверки нет номера пункта (n)');
    else if (nomera.has(item.n)) out.push(`номер пункта ${item.n} встречается дважды`);
    else nomera.add(item.n);
    if (!String(item.title ?? '').trim()) out.push(`проверка ${item.n}: пустой заголовок`);
    if (!scenario.lovushka && !UVERENNOST.includes(item.uverennost)) {
      out.push(`проверка ${item.n}: уверенность «${item.uverennost ?? '—'}» не из списка (${UVERENNOST.join(' / ')})`);
    }
    if (item.uverennost === 'домысел' && !String(item.somnenie ?? '').trim()) out.push(`проверка ${item.n}: помечена «домысел», но не сказано, в чём сомнение`);
    const nr = nerazreshennye(item);
    if (nr.length) out.push(`проверка ${item.n}: неподставленные ключи {${nr.join('}, {')}}`);
    for (const step of item.steps ?? []) {
      for (const v of Object.values(step)) {
        if (typeof v !== 'string') continue;
        for (const p of PD) if (p.re.test(v)) out.push(`проверка ${item.n}: в шаге ${p.chto} — «${v}»`);
      }
    }
  }
  out.push(...proveritPlan(scenario.plan));
  return out;
}

function tseli(scenario) {
  const out = [];
  for (const item of scenario?.plan ?? []) {
    for (const step of item.steps ?? []) {
      for (const k of ['see', 'no_see', 'wait', 'tap', 'vvod']) {
        if (typeof step[k] === 'string') out.push({ n: item.n, tsel: step[k].trim() });
      }
    }
  }
  return out;
}

const NORM = (s) => String(s).normalize('NFKC').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();

/**
 * Цели вне спеки (бизнес-ТЗ и ТЗ дизайнера): признак, что сценарий писали по коду. Замечание, не запрет.
 * Метки в спеке пишутся без решётки: `screen_list`, `btn_save`.
 */
export function tseliVneSpeki(scenario, speka) {
  if (!speka) return [];
  const tekst = NORM(speka);
  const metkiSpeki = new Set((String(speka).match(/\b[a-z][a-z0-9]*_[a-z0-9_]+\b/g) ?? []).map((m) => m.toLowerCase()));
  const out = [];
  const skazano = new Set();
  for (const { n, tsel } of tseli(scenario)) {
    if (skazano.has(tsel)) continue;
    if (tsel.startsWith('#')) {
      if (!metkiSpeki.has(tsel.slice(1).toLowerCase())) {
        skazano.add(tsel);
        out.push(`проверка ${n}: метки «${tsel}» нет в спеке — либо её забыли объявить, либо цель взята из кода`);
      }
      continue;
    }
    const norm = NORM(tsel);
    if (norm.length < 6 || tekst.includes(norm)) continue;
    skazano.add(tsel);
    out.push(`проверка ${n}: текста «${tsel}» нет в спеке — сверь формулировку, робот ищет дословно`);
  }
  return out;
}

/** В ловушке осталась заготовка: «ЗАМЕНИ» в селекторах шагов plan (комментарии вроде _zachem не в счёт). */
export function zaglushkaVLovushke(scenario) {
  return (scenario?.plan ?? []).some((item) => (item?.steps ?? []).some((st) => ['wait', 'see', 'no_see', 'tap', 'vvod']
    .some((k) => typeof st?.[k] === 'string' && st[k].includes('ЗАМЕНИ'))));
}
