// Набросок адаптера 0.4 (stack-adapter.md §6.3): проверка вместимости контракта, не поставляется.
const parseNpmAudit = (out) => ({ network: !/ENOTFOUND|EAI_AGAIN/.test(out), findings: [] });

export default {
  id: 'vite', kind: 'frontend', root: 'frontend',
  detect: ['package.json', 'vite.config.ts'],
  code: { ext: ['.ts', '.tsx', '.vue', '.svelte'], skip: ['node_modules/**', 'dist/**'] },
  tests: {
    isTest: (f) => /\.(test|spec)\.[tj]sx?$/.test(f),
    candidates: (f) => [f.replace(/\.(tsx?|vue|svelte)$/, '.test.ts')],
    data: ['src/__fixtures__/'],
  },
  lock: ['package-lock.json'], notCounted: ['package-lock.json'],
  ui: { ext: ['.tsx', '.vue', '.svelte'], pages: 'src/pages/**/*' },
  l10n: { glob: 'src/locales/*.json' },
  steps: {
    format: { cmd: 'npx', args: ['prettier', '--check', '.'] },
    lint: [{ cmd: 'npx', args: ['eslint', '.'] }],
    types: { cmd: 'npx', args: ['tsc', '--noEmit'] },
    test: { cmd: 'npx', args: ['vitest', 'run'] },
    build: { cmd: 'npx', args: ['vite', 'build'] },
    audit: { cmd: 'npm', args: ['audit', '--json'], network: true, parse: parseNpmAudit },
  },
  run: { dev: { cmd: 'npm', args: ['run', 'dev'] }, health: { path: '/' }, port: 5173 },
  permissions: ['Bash(npx vitest:*)'],
  doctor: [{ id: 'node', cmd: ['node', '--version'], min: '20', install: { windows: ['winget install --id OpenJS.NodeJS.LTS -e'], mac: ['brew install node'], linux: ['sudo apt-get install -y nodejs'] } }],
  gitignore: ['frontend/node_modules/', 'frontend/dist/'],
};
