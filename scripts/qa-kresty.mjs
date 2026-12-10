#!/usr/bin/env node
// Кресты последнего прогона — вход для второго судьи (ah-qa-second-judge). Зелёные не пересуживаются.
//   node qa-kresty.mjs [--den ГГГГ-ММ-ДД] [--schet] [--if-applicable]
// Код: 0 — кресты есть, 1 — крестов нет (звать судью незачем).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { NE_PODTVERDILOS, flag, latestRun, qaProject } from './qa/context.mjs';

const { root } = await qaProject();
const { den, runDir } = latestRun(root);
if (existsSync(join(runDir, 'nedoverie.json'))) {
  console.error('Ловушка честности была пройдена — прогон недостоверен, судить нечего.');
  process.exit(1);
}

const vdir = join(runDir, 'verdicts');
const kresty = [];
for (const n of existsSync(vdir) ? readdirSync(vdir).filter((x) => x.endsWith('.json')) : []) {
  const v = JSON.parse(readFileSync(join(vdir, n), 'utf8'));
  for (const c of v.checks ?? []) {
    if (c.verdict !== NE_PODTVERDILOS) continue;
    kresty.push({ scenario: v.scenario, screen: v.screen ?? '', n: c.n, title: c.title ?? '', reason: c.reason ?? '', uverennost: c.uverennost ?? 'из спеки', somnenie: c.somnenie ?? '', shot: c.shot ?? '' });
  }
}

if (flag('schet')) {
  console.log(kresty.length);
  process.exit(kresty.length ? 0 : 1);
}
if (!kresty.length) {
  console.log(`Крестов в прогоне ${den} нет — второго судью звать незачем.`);
  process.exit(1);
}
console.log(`Кресты прогона ${den}: ${kresty.length}\n`);
for (const k of kresty) {
  console.log(`- сценарий ${k.scenario}, пункт ${k.n}: ${k.title}`);
  console.log(`  вердикт исполнителя: ${k.reason}`);
  console.log(`  уверенность сценария: ${k.uverennost}${k.somnenie ? ` (${k.somnenie})` : ''}`);
  console.log(`  снимок: qa/runs/${den}/${k.shot}\n`);
}
console.log(`Куда писать вердикты второго судьи: qa/runs/${den}/sud/vtoroy.json`);
console.log('Допустимые вердикты: «провал подтверждаю», «спорно», «осечка оснастки». Зелёный судья поставить не может.');
process.exit(0);
