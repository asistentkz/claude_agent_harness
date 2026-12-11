// Проверка project.yaml: форма по schema/project.schema.json (E2) и перекрёстные правила (docs/arch/manifest.md §3).
import Ajv2020 from 'ajv/dist/2020.js';
import { evaluate } from './expr.mjs';
import { harnessFile, readJson } from './project.mjs';

let ctx = null;

function context() {
  if (ctx) return ctx;
  const schema = readJson(harnessFile('schema', 'project.schema.json'));
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  ajv.addKeyword('x-harness');
  ctx = {
    schema,
    x: schema['x-harness'],
    validate: ajv.compile(schema),
    catalog: readJson(harnessFile('schema', 'design-systems.json')),
    rules: readJson(harnessFile('schema', 'rules-index.json')).rules,
  };
  return ctx;
}

export const SUPPORTED_SCHEMA_VERSION = () => context().x.schema_version;

/** Номер шага → число для сравнения: '7.0' → 7.0, '5.3а' → 5.3. */
export function stepNumber(step) {
  const m = /^(\d+)(?:\.(\d+))?/.exec(String(step ?? ''));
  return m ? Number(m[1]) + Number(m[2] ?? 0) / 100 : null;
}

const atLeast = (phase, step) => phase != null && stepNumber(phase) >= stepNumber(step);

function fieldOf(err) {
  const path = err.instancePath.replace(/^\//, '').split('/').filter(Boolean).join('.');
  if (err.keyword === 'required') return path ? `${path}.${err.params.missingProperty}` : err.params.missingProperty;
  if (err.keyword === 'additionalProperties') return path ? `${path}.${err.params.additionalProperty}` : err.params.additionalProperty;
  return path || '(корень)';
}

function schemaMessage(err, field) {
  switch (err.keyword) {
    case 'required': return `Поле ${field}: обязательно — заполни его`;
    case 'additionalProperties': return `Поле ${field}: такого поля в манифесте нет — убери его или исправь имя`;
    case 'enum': return `Поле ${field}: ожидалось одно из: ${err.params.allowedValues.join(', ')}`;
    case 'const': return `Поле ${field}: ожидалось «${err.params.allowedValue}»`;
    case 'type': return `Поле ${field}: ожидался тип ${err.params.type}`;
    case 'pattern': return `Поле ${field}: значение не подходит по формату (${err.params.pattern})`;
    case 'minLength': return `Поле ${field}: слишком коротко — нужно не меньше ${err.params.limit} знаков`;
    case 'maxLength': return `Поле ${field}: слишком длинно — не больше ${err.params.limit} знаков`;
    case 'minItems': return `Поле ${field}: нужен хотя бы ${err.params.limit} элемент`;
    case 'uniqueItems': return `Поле ${field}: значения повторяются`;
    case 'minimum': return `Поле ${field}: значение меньше ${err.params.limit}`;
    default: return `Поле ${field}: ${err.message}`;
  }
}

/** Поля, которые живут только в project.yaml (критерий 14). */
export const SINGLE_SOURCE_FIELDS = ['languages', 'customer', 'acceptor'];
const SINGLE_SOURCE_RE = /^\s*[-*]*\s*\**\s*(languages|customer|acceptor)\s*\**\s*:/im;

/**
 * validateManifest(obj, { phase, profil }) → { ok, errors, warnings }.
 * phase — номер шага для правил E10, W4; profil — текст design/profil.md для E18; E19 — языки шаблонов (до 0.3).
 */
export function validateManifest(m, { phase = null, profil = null } = {}) {
  const { validate, x, catalog, rules } = context();
  const errors = [];
  const warnings = [];
  const E = (code, field, message) => errors.push({ code, field, message });
  const W = (code, field, message) => warnings.push({ code, field, message });

  if (!m || typeof m !== 'object' || Array.isArray(m)) {
    E('E1', 'harness', 'Это не проект харнесса: project.yaml пуст или не является набором полей');
    return { ok: false, errors, warnings };
  }

  if (m.harness !== 'agent-harness') {
    E('E1', 'harness', 'Это не проект харнесса: в project.yaml нужна строка «harness: agent-harness»');
  }

  if (Number.isInteger(m.schema_version) && m.schema_version > x.schema_version) {
    E('E2', 'schema_version', `Поле schema_version: манифест версии ${m.schema_version} новее харнесса (понимает ${x.schema_version}) — обнови харнесс (шаг 8.4)`);
  }

  if (!validate(m)) {
    const seen = new Set();
    for (const err of validate.errors) {
      if (err.instancePath === '/harness') continue;
      const field = fieldOf(err);
      if (seen.has(field)) continue;
      seen.add(field);
      E('E2', field, schemaMessage(err, field));
    }
  }

  const fe = m.frontend ?? {};
  const kind = fe.kind;
  const lang = m.backend?.language;
  const storage = m.storage?.type;
  const hosting = m.hosting?.kind;
  const roadmap = x.roadmap ?? {};

  if (m.auth === 'own-accounts' && storage === 'none') {
    E('E3', 'storage.type', 'Вход по логину требует базы: поставь storage.type: postgres или выбери другой auth');
  }

  if (kind && kind !== 'none') {
    const lack = [];
    if (!fe.ui_types) lack.push('frontend.ui_types');
    if (!fe.design_system) lack.push('frontend.design_system');
    if (!m.design?.surface) lack.push('design.surface');
    if (lack.length) E('E4', lack[0], `Для проекта с экраном нужны типы экранов, дизайн-система и поверхность — не хватает: ${lack.join(', ')}`);
  }
  if (kind === 'none') {
    const extra = ['ui_types', 'design_system', 'framework'].filter((k) => fe[k] !== undefined).map((k) => `frontend.${k}`);
    if (m.design !== undefined) extra.push('design');
    if (extra.length) E('E5', extra[0], `Экрана нет (frontend.kind: none) — убери поля дизайна: ${extra.join(', ')}`);
  }

  if (fe.design_system && typeof fe.design_system === 'object') {
    const { id, version } = fe.design_system;
    const ds = catalog[id];
    if (!ds || id.startsWith('$')) {
      E('E6', 'frontend.design_system.id', `Дизайн-системы «${id}» нет в каталоге schema/design-systems.json. Есть: ${Object.keys(catalog).filter((k) => !k.startsWith('$')).join(', ')}`);
    } else if (!ds.versions.includes(String(version))) {
      E('E6', 'frontend.design_system.version', `У дизайн-системы «${id}» нет версии «${version}» в каталоге. Есть: ${ds.versions.join(', ')}`);
    } else {
      if (kind && kind !== 'none' && !ds.kinds.includes(kind)) {
        E('E7', 'frontend.design_system.id', `Дизайн-система «${id}» не работает с frontend.kind: ${kind} (только ${ds.kinds.join(', ')})`);
      }
      if (kind === 'vite' && fe.framework && ds.frameworks && !ds.frameworks.includes(fe.framework)) {
        E('E7', 'frontend.framework', `Дизайн-система «${id}» не работает с ${fe.framework} (только ${ds.frameworks.join(', ')})`);
      }
      for (const u of Array.isArray(fe.ui_types) ? fe.ui_types : []) {
        if (!ds.ui_types.includes(u)) E('E7', 'frontend.ui_types', `Дизайн-система «${id}» не покрывает тип экрана «${u}» (покрывает: ${ds.ui_types.join(', ')})`);
      }
    }
  }

  const outOfScope = (field, value, list, map) => {
    if (value === undefined || list.includes(value)) return;
    const ver = map?.[value];
    E('E8', field, `Значение ${field}: ${value} появится в версии ${ver ?? 'позже'} (дорожная карта). Сейчас доступно: ${list.join(', ')}`);
  };
  outOfScope('backend.language', lang, x.supported.backends, roadmap.backends);
  outOfScope('frontend.kind', kind, x.supported.frontends, roadmap.frontends);
  outOfScope('design.surface', m.design?.surface, x.supported.surfaces, roadmap.surfaces);

  if (hosting === 'shared' && lang && lang !== 'php') {
    E('E9', 'hosting.kind', 'Общий хостинг тянет только PHP: выбери vps-ssh или другой хостинг');
  }

  const hostingWithServer = ['vps-ssh', 'paas', 'shared'].includes(hosting);
  if (hostingWithServer && atLeast(phase, '7.0') && !m.hosts?.prod) {
    E('E10', 'hosts.prod', 'Назови боевой адрес: hosts.prod (https) нужен с шага 7.0');
  }
  for (const k of ['test', 'prod']) {
    const h = m.hosts?.[k];
    if (typeof h === 'string' && !/^https:\/\//.test(h)) E('E11', `hosts.${k}`, `Адрес hosts.${k} должен начинаться с https://`);
  }

  if (storage && storage !== 'none') {
    if (!m.privacy || !m.storage?.country) {
      E('E12', m.privacy ? 'storage.country' : 'privacy', 'Хранишь данные — заполни приватность: блок privacy и storage.country');
    } else if (m.privacy.storage_country && m.privacy.storage_country !== m.storage.country) {
      E('E13', 'privacy.storage_country', `privacy.storage_country (${m.privacy.storage_country}) не совпадает с storage.country (${m.storage.country})`);
    }
  }

  if (fe.framework !== undefined && kind !== 'vite' && kind !== 'none') {
    E('E14', 'frontend.framework', 'frontend.framework задаётся только при kind: vite — убери его');
  }
  if (kind === 'vite' && !fe.framework) {
    E('E14', 'frontend.framework', 'Для kind: vite нужен frontend.framework: react, vue или svelte');
  }

  if (m.rules && typeof m.rules === 'object' && !Array.isArray(m.rules)) {
    for (const [id, decl] of Object.entries(m.rules)) {
      const rule = rules.find((r) => r.id === id);
      if (!rule) {
        E('E15', `rules.${id}`, `Правила «${id}» нет в schema/rules-index.json`);
        continue;
      }
      if (!evaluate(rule.applies_when, m)) {
        E('E15', `rules.${id}`, `Правило «${id}» к этому проекту не применимо (условие: ${rule.applies_when}) — убери ключ`);
        continue;
      }
      if (decl?.status === 'exempt' && !rule.exempt_allowed) {
        E('E15', `rules.${id}`, `Правило «${id}» нельзя пометить exempt`);
      } else if (decl?.status === 'exempt' && !String(decl.note ?? '').trim()) {
        E('E15', `rules.${id}`, `exempt у правила «${id}» требует note с объяснением`);
      }
    }
  }

  if (m.hosting?.acceptance === 'server' && ['local-demo', 'undecided'].includes(hosting)) {
    E('E16', 'hosting.acceptance', 'Принимать на сервере, которого нет: поставь acceptance: local-demo или выбери хостинг');
  }

  if (m.auth === 'own-accounts' && kind && kind !== 'none' && !m.qa?.login_path) {
    E('E17', 'qa.login_path', 'Для входа по логину с экраном нужен qa.login_path — путь страницы входа, например /login');
  }

  const langs = Array.isArray(m.languages) ? m.languages : [];
  if (kind === 'templates' && langs.length > 1) {
    E('E19', 'languages', `Несколько языков на экране (frontend.kind: templates) появятся в версии ${roadmap.translations?.templates ?? 'позже'} — поддержка переводов шаблонов. Сейчас экран на одном языке: оставь в languages один, основной (${langs[0]})`);
  }

  if (typeof profil === 'string' && SINGLE_SOURCE_RE.test(profil)) {
    const field = SINGLE_SOURCE_RE.exec(profil)[1].toLowerCase();
    E('E18', field, `Поле ${field} живёт только в project.yaml — убери его из design/profil.md`);
  }

  const acc = m.acceptor ?? {};
  const own = m.owner ?? {};
  if (acc.self === true) {
    W('W2', 'acceptor.self', 'Приёмщик = автор: шаг 5.6 будет пропущен, согласие с роботом не проверено');
  } else if ((acc.name && acc.name === own.name) || (acc.contact && acc.contact === own.contact)) {
    W('W1', 'acceptor', 'Приёмщик совпадает с автором: поставь acceptor.self: true, чтобы это было видно в отчёте');
  }
  if (hosting === 'paas' || hosting === 'shared') {
    W('W3', 'hosting.kind', `Ограничения хостинга ${hosting} описываются в версии 0.3 (guides/hosting.md)`);
  }
  if (hosting === 'undecided' && atLeast(phase, '6.2')) {
    W('W4', 'hosting.kind', 'Хостинг всё ещё не выбран, а поставка уже на шаге 6.2');
  }
  if (m.scope === 'produkt' && !own.backup) {
    W('W5', 'owner.backup', 'Для продукта нужен второй человек: заполни owner.backup');
  }
  if (m.privacy?.children_data === true) {
    W('W6', 'privacy.children_data', 'Собираются данные детей: нужна отдельная проверка согласий');
  }
  if (m.kit === 'mvp' && m.scope === 'produkt') {
    W('W7', 'kit', 'Набор mvp для целого продукта: проверь, что пропуски шагов осознанны');
  }

  return { ok: errors.length === 0, errors, warnings };
}
