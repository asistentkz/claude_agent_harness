// Драйвер экрана над Playwright и установленным Chrome: читает подписи и метки data-qa, нажимает, вводит.
// Окно скрыто; для отладки — medlenno (видимое окно).
import { dep } from '../lib/deps.mjs';

const { chromium } = await dep('playwright-core');

// Ключ метки в чтении экрана: «#btn_send». Надёжнее подписи: не зависит от текста и языка.
const METKA = /^#[a-z][a-z0-9_-]{2,}$/i;
const INTERACTIVE = 'button, a[href], input, select, textarea';

// Функция, а не строка: строку Playwright вычислил бы как выражение и вернул саму функцию.
function chitatEkran() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const out = [];
  const KEY = '[data-qa], [aria-label], button, a, input, textarea, select, label';
  document.body?.querySelectorAll('*').forEach((e) => {
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(e.tagName)) return;
    const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!own && !e.matches(KEY)) return;
    const lbl = e.getAttribute('aria-label');
    const txt = (e.innerText || e.textContent || '').trim();
    const label = lbl || txt || e.value || e.getAttribute('placeholder') || '';
    const metka = e.getAttribute('data-qa') || '';
    if (!label && !metka) return;
    const r = e.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return;
    const st = getComputedStyle(e);
    if (st.visibility === 'hidden' || st.display === 'none') return;
    out.push({ label: String(label).slice(0, 80), metka, cx: ((r.left + r.width / 2) / W) * 100, cy: ((r.top + r.height / 2) / H) * 100 });
  });
  return out;
}

function perekrytiyaEkrana(sel) {
  const out = [];
  document.querySelectorAll(sel).forEach((e) => {
    const r = e.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > window.innerHeight) return;
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (top && top !== e && !e.contains(top) && !top.contains(e)) {
      out.push({ metka: e.getAttribute('data-qa') || e.tagName.toLowerCase(), poverh: top.getAttribute('data-qa') || top.tagName.toLowerCase() });
    }
  });
  return out.slice(0, 5);
}

export async function otkryt({ host, viewport = { width: 430, height: 900 }, medlenno = false, locale = 'ru' }) {
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: !medlenno });
  } catch (e) {
    throw new Error([
      'не удалось запустить Chrome — он нужен для QA через экран.',
      '  Windows: winget install --id Google.Chrome -e',
      '  macOS:   brew install --cask google-chrome',
      'Осмотр машины: node .harness/scripts/doctor.mjs',
      `подробность: ${String(e.message).split('\n')[0]}`,
    ].join('\n'));
  }
  const context = await browser.newContext({ viewport, locale });
  const page = await context.newPage();
  const otvety = [];
  const adresa = [];
  const konsol = [];
  page.on('response', (r) => otvety.push({ status: r.status(), url: r.url() }));
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) adresa.push(f.url());
  });
  page.on('console', (m) => {
    if (m.type() === 'error') konsol.push(m.text().slice(0, 200));
  });

  const url = (put) => new URL(put, host).toString();

  return {
    page,
    otvety,
    adresa,
    konsol,

    /** Переход; sostoyanie добавляет ?qa_state=… (переключатель состояний продукта, если он есть). */
    async idti(put, { sostoyanie, tekst } = {}) {
      let target = put;
      const add = (k, v) => { target += `${target.includes('?') ? '&' : '?'}${k}=${encodeURIComponent(v)}`; };
      if (sostoyanie) add('qa_state', sostoyanie);
      if (tekst) add('qa_text', tekst);
      await page.goto(url(target), { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.waitForLoadState('load', { timeout: 15_000 }).catch(() => {});
    },

    /** Ждать, пока на экране появятся узлы. 0 — мы ослепли, а не продукт пуст. */
    async zhdatUzly({ popytok = 12, pauza = 500, minimum = 1 } = {}) {
      for (let i = 0; i < popytok; i += 1) {
        const n = await page.evaluate(() => document.querySelectorAll('[data-qa], button, a, input, [aria-label], h1, h2, p').length).catch(() => 0);
        if (n >= minimum) return n;
        await page.waitForTimeout(pauza);
      }
      return 0;
    },

    /** { labels, coords, metki }: подписи, метки «#…» и точки нажатия в процентах окна. */
    async chitat() {
      let nodes;
      try {
        nodes = (await page.evaluate(chitatEkran)) ?? [];
      } catch (e) {
        throw new Error(`не удалось прочитать экран: ${String(e.message).split('\n')[0]}`);
      }
      const labels = [];
      const coords = {};
      const metki = [];
      const seen = new Map();
      for (const n of nodes) {
        const tochka = { x: n.cx, y: n.cy };
        const metka = String(n.metka ?? '').trim();
        if (metka && METKA.test(`#${metka}`)) {
          const k = `#${metka}`;
          if (!(k in coords)) coords[k] = tochka;
          if (!metki.includes(k)) metki.push(k);
        }
        const lbl = String(n.label ?? '').trim();
        if (!lbl) continue;
        labels.push(lbl);
        const bylo = seen.get(lbl) ?? 0;
        coords[bylo === 0 ? lbl : `${lbl} ⟨${bylo + 1}⟩`] = tochka;
        seen.set(lbl, bylo + 1);
      }
      return { labels, coords, metki };
    },

    async nazhat(tochka) {
      const size = page.viewportSize() ?? viewport;
      await page.mouse.click((tochka.x / 100) * size.width, (tochka.y / 100) * size.height);
      await page.waitForTimeout(400);
    },

    async vvesti(tochka, tekst) {
      await this.nazhat(tochka);
      await page.keyboard.type(String(tekst), { delay: 15 });
      await page.waitForTimeout(300);
    },

    /** Ввод по метке data-qa без чтения экрана: для входа. */
    async zapolnit(metka, tekst) {
      await page.fill(`[data-qa="${metka}"]`, String(tekst), { timeout: 5_000 });
    },

    async estMetka(metka) {
      return (await page.$(`[data-qa="${metka}"]`)) !== null;
    },

    async nazhatMetku(metka) {
      await page.click(`[data-qa="${metka}"]`, { timeout: 5_000 });
      await page.waitForLoadState('load', { timeout: 15_000 }).catch(() => {});
      await page.waitForTimeout(400);
    },

    async prokrutit(naSkolko = 400) {
      await page.mouse.wheel(0, naSkolko);
      await page.waitForTimeout(400);
    },

    async zamerUzkogo() {
      const bylo = page.viewportSize() ?? viewport;
      await page.setViewportSize({ width: 320, height: bylo.height });
      await page.waitForTimeout(400);
      const zamer = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })).catch(() => null);
      await page.setViewportSize(bylo);
      await page.waitForTimeout(200);
      return zamer;
    },

    async zagolovok() {
      return (await page.title().catch(() => '')).trim();
    },

    async perekrytiya() {
      return page.evaluate(perekrytiyaEkrana, INTERACTIVE).catch(() => []);
    },

    async snimok(put) {
      await page.screenshot({ path: put, fullPage: false }).catch(() => {});
    },

    async zakryt() {
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
    },
  };
}
