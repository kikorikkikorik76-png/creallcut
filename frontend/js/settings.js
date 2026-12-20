// creallcut — экран настроек: провайдер AI, ключи, модель, проверка. Сервер не нужен.
import { api, ensureModel } from './api.js';
import { settings, setSettings } from './store.js';
import { h, icon, mount, toast, toastError, ctlSelect, fld } from './ui.js';
import { PROVIDERS, PROVIDER_IDS } from './local/ai-providers.js';

export function mountSettingsScreen(root) {
  const aiStatus = h('div', { class: 'status-box' });
  const keyBox = h('div', { class: 'col gap' });
  const modelList = h('datalist', { id: 'model-list' });
  let modelInput = null;

  const statusLine = (ok, text, sub) => h('div', { class: `status ${ok === true ? 'ok' : ok === false ? 'err' : ''}` },
    icon(ok === true ? 'check' : ok === false ? 'alert' : 'more', 18), h('div', {}, h('div', {}, text), sub ? h('div', { class: 'muted small' }, sub) : null));

  const field = (type, key, placeholder) => {
    const i = h('input', { type, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder, value: settings[key] || '' });
    i.addEventListener('input', () => setSettings({ [key]: i.value.trim() }));
    return i;
  };

  const drawKeys = () => {
    const prov = settings.provider; const P = PROVIDERS[prov];
    modelInput = field('text', `${prov}Model`, 'Выберите из списка или впишите');
    modelInput.setAttribute('list', 'model-list');
    const linkHint = P.keyUrl
      ? h('span', {}, 'Хранится только на этом устройстве. Ключ можно получить здесь: ', h('a', { href: P.keyUrl, target: '_blank', rel: 'noopener' }, P.keyUrl.replace(/^https:\/\//, '')))
      : 'Хранится только на этом устройстве.';
    const notes = [];
    if (P.free) notes.push(h('div', { class: 'banner info' }, icon('check', 18), h('div', {}, h('b', {}, 'Бесплатно. '), 'У Gemini есть бесплатный лимит: получите ключ в Google AI Studio (нужен только аккаунт Google), вставьте сюда и выберите модель gemini-2.5-flash.')));
    if (prov === 'deepseek') notes.push(h('div', { class: 'banner info' }, icon('alert', 18), h('div', {}, 'DeepSeek не разрешает запросы напрямую из браузера — он работает в приложении (APK). Эта модель не видит изображения: монтаж идёт по именам файлов и вашим подсказкам.')));
    if (prov === 'custom') notes.push(h('div', { class: 'banner info' }, icon('alert', 18), h('div', {}, 'Подойдёт любой сервис с OpenAI-совместимым API: OpenRouter (есть бесплатные модели), Groq, Together и другие. Нужна модель с поддержкой вызова функций (tools).')));
    mount(keyBox,
      ...notes,
      prov === 'custom' ? fld('Адрес API', field('url', 'customUrl', 'https://openrouter.ai/api/v1'), 'Без /chat/completions на конце.') : null,
      fld(`API-ключ: ${P.label.split(' (')[0]}`, field('password', `${prov}Key`, P.keyHint), linkHint),
      fld('Модель', h('div', { class: 'row gap' }, modelInput, h('button', { class: 'btn ghost', onclick: loadModels, title: 'Загрузить список моделей' }, icon('refresh', 18))), 'Список загружается по вашему ключу. Можно вписать модель вручную.'),
      modelList,
      prov !== 'openai' ? fld('Ключ OpenAI (необязательно)', field('password', 'openaiKey', 'sk-…'), 'Нужен только для авто-субтитров (Whisper) и генерации картинок. Монтировать можно и без него.') : null);
  };

  const loadModels = async () => {
    try {
      const r = await api.models(settings.provider);
      mount(modelList, (r.models || []).map((m) => h('option', { value: m.id }, m.name || m.id)));
      const k = `${settings.provider}Model`;
      if (!settings[k] && r.models?.[0]) { setSettings({ [k]: r.models[0].id }); modelInput.value = r.models[0].id; }
      toast(r.warning ? `Показан стандартный список: ${r.warning}` : `Моделей: ${(r.models || []).length}`, { type: r.warning ? 'error' : 'ok' });
    } catch (e) { toastError(e); }
  };

  const testBtn = h('button', { class: 'btn primary', onclick: async () => {
    testBtn.disabled = true; mount(aiStatus, statusLine(null, 'Проверяю подключение к AI…'));
    try {
      const model = await ensureModel();
      if (modelInput) modelInput.value = model;
      const r = await api.test(settings.provider, model);
      mount(aiStatus, statusLine(!!r.ok, r.ok ? 'AI подключён' : 'AI не отвечает', r.message));
    } catch (e) { mount(aiStatus, statusLine(false, 'Не удалось проверить', e.message)); }
    testBtn.disabled = false;
  } }, icon('check', 18), ' Проверить подключение');

  const provSel = ctlSelect({
    label: 'Нейросеть', value: settings.provider,
    options: PROVIDER_IDS.map((id) => [id, PROVIDERS[id].label]),
    onChange: (v) => { setSettings({ provider: v }); drawKeys(); mount(aiStatus, ''); },
  });

  root.append(
    h('section', { class: 'card col gap' },
      h('h3', {}, 'AI-монтажёр'),
      h('div', { class: 'muted small' }, 'Без AI ручной монтаж работает полностью. Чат с AI включается, когда задан ключ. Нет денег на API? Возьмите Google Gemini: у него есть бесплатный лимит.'),
      provSel, keyBox, testBtn, aiStatus),
    h('section', { class: 'card col gap' },
      h('h3', {}, 'О приложении'),
      h('div', { class: 'muted small' }, 'creallcut — мобильная AI-видеомонтажная студия. Всё работает прямо на вашем устройстве: файлы, рендер и проекты хранятся здесь же. Ключи хранятся только в браузере этого устройства и отправляются только выбранной вами нейросети.')));
  drawKeys();
  return () => {};
}
