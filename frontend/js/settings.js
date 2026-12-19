// creallcut — экран настроек: сервер, токен, провайдер AI, ключи, модель, проверки.
import { api, checkServer, ensureModel } from './api.js';
import { settings, setSettings, state, aiConfigured } from './store.js';
import { h, icon, mount, toast, toastError, ctlSeg, fld } from './ui.js';

export function mountSettingsScreen(root) {
  const serverStatus = h('div', { class: 'status-box' });
  const aiStatus = h('div', { class: 'status-box' });
  const keyBox = h('div', { class: 'col gap' });
  const modelList = h('datalist', { id: 'model-list' });
  let modelInput = null;

  const statusLine = (ok, text, sub) => h('div', { class: `status ${ok === true ? 'ok' : ok === false ? 'err' : ''}` },
    icon(ok === true ? 'check' : ok === false ? 'alert' : 'more', 18), h('div', {}, h('div', {}, text), sub ? h('div', { class: 'muted small' }, sub) : null));

  const showHealth = () => {
    const hl = state.health; const st = state.serverStatus;
    if (st === 'ok' && hl) mount(serverStatus, statusLine(true, `Сервер подключён${hl.version ? ` (версия ${hl.version})` : ''}`,
      `FFmpeg: ${hl.ffmpeg ? 'есть' : 'не найден!'} · токен ${hl.authRequired ? 'нужен' : 'не нужен'} · ключи на сервере: Claude ${hl.serverKeys?.anthropic ? 'да' : 'нет'}, OpenAI ${hl.serverKeys?.openai ? 'да' : 'нет'}`));
    else if (st === 'auth') mount(serverStatus, statusLine(false, 'Нужен верный токен доступа', state.serverError));
    else if (st === 'down') mount(serverStatus, statusLine(false, 'Сервер недоступен', state.serverError));
    else mount(serverStatus, '');
  };

  const urlInp = h('input', { type: 'url', inputmode: 'url', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', placeholder: 'http://192.168.1.10:3000 (пусто = тот же адрес)', value: settings.serverUrl });
  urlInp.addEventListener('input', () => setSettings({ serverUrl: urlInp.value.trim() }));
  const tokInp = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Токен доступа (если задан на сервере)', value: settings.token });
  tokInp.addEventListener('input', () => setSettings({ token: tokInp.value.trim() }));
  const checkBtn = h('button', { class: 'btn primary', onclick: async () => {
    checkBtn.disabled = true; mount(serverStatus, statusLine(null, 'Проверяю…'));
    await checkServer(); showHealth(); checkBtn.disabled = false;
  } }, icon('refresh', 18), ' Проверить соединение');

  const drawKeys = () => {
    const prov = settings.provider;
    const keyInp = h('input', {
      type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
      placeholder: prov === 'claude' ? 'sk-ant-…' : 'sk-…', value: prov === 'claude' ? settings.claudeKey : settings.openaiKey,
    });
    keyInp.addEventListener('input', () => setSettings(prov === 'claude' ? { claudeKey: keyInp.value.trim() } : { openaiKey: keyInp.value.trim() }));
    modelInput = h('input', { type: 'text', list: 'model-list', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'Выберите из списка или впишите', value: prov === 'claude' ? settings.claudeModel : settings.openaiModel });
    modelInput.addEventListener('input', () => setSettings(prov === 'claude' ? { claudeModel: modelInput.value.trim() } : { openaiModel: modelInput.value.trim() }));
    const sk = state.health?.serverKeys || {};
    const serverHas = prov === 'claude' ? sk.anthropic : sk.openai;
    mount(keyBox,
      fld(prov === 'claude' ? 'API-ключ Anthropic (Claude)' : 'API-ключ OpenAI', keyInp,
        serverHas ? 'На сервере уже задан ключ — это поле можно оставить пустым.' : 'Хранится только на этом устройстве и уходит на ваш сервер вместе с запросом.'),
      fld('Модель', h('div', { class: 'row gap' }, modelInput, h('button', { class: 'btn ghost', onclick: loadModels, title: 'Загрузить список моделей' }, icon('refresh', 18))), 'Список загружается с сервера по вашему ключу.'),
      modelList,
      prov === 'claude' ? fld('Ключ OpenAI (необязательно)', openaiOnly(), 'Нужен для авто-субтитров (Whisper) и генерации картинок.') : null);
  };
  const openaiOnly = () => {
    const i = h('input', { type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'sk-…', value: settings.openaiKey });
    i.addEventListener('input', () => setSettings({ openaiKey: i.value.trim() }));
    return i;
  };
  const loadModels = async () => {
    try {
      const r = await api.models(settings.provider);
      mount(modelList, (r.models || []).map((m) => h('option', { value: m.id }, m.name || m.id)));
      if (!(settings.provider === 'claude' ? settings.claudeModel : settings.openaiModel) && r.models?.[0]) {
        setSettings(settings.provider === 'claude' ? { claudeModel: r.models[0].id } : { openaiModel: r.models[0].id });
        modelInput.value = r.models[0].id;
      }
      toast(`Моделей: ${(r.models || []).length}`, { type: 'ok' });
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

  const provSeg = ctlSeg({ label: 'Провайдер', value: settings.provider, options: [['claude', 'Claude'], ['openai', 'OpenAI']], onChange: (v) => { setSettings({ provider: v }); drawKeys(); mount(aiStatus, ''); } });

  root.append(
    h('section', { class: 'card col gap' },
      h('h3', {}, 'Сервер'),
      h('div', { class: 'muted small' }, 'Адрес бэкенда creallcut. Если интерфейс открыт с самого сервера — оставьте пустым.'),
      fld('Адрес сервера', urlInp), fld('Токен доступа', tokInp), checkBtn, serverStatus),
    h('section', { class: 'card col gap' },
      h('h3', {}, 'AI-монтажёр'),
      h('div', { class: 'muted small' }, 'Без AI ручной монтаж работает полностью. Чат с AI включается, когда задан ключ (здесь или на сервере).'),
      provSeg, keyBox, testBtn, aiStatus),
    h('section', { class: 'card col gap' },
      h('h3', {}, 'О приложении'),
      h('div', { class: 'muted small' }, 'creallcut — мобильная AI-видеомонтажная студия. Ключи и токен хранятся только в памяти браузера этого устройства и никогда не пишутся в логи.')));
  drawKeys(); showHealth();
  if (aiConfigured() && !(settings.provider === 'claude' ? settings.claudeModel : settings.openaiModel)) { /* модель подберётся при проверке/первом сообщении */ }
  return () => {};
}
