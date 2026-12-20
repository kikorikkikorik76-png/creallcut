# creallcut — как устроено

Сервера нет. Всё выполняется на устройстве, а нейросети вызываются напрямую с телефона по вашему ключу.

```
frontend/
  index.html, css/, sw.js, manifest.webmanifest   PWA-оболочка
  js/schema.js        единая схема проекта (сцены, слои, аудио, субтитры) + анимации и тайминги
  js/store.js         состояние, undo/redo, автосохранение проекта (localStorage)
  js/preview.js       canvas-композитор и плеер (он же рисует кадры для экспорта)
  js/timeline.js, inspector.js, library.js, chat.js, settings.js, export.js, ui.js, app.js   интерфейс
  js/api.js           локальный «API» с прежним интерфейсом (медиатека, музыка, AI, субтитры)
  js/local/
    media.js          медиатека в IndexedDB, метаданные, превью, декодирование звука
    synth.js          синтез фоновой музыки (WAV) без внешних файлов
    exporter.js       экспорт MP4: кадры canvas → VideoEncoder (H.264) + микс звука (OfflineAudioContext) → AudioEncoder → mp4-muxer
    ai-providers.js   реестр провайдеров: Claude Messages API и OpenAI-совместимый адаптер (OpenAI, Gemini, DeepSeek, свой адрес); в APK запросы идут через нативный HTTP
    ai-tools.js       инструменты AI-монтажёра (правки проекта, кадры видео, лучшие моменты, музыка, Whisper, картинки)
    ai-agent.js       цикл агента: запрос → вызовы инструментов → правка проекта → ответ
  js/vendor/mp4-muxer.mjs   сборка MP4 (MIT)
android-app/          Capacitor-обёртка для APK; frontend копируется в www при сборке
scripts/              подстановка иконки в Android-проект
```

## Как работает AI-монтаж

1. В запрос к модели уходят: текущий проект (сжатая сводка), список файлов (id, имя, длительность) и упомянутые через `@` файлы.
2. Модель вызывает инструменты (`add_scene`, `update_layer`, `view_asset_frames`, `find_highlights`, `generate_music`, …). Каждый вызов правит рабочую копию проекта, которая проходит `normalizeProject()`; ошибки валидации возвращаются модели текстом, чтобы она исправилась.
3. По окончании проект заменяет текущий одной операцией (её можно отменить кнопкой «Отменить правку»), и запускается быстрый предпросмотр.

## Экспорт

`Player` из `preview.js` работает в покадровом режиме: для каждого кадра выставляет время, ждёт перемотки видео-элементов и рисует сцену на canvas. Кадр уходит в `VideoEncoder`, звук микшируется отдельно и кодируется в AAC (или Opus, если AAC на устройстве нет). `mp4-muxer` собирает файл в памяти.

## Хранение

Файлы — IndexedDB (`creallcut-media`), проекты и настройки — localStorage. Ключи нейросетей лежат только в localStorage устройства и уходят только на `api.anthropic.com` / `api.openai.com`.
