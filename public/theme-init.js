/* 芝士星球 · 全站界面主题
 * 这个脚本必须在 <head> 中同步加载：在页面首次绘制前读取本地主题并写入 CSS 变量，
 * 避免打开页面时先闪一下默认样式再变成已保存的主题。
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'cheese_site_theme';
  var DEFAULT_ID = 'ocean';

  var THEMES = [
    {
      id: 'ocean',
      name: '深海蓝',
      desc: '经典站内配色',
      themeColor: '#0b1220',
      swatch: 'linear-gradient(135deg, #1e3a8a 0%, #3b82f6 48%, #0b1220 100%)',
      bg: 'radial-gradient(900px 520px at 84% 108%, rgba(37,99,235,0.24), transparent 62%), radial-gradient(1200px 600px at 50% -10%, #1e3a8a 0%, #0b1220 60%)',
      surfaceRgb: '11, 18, 32',
      accentGrad: 'linear-gradient(135deg, #2563eb, #1d4ed8)',
      accentGradSoft: 'linear-gradient(145deg, #3b82f6, #1d4ed8)',
      accentGradDeep: 'linear-gradient(135deg, #1e3a8a, #0f172a)',
      accentSolid: '#2563eb',
      accentDeep: '#1d4ed8',
      accentBright: '#3b82f6',
      accentLight: '#60a5fa',
      accentMid: '#93c5fd',
      accentPale: '#bfdbfe',
      accentSoft: '#dbeafe',
      accentRgb: '37, 99, 235',
      accentLightRgb: '96, 165, 250',
      accentBrightRgb: '59, 130, 246'
    },
    {
      id: 'cheese',
      name: '芝士暖阳',
      desc: '暖金色星球',
      themeColor: '#171008',
      swatch: 'linear-gradient(135deg, #7c3f0a 0%, #f4b63f 48%, #171008 100%)',
      bg: 'radial-gradient(900px 520px at 84% 108%, rgba(245,158,11,0.18), transparent 62%), radial-gradient(1200px 600px at 50% -10%, #7c3f0a 0%, #171008 62%)',
      surfaceRgb: '23, 16, 8',
      accentGrad: 'linear-gradient(135deg, #d97706, #9a3412)',
      accentGradSoft: 'linear-gradient(145deg, #f59e0b, #b45309)',
      accentGradDeep: 'linear-gradient(135deg, #92400e, #1c1208)',
      accentSolid: '#d97706',
      accentDeep: '#9a3412',
      accentBright: '#f59e0b',
      accentLight: '#fbbf24',
      accentMid: '#fcd34d',
      accentPale: '#fde68a',
      accentSoft: '#fef3c7',
      accentRgb: '217, 119, 6',
      accentLightRgb: '251, 191, 36',
      accentBrightRgb: '245, 158, 11'
    },
    {
      id: 'aurora',
      name: '极光森林',
      desc: '清新森绿夜色',
      themeColor: '#06181a',
      swatch: 'linear-gradient(135deg, #0f5d57 0%, #2dd4bf 48%, #06181a 100%)',
      bg: 'radial-gradient(900px 520px at 84% 108%, rgba(45,212,191,0.16), transparent 62%), radial-gradient(1200px 600px at 50% -10%, #0f5d57 0%, #06181a 62%)',
      surfaceRgb: '6, 24, 24',
      accentGrad: 'linear-gradient(135deg, #0d9488, #047857)',
      accentGradSoft: 'linear-gradient(145deg, #14b8a6, #0f766e)',
      accentGradDeep: 'linear-gradient(135deg, #115e59, #06181a)',
      accentSolid: '#0d9488',
      accentDeep: '#047857',
      accentBright: '#14b8a6',
      accentLight: '#2dd4bf',
      accentMid: '#5eead4',
      accentPale: '#99f6e4',
      accentSoft: '#ccfbf1',
      accentRgb: '13, 148, 136',
      accentLightRgb: '45, 212, 191',
      accentBrightRgb: '20, 184, 166'
    },
    {
      id: 'violet',
      name: '星云紫',
      desc: '梦幻紫调',
      themeColor: '#100a26',
      swatch: 'linear-gradient(135deg, #4c1d95 0%, #a78bfa 48%, #100a26 100%)',
      bg: 'radial-gradient(900px 520px at 84% 108%, rgba(167,139,250,0.2), transparent 62%), radial-gradient(1200px 600px at 50% -10%, #4c1d95 0%, #100a26 62%)',
      surfaceRgb: '16, 10, 38',
      accentGrad: 'linear-gradient(135deg, #8b5cf6, #6d28d9)',
      accentGradSoft: 'linear-gradient(145deg, #a78bfa, #7c3aed)',
      accentGradDeep: 'linear-gradient(135deg, #5b21b6, #100a26)',
      accentSolid: '#7c3aed',
      accentDeep: '#6d28d9',
      accentBright: '#8b5cf6',
      accentLight: '#a78bfa',
      accentMid: '#c4b5fd',
      accentPale: '#ddd6fe',
      accentSoft: '#ede9fe',
      accentRgb: '124, 58, 237',
      accentLightRgb: '167, 139, 250',
      accentBrightRgb: '139, 92, 246'
    }
  ];

  var byId = {};
  for (var i = 0; i < THEMES.length; i++) byId[THEMES[i].id] = THEMES[i];

  var currentId = DEFAULT_ID;

  function readSavedId() {
    try {
      var v = window.localStorage.getItem(STORAGE_KEY);
      return v && byId[v] ? v : DEFAULT_ID;
    } catch (e) {
      return DEFAULT_ID;
    }
  }

  function saveId(id) {
    try { window.localStorage.setItem(STORAGE_KEY, id); } catch (e) { /* 隐私模式等写入失败时忽略 */ }
  }

  function paintTheme(theme) {
    var root = document.documentElement;
    root.setAttribute('data-site-theme', theme.id);
    root.style.setProperty('color-scheme', 'dark');
    root.style.setProperty('--site-bg', theme.bg);
    root.style.setProperty('--surface-rgb', theme.surfaceRgb);
    root.style.setProperty('--accent-grad', theme.accentGrad);
    root.style.setProperty('--accent-grad-soft', theme.accentGradSoft);
    root.style.setProperty('--accent-grad-deep', theme.accentGradDeep);
    root.style.setProperty('--accent-solid', theme.accentSolid);
    root.style.setProperty('--accent-solid-deep', theme.accentDeep);
    root.style.setProperty('--accent-bright', theme.accentBright);
    root.style.setProperty('--accent-light', theme.accentLight);
    root.style.setProperty('--accent-mid', theme.accentMid);
    root.style.setProperty('--accent-pale', theme.accentPale);
    root.style.setProperty('--accent-soft', theme.accentSoft);
    root.style.setProperty('--accent-rgb', theme.accentRgb);
    root.style.setProperty('--accent-light-rgb', theme.accentLightRgb);
    root.style.setProperty('--accent-bright-rgb', theme.accentBrightRgb);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme.themeColor);
  }

  function applyTheme(id, persist) {
    var theme = byId[id] || byId[DEFAULT_ID];
    currentId = theme.id;
    paintTheme(theme);
    if (persist) saveId(theme.id);
    syncUI();
    return theme.id;
  }

  function syncUI() {
    var options = document.querySelectorAll('[data-theme-option]');
    for (var k = 0; k < options.length; k++) {
      var on = options[k].getAttribute('data-theme-option') === currentId;
      options[k].classList.toggle('selected', on);
      options[k].setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }

  /* 在页面绘制前立刻应用已保存主题（核心：防闪烁） */
  currentId = readSavedId();
  paintTheme(byId[currentId]);

  window.addEventListener('storage', function (e) {
    if (e.key !== STORAGE_KEY) return;
    var next = e.newValue && byId[e.newValue] ? e.newValue : DEFAULT_ID;
    currentId = next;
    paintTheme(byId[next]);
    syncUI();
  });

  window.CheeseTheme = {
    key: STORAGE_KEY,
    defaultId: DEFAULT_ID,
    themes: THEMES.map(function (t) {
      return { id: t.id, name: t.name, desc: t.desc, themeColor: t.themeColor, swatch: t.swatch, dot: t.accentLight };
    }),
    current: function () { return currentId; },
    set: function (id) { return applyTheme(id, true); },
    reset: function () { return applyTheme(DEFAULT_ID, true); },
    sync: function () { syncUI(); }
  };
})();
