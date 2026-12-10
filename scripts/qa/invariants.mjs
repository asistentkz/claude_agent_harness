// Инварианты экрана: находки, о которых сценарий не спрашивал. Только то, чего в исправном продукте не бывает никогда:
// цена ложной находки — потерянное доверие к разделу. Вердикт пункта от них не меняется.

const SBOY = [
  'что-то пошло не так', 'что то пошло не так', 'произошла ошибка', 'ошибка сервера', 'сервер недоступен',
  'неизвестная ошибка', 'internal server error', 'server error', 'bad gateway', 'service unavailable',
  'gateway timeout', 'something went wrong',
];

const KOD = ['[object object]', 'stack trace', 'stacktrace', 'traceback', 'panic:', 'goroutine ', 'nullpointer', 'undefined', '%!s(', '%!d(', '{{.', '<no value>'];
// отдельными словами: «null» внутри слова — не находка
const KOD_TOKENY = ['null', 'nan', 'nil'];
// сырой ключ перевода целой подписью: «form.login.title»
const KLUCH_PEREVODA = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+){2,}$/;
// экран входа посреди проверки = сессию выбросило; опознаётся меткой, а не текстом
const SESSIYA_METKI = ['#screen_login'];

const tokeny = (text) => new Set(text.toLowerCase().match(/[\p{L}0-9$]+/gu) ?? []);

/** Тексты, которые проверка ждёт сама: их находкой не считаем. */
export function tekstyShagov(item) {
  const out = new Set();
  for (const step of item.steps ?? []) {
    for (const v of Object.values(step)) if (typeof v === 'string') out.add(v.toLowerCase());
  }
  return out;
}

/** Находки по содержимому экрана: [{ vid, chto }]. Пустое чтение — осечка оснастки, молчим. */
export function narusheniya(podpisi, { ozhidaemoe = [], metki = [] } = {}) {
  if (!podpisi?.length) return [];
  const zhdali = [...ozhidaemoe].map((t) => String(t).toLowerCase());
  const ozhidali = (f) => zhdali.some((t) => t.includes(f));
  const ekran = podpisi.map(String).join(' \n ').toLowerCase();
  const slova = tokeny(ekran);
  const out = [];
  const sboy = SBOY.find((m) => ekran.includes(m) && !ozhidali(m));
  if (sboy) out.push({ vid: 'сбой', chto: `на экране «${sboy}»` });
  const kod = KOD.find((m) => ekran.includes(m) && !ozhidali(m));
  const token = KOD_TOKENY.find((t) => slova.has(t) && !ozhidali(t));
  if (kod) out.push({ vid: 'код в интерфейсе', chto: `на экране «${kod.trim()}»` });
  else if (token) out.push({ vid: 'код в интерфейсе', chto: `на экране слово «${token}»` });
  const kluch = podpisi.map((p) => String(p).trim()).find((p) => KLUCH_PEREVODA.test(p) && !ozhidali(p.toLowerCase()));
  if (kluch) out.push({ vid: 'перевод', chto: `сырой ключ перевода «${kluch}»` });
  const vhod = SESSIYA_METKI.find((m) => metki.includes(m));
  if (vhod) out.push({ vid: 'сессия', chto: `посреди проверки виден экран ${vhod}` });
  return out;
}

const put = (u) => {
  try {
    return new URL(u).pathname;
  } catch {
    return String(u).split('?')[0];
  }
};

/**
 * Находки об окружении: ответы 5xx, горизонтальная прокрутка на 320, токен в адресе, пустой заголовок,
 * перекрытые кнопки; ошибки консоли — предупреждение (vid «консоль»).
 */
export function sredaNahodki({ responses = [], overflow = null, urls = [], zagolovok = null, perekrytiya = [], konsol = [] } = {}) {
  const out = [];
  const s5 = responses.find((r) => r.status >= 500);
  if (s5) out.push({ vid: 'ответ сервера', chto: `${s5.status} на ${put(s5.url)}` });
  if (overflow && overflow.scrollWidth > overflow.innerWidth) {
    out.push({ vid: 'вёрстка', chto: `при ширине 320 появляется горизонтальная прокрутка (${overflow.scrollWidth}px)` });
  }
  const sTokenom = urls.find((u) => /[?&](token|access_token|jwt|id_token|session)=/i.test(u));
  if (sTokenom) out.push({ vid: 'секрет', chto: `токен в адресе страницы: ${put(sTokenom)}` });
  if (zagolovok !== null && !zagolovok) out.push({ vid: 'вёрстка', chto: 'у страницы пустой заголовок (title)' });
  if (perekrytiya.length) out.push({ vid: 'вёрстка', chto: `кнопка ${perekrytiya[0].metka} перекрыта элементом ${perekrytiya[0].poverh}` });
  if (konsol.length) out.push({ vid: 'консоль', chto: `ошибки в консоли (${konsol.length}): ${konsol[0]}`, preduprezhdenie: true });
  return out;
}

export const strokoy = (nahodki) => nahodki.map((n) => `${n.vid}: ${n.chto}`).join('; ');
