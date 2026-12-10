// Фасет серверных шаблонов Go (html/template) и статики. Команд нет — их выполняет адаптер бэкенда. stack-adapter.md §5.
export default {
  id: 'templates',
  kind: 'frontend',
  root: 'backend',
  detect: ['web/templates'],
  code: { ext: ['.html', '.css', '.js'], skip: ['web/static/vendor/**'] },
  // разметка проверяется через QA и сквозные тесты бэкенда: в парности фасет не участвует
  tests: { pairing: false, isTest: () => false, candidates: () => [], data: [] },
  lock: [],
  notCounted: ['web/static/vendor/**'],
  ui: { ext: ['.html'], pages: 'web/templates/**/*.html', styles: 'web/static/**/*.css' },
  l10n: { glob: 'web/locales/*.json' },
  permissions: [],
  doctor: [
    {
      id: 'chrome', cmd: ['chrome', '--version'], when: 'frontend',
      paths: {
        windows: ['%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe', '%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe', '%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe'],
        mac: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
        linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'],
      },
      install: {
        windows: ['winget install --id Google.Chrome -e'],
        mac: ['brew install --cask google-chrome'],
        linux: ['sudo apt-get install -y chromium'],
      },
      verify: { linux: 'сверить: имя пакета зависит от дистрибутива' },
      postInstall: 'Chrome ищется по известным путям; запуск без окна делает драйвер QA.',
    },
  ],
  gitignore: [],
};
