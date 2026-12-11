// Набросок адаптера 0.4 по контракту v2: проверка вместимости, не поставляется.
// cmd — node с путём к скрипту пакета: npx и npm на Windows — обёртки .cmd, без оболочки не запускаются.
const parseNpmAudit = (out) => ({ network: !/ENOTFOUND|EAI_AGAIN/.test(out), findings: [] });
const bin = (pkg, file, args) => ({ cmd: 'node', args: [`node_modules/${pkg}/${file}`, ...args] });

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
    deps: [{ cmd: 'node', args: ['{npm-cli}', 'ci'] }],
    format: bin('prettier', 'bin/prettier.cjs', ['--check', '.']),
    lint: [bin('eslint', 'bin/eslint.js', ['.'])],
    types: bin('typescript', 'bin/tsc', ['--noEmit']),
    test: bin('vitest', 'vitest.mjs', ['run']),
    build: bin('vite', 'bin/vite.js', ['build']),
    audit: { cmd: 'node', args: ['{npm-cli}', 'audit', '--json'], network: true, parse: parseNpmAudit },
    e2e: bin('@playwright/test', 'cli.js', ['test']),
  },
  run: {
    dev: bin('vite', 'bin/vite.js', []),
    serve: ({ host, port }) => bin('vite', 'bin/vite.js', ['preview', '--host', host, '--port', String(port)]),
    health: { path: '/' },
    port: 5173,
  },
  permissions: ['Bash(node node_modules/vitest/vitest.mjs:*)'],
  doctor: [{ id: 'node', cmd: ['node', '--version'], min: '20', install: { windows: ['winget install --id OpenJS.NodeJS.LTS -e'], mac: ['brew install node'], linux: ['sudo apt-get install -y nodejs'] } }],
  gitignore: ['frontend/node_modules/', 'frontend/dist/'],
};
