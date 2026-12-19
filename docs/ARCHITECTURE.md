# creallcut — архитектура и контракт API

Монорепозиторий:

```
frontend/   статический редактор (vanilla ES modules, без сборки) — GitHub Pages / раздаётся бэкендом / внутри APK
backend/    Node.js 20+ (Express) + FFmpeg: загрузки, рендер, AI-монтажёр, музыка, субтитры
android/    Capacitor-обёртка (APK) — грузит frontend из assets, сервер задаётся в настройках
```

Единая схема проекта — `frontend/js/schema.js` (её импортирует и бэкенд). Любые изменения проекта
(ручные и от AI) обязаны проходить через `normalizeProject()`.

## Базовые правила клиента

* `serverUrl` — адрес бэкенда из настроек (пусто = тот же origin). `token` — опциональный токен доступа.
* Токен: заголовок `X-Access-Token: <token>`; для `<video src>`/`<img src>`/`<audio src>` — query `?token=<token>`.
* Ключи AI (`claudeKey`, `openaiKey`) хранятся ТОЛЬКО в localStorage устройства, уходят на бэкенд в теле запроса
  (`apiKey`, `openaiKey`) и там не сохраняются. Если на сервере заданы переменные окружения — ключ в запросе не нужен.
* Все ответы JSON; ошибки: HTTP 4xx/5xx и `{ "error": "текст по-русски" }`.
* Медиа-URL в ассетах относительные (`/files/abc.mp4`) → клиент добавляет `serverUrl` и `?token=`.

## REST API

### GET /api/health
`{ ok:true, version, ffmpeg:true, authRequired:boolean, serverKeys:{anthropic:boolean, openai:boolean} }`
(доступен без токена, чтобы клиент мог понять, нужен ли токен).

### Медиатека
* `GET /api/assets` → `{ assets: Asset[] }`
* `POST /api/assets` multipart, поле `files` (несколько) → `{ assets: Asset[] }`
* `GET /api/assets/:id` → `Asset`
* `DELETE /api/assets/:id` → `{ ok:true }`

```
Asset = {
  id, name, kind: 'video'|'image'|'audio',
  url, thumbUrl|null, proxyUrl|null,
  proxyStatus: 'none'|'pending'|'ready'|'error',   // лёгкая копия видео (≤540p) для плавного предпросмотра
  duration (сек, 0 для изображений), width, height, hasAudio, size, createdAt
}
```
Пока `proxyStatus==='pending'`, клиент опрашивает `GET /api/assets/:id` раз в 3 с.
Для предпросмотра использовать `proxyUrl || url`.

### Рендер
* `POST /api/render` `{ project, quality: 'preview'|'final' }` → `{ jobId }`
  (`preview` — 480p, быстрый; `final` — размер из проекта, H.264+AAC MP4)
* `GET /api/jobs/:id` → `{ id, status:'queued'|'running'|'done'|'error'|'canceled', progress:0..1, stage, url|null, error|null, quality, durationSec }`
* `POST /api/jobs/:id/cancel` → `{ ok:true }`
* Готовый файл: `GET {url}` (`/renders/<file>.mp4`), для скачивания добавить `?download=1`.

### Субтитры
* `POST /api/transcribe` `{ assetId, openaiKey? , language? }` → `{ cues:[{start,end,text}] }`
  (Whisper через OpenAI; start/end — секунды ВНУТРИ ассета. Клиент сам сдвигает на таймлайн проекта, если нужно.)

### Музыка / фоны
* `POST /api/music` `{ style:'chill'|'epic'|'retro'|'upbeat'|'dark'|'happy', duration:сек, bpm? }` → `Asset` (kind=audio, синтезируется на сервере)
* `POST /api/ai/image` `{ prompt, openaiKey?, apiKey? }` → `Asset` (kind=image; только OpenAI Images)

### AI
* `POST /api/ai/models` `{ provider:'claude'|'openai', apiKey? }` → `{ models:[{id,name}] }`
* `POST /api/ai/test` `{ provider, model, apiKey? }` → `{ ok:boolean, message }`
* `POST /api/ai/chat` →  `{ chatId }`
  ```
  {
    provider:'claude'|'openai', model, apiKey?, openaiKey?,
    project: Project,                       // текущее состояние
    messages: [{ role:'user'|'assistant', content:string }],   // история чата (последнее — запрос пользователя)
    mentions: [assetId]                     // файлы, упомянутые через @ в последнем сообщении
  }
  ```
  В тексте сообщений упоминания пишутся как `@[имя файла]`.
* `GET /api/ai/chat/:chatId?since=N` → 
  ```
  { status:'running'|'done'|'error', events:[{i, type:'tool'|'info', text}]  // только события с i >= since
    reply: string|null, project: Project|null, error: string|null }
  ```
  Клиент опрашивает раз в ~1 с, показывает `events` как «живой» прогресс («Создаю сцену 3…»). По `done` — применить
  `project` (положить предыдущее состояние в undo-стек) и показать `reply`. После этого автоматически запросить
  рендер `preview`.
* `POST /api/ai/chat/:chatId/cancel` → `{ ok:true }`

## Что обязан уметь frontend

Тёмная тема, фиолетово-голубые акценты, **mobile-first** (телефон — основной экран; на десктопе — многоколоночный).

1. **Главный экран**: «Создать проект» (название + формат 16:9/9:16/1:1/4:5), «Недавние проекты» (localStorage),
   «Медиатека» (список/сетка всех ассетов сервера, загрузка, удаление), «Настройки AI» и настройки сервера.
2. **Рабочее пространство** (вкладки на телефоне: Предпросмотр / Чат / Материалы / Таймлайн / Правка):
   * большое окно предпросмотра — canvas-композитор, рисует сцену по `schema.js` (фон, слои, текст, анимации
     через `layerAnimState`, переходы между сценами хотя бы кроссфейдом), плеер: play/pause, перемотка,
     время; видео-слои берут `proxyUrl || url`; музыку играет через `<audio>`;
   * кнопка «Показать готовый результат» — рендер `preview` на сервере и воспроизведение mp4 (с прогрессом);
   * чат с AI-монтажёром: ввод, кнопка 📎 (загрузка файлов прямо из чата), `@`-упоминание файлов (выбор из
     списка материалов проекта, вставка `@[имя]`), живой прогресс, кнопка «Отмена», «Отменить правку» (undo);
   * список материалов проекта (+ добавить из медиатеки/загрузить, превью, длительность);
   * таймлайн: ряд сцен (ширина ∝ длительность), дорожки слоёв выбранной сцены, дорожка(и) музыки, дорожка
     субтитров; выбор, перетаскивание/изменение длительности (touch-friendly), разрезать слой (split), дублировать,
     удалить, переставить сцены; зум;
   * **ручное редактирование без AI**: добавить сцену, добавить видео/изображение/текст/фигуру, инспектор свойств
     слоя (позиция/размер, время, обрезка `in`, скорость, громкость, прозрачность, анимации, шрифт/цвет/обводка),
     настройки сцены (длительность, фон/тема, переход+длительность, эффекты), эффекты проекта, аудио-дорожки
     (громкость, fade, старт), субтитры (ручной ввод + «Авто-субтитры» через `/api/transcribe`), генерация музыки
     (`/api/music`), undo/redo;
   * экспорт: рендер `final` с прогрессом, затем «Скачать MP4» / «Поделиться» (Web Share API, если есть).
3. **Настройки**: адрес сервера + токен + «Проверить соединение» (`/api/health`); провайдер Claude/OpenAI,
   поле API-ключа (type=password), выбор модели (список из `/api/ai/models` + ручной ввод), «Проверить
   подключение» (`/api/ai/test`); отдельный OpenAI-ключ для Whisper/картинок. Если AI не настроен — вкладка чата
   показывает подсказку, а ручной редактор работает полностью.
4. Автосохранение проекта в localStorage (debounce), undo/redo (≥ 50 шагов), восстановление последнего проекта.
5. Всё на русском. Никаких внешних CDN (только локальные файлы), работает офлайн как PWA-оболочка
   (минимальный `sw.js` + `manifest.webmanifest`; иконки `frontend/assets/icon-192.png`, `icon-512.png` (уже лежат в репозитории)
   сгенерированы из PNG владельца).

## Что делает backend

См. `backend/README` и `README.md`: загрузка + ffprobe + превью/прокси, рендер сцен через `filter_complex`,
склейка xfade/acrossfade, эффекты, субтитры (drawtext), музыка, AI-агент с инструментами
(`get_project`, `view_asset_frames`, `find_highlights`, `add_scene`, `update_scene`, `add_layer`, …).
