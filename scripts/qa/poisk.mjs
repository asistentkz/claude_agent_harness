// Поиск цели на экране: лестница сопоставлений от строгой к слабой.
//
// Зачем. Подпись в сценарии и подпись в дереве экрана расходятся мелочью:
// регистр, ё/е, неразрывный пробел, счётчик («Заявки 99+»), многоточие в усечённой
// ячейке, перенос строки. Без лестницы проверка уходит в «не дошли» на элементе,
// который на экране есть.
//
// Где ослаблять можно и где нельзя. Ослабленное сопоставление разрешено ТОЛЬКО для
// навигации — куда нажать, в какое поле вводить. Провал навигации даёт «не дошли»,
// то есть ослабление может лишь спасти пункт. Утверждения see/no_see ослаблять
// запрещено: там «почти совпало» превращается в ложный вердикт о продукте.
//
// Неоднозначность = не найдено. Если ослабленная ступень подходит к двум разным
// подписям, выбирать наугад нельзя: нажмём не туда и получим ложный крест на живом
// продукте. Такой исход честнее вернуть как «не нашёл».

// Пробельные самозванцы: неразрывный, узкий неразрывный, нулевой ширины.
const NEVIDIMKI = /[  ​‌‍﻿]/g;
const MARKER_DUBLYA = / ⟨\d+⟩$/;
const BEYDZH = /\s*\d+\+?\s*$/; // «Заявки 99+», «Чаты 3»
const HVOST = /[\s.,:;!?…\-–—]+$/; // усечённая ячейка «Период обуч…»

const MIN_VHOZHDENIYA = 4; // короче — слишком легко совпасть
const BLIZOST = 0.62; // порог похожести для подсказки «рядом было»

/**
 * Сопоставимая форма подписи: без регистра, невидимок, маркера дубля и хвостовых
 * знаков. Цифры в конце НЕ срезаются — см. bezBeydzha.
 */
export function normalizovat(s) {
  let t = String(s).normalize('NFKC').replace(NEVIDIMKI, ' ');
  t = t.replace(MARKER_DUBLYA, '').trim().toLowerCase().replace(/ё/g, 'е');
  t = t.replace(HVOST, '');
  return t.replace(/\s+/g, ' ').trim();
}

/**
 * Нормализованная форма без счётчика в конце: «заявки 99+» → «заявки».
 *
 * Применяется ТОЛЬКО к подписям экрана и ТОЛЬКО на ступени равенства. Асимметрия
 * обязательна: цифра в конце бывает и счётчиком («Чаты 3»), и частью названия
 * («Урок 2», «Шаг 5»). Отличить нельзя, поэтому у ЦЕЛИ цифру не срезаем никогда —
 * иначе «Урок 2» совпал бы с «Урок 5», робот нажал бы не тот элемент и выдал крест
 * на живом продукте.
 *
 * Цена асимметрии: если в сценарии счётчик записан старым значением, цель
 * не найдётся. Это честный промах с подсказкой «рядом: …» — несравнимо лучше
 * нажатия не туда.
 */
function bezBeydzha(n) {
  return n.replace(BEYDZH, '').trim();
}

/**
 * Подпись целиком и каждая её строка: многострочные подписи вроде «20\nЗадания»
 * в сценарии пишутся одной строкой «Задания».
 */
export function stroki(kluch) {
  const tselikom = String(kluch).replace(MARKER_DUBLYA, '').trim();
  const chasti = tselikom
    .split('\n')
    .map((p) => p.trim())
    .filter((p) => p && p !== tselikom);
  return [tselikom, ...chasti];
}

/**
 * Одна подпись из подошедших на ступени. Ноль — ничего.
 *
 * Спор решаем в пользу подписи, совпавшей целиком: рядом живут заголовок «Задания»
 * и вкладка со счётчиком «19\nЗадания», обе подходят под цель «задания», но метил
 * сценарий в ту, что совпала полностью. Спор двух РАЗНЫХ подписей неразрешим:
 * нажать наугад — ложный крест, поэтому честнее вернуть «не нашёл».
 */
function vybrat(tsel, podhodyat) {
  const unikalnye = [...new Set(podhodyat)];
  if (unikalnye.length <= 1) return unikalnye[0] ?? null;
  const nTsel = normalizovat(tsel);
  const tselikom = unikalnye.filter((k) => normalizovat(k) === nTsel);
  return tselikom.length === 1 ? tselikom[0] : null;
}

/**
 * Подпись экрана для цели сценария → { kluch, kak }.
 *
 * Ступени: точное совпадение → совпадение по строке подписи → равенство
 * нормализованных форм → цель внутри подписи → подпись внутри цели. Каждая
 * следующая слабее предыдущей, поэтому дальше идём, только если предыдущая
 * не дала ответа.
 */
export function nayti(tsel, kluchi) {
  const tsl = String(tsel);
  const keys = [...kluchi];

  if (keys.includes(tsl)) return { kluch: tsl, kak: 'точно' };

  const poStrokam = keys.filter((k) => stroki(k).includes(tsl));
  const odinPoStrokam = vybrat(tsl, poStrokam);
  if (odinPoStrokam) return { kluch: odinPoStrokam, kak: 'по строке подписи' };

  const nTsel = normalizovat(tsl);
  if (!nTsel) return { kluch: null, kak: 'пустая цель' };

  const normy = new Map(keys.map((k) => [k, stroki(k).map(normalizovat)]));

  // Равенство: сверх нормализованных форм пробуем их же без счётчика в конце —
  // но только здесь, см. bezBeydzha.
  const ravny = keys.filter((k) => {
    const formy = normy.get(k);
    return formy.includes(nTsel) || formy.map(bezBeydzha).includes(nTsel);
  });
  const odinRavny = vybrat(tsl, ravny);
  if (odinRavny) return { kluch: odinRavny, kak: 'без учёта регистра и лишних знаков' };

  if (nTsel.length >= MIN_VHOZHDENIYA) {
    const vnutri = keys.filter((k) => normy.get(k).some((f) => f.includes(nTsel)));
    const odinVnutri = vybrat(tsl, vnutri);
    if (odinVnutri) return { kluch: odinVnutri, kak: 'цель — часть подписи на экране' };

    const obratno = keys.filter((k) =>
      normy.get(k).some((f) => f.length >= MIN_VHOZHDENIYA && nTsel.includes(f)),
    );
    const odinObratno = vybrat(tsl, obratno);
    if (odinObratno) return { kluch: odinObratno, kak: 'подпись на экране — часть цели' };
  }

  return { kluch: null, kak: 'на экране нет' };
}

/**
 * Похожесть двух строк, 0..1, по формуле исходника: доля общего от суммы длин.
 *
 * Расстояние Левенштейна, нормированное длиной, здесь не годится: оно наказывает
 * за разницу длин и отбрасывает подсказку «Период» → «Период обуч…», а это как раз
 * тот случай, для которого подсказка и нужна.
 */
function pohozhest(a, b) {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;

  // длина наибольшей общей подпоследовательности
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    prev = cur;
  }
  return (2 * prev[b.length]) / (a.length + b.length);
}

/**
 * Ближайшие подписи экрана — для честной причины провала. Порог отсекает
 * случайные строки, длинные подписи режем: полная строка таблицы ни к чему.
 */
export function pohozhie(tsel, kluchi, skolko = 3) {
  const formy = new Map();
  for (const k of kluchi) {
    for (const s of stroki(k)) {
      const n = normalizovat(s);
      if (n && !formy.has(n)) formy.set(n, s);
    }
  }
  const nTsel = normalizovat(tsel);
  return [...formy.entries()]
    .map(([n, orig]) => ({ orig, r: pohozhest(nTsel, n) }))
    .filter((x) => x.r >= BLIZOST)
    .sort((a, b) => b.r - a.r)
    .slice(0, skolko)
    .map((x) => x.orig.slice(0, 40));
}

/** Причина провала одной фразой, с подсказкой «а что рядом было». */
export function pochemu(tsel, kluchi) {
  const ryadom = pohozhie(tsel, kluchi);
  if (!ryadom.length) return 'на экране нет такой подписи';
  return 'на экране нет такой подписи; рядом: ' + ryadom.map((r) => `«${r}»`).join(', ');
}
