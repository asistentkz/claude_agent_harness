# Журнал версий

## 0.1.0 — 2026-12-10

Первая версия харнесса. Журнал ведётся с неё; предыстория не переносится.

- Ядро: манифест `project.yaml` (`schema/project.schema.json`, `validate-manifest`), доска `00-status.md` с единственным писателем `status-mark`, единая проверка `ah-check` с шагами стека и общими шагами (секреты, парность тестов, размер изменения, правила, переводы, разметка, ссылки).
- Стек: бэкенд Go (адаптер `scripts/stacks/go.mjs`), `frontend: none | templates` (фасет `templates.mjs`). Python, PHP, Vite и фигма-поверхность — в контрактах, отклоняются валидацией с версией дорожной карты.
- Хуки: `ah-guard` (защищённые файлы, push в main, обход проверок), стоп-хуки `ah-stop-check`, `ah-stop-prostymi-slovami`, `ah-stop-ritorika`, `ah-post-edit-ui-lint`.
- Установщик `install.ps1` / `install.sh` → `scripts/install.mjs`, синхронизация в проект `sync-to-project`, осмотр `doctor`, `.env` только через `init-env`.
- QA через экран по меткам `data-qa`, ловушка честности, карта продукта, согласие робота с человеком.
- Трассировка происхождения файлов: `trace.json`, `TRACE.md`, `scripts/dev/trace-check.mjs`; проверка чистоты `scripts/dev/check-clean.mjs`.
- Происхождение: скрипты и процессы переработаны из предыдущего кита вайбкодера (0.17.1) и конвейера дизайна; имена и тексты заказчика вычищены (`docs/arch/names.md`).
