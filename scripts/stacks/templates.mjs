// Фасет серверных шаблонов: фабрика (раскладка бэкенда) → адаптер. Раскладку (где шаблоны, синтаксис, статика)
// объявляет адаптер бэкенда в facets.templates; общее здесь — Chrome для QA и отказ от парности. stack-adapter.md §1.

const chrome = {
  id: 'chrome', cmd: ['chrome', '--version'], when: 'frontend',
  paths: {
    windows: ['%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe', '%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe', '%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe'],
    mac: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
    linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'],
  },
  install: {
    windows: ['winget install --id Google.Chrome -e --source winget --accept-source-agreements --accept-package-agreements'],
    mac: ['brew install --cask google-chrome'],
    linux: ['sudo apt-get install -y chromium'],
  },
  verify: { linux: 'сверить: имя пакета зависит от дистрибутива' },
  postInstall: 'Chrome ищется по известным путям; запуск без окна делает драйвер QA.',
};

/** layout — backend.facets.templates; backend — адаптер бэкенда (root общий: команды выполняет он). */
export default function templates(layout, backend) {
  return {
    id: 'templates',
    kind: 'frontend',
    root: backend?.root ?? 'backend',
    detect: [...layout.detect],
    code: { ext: [...layout.code.ext], skip: [...layout.code.skip] },
    // разметка проверяется через QA и сквозные тесты бэкенда: в парности фасет не участвует
    tests: { pairing: false, isTest: () => false, candidates: () => [], data: [] },
    lock: [],
    notCounted: [...(layout.notCounted ?? [])],
    ui: { ...layout.ui },
    l10n: { ...layout.l10n },
    permissions: [],
    doctor: [chrome],
    gitignore: [],
  };
}
