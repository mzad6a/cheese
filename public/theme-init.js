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
  var lastFocused = null;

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

  function buildUI() {
    if (!document.body || document.getElementById('cheeseThemeFab')) return;

    var fab = document.createElement('button');
    fab.id = 'cheeseThemeFab';
    fab.type = 'button';
    fab.className = 'ct-fab';
    fab.title = '修改界面外观';
    fab.setAttribute('aria-label', '修改界面外观');
    fab.setAttribute('aria-haspopup', 'dialog');
    fab.setAttribute('aria-expanded', 'false');
    fab.innerHTML = '<span class="ct-fab-icon" aria-hidden="true">🎨</span><span class="ct-fab-label">外观</span>';
    document.body.appendChild(fab);

    var overlay = document.createElement('div');
    overlay.id = 'cheeseThemeOverlay';
    overlay.className = 'ct-overlay hidden';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'ctTitle');
    overlay.setAttribute('aria-describedby', 'ctDesc');

    var panel = document.createElement('div');
    panel.className = 'ct-panel';
    panel.setAttribute('role', 'document');

    var head = document.createElement('div');
    head.className = 'ct-head';
    var title = document.createElement('h2');
    title.id = 'ctTitle';
    title.textContent = '🎨 界面外观';
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'ct-close';
    close.setAttribute('aria-label', '关闭');
    close.textContent = '✕';
    head.appendChild(title);
    head.appendChild(close);

    var desc = document.createElement('p');
    desc.id = 'ctDesc';
    desc.className = 'ct-desc';
    desc.textContent = '挑一个喜欢的主题，点亮你的芝士星球。点一下立即生效，并自动保存在当前浏览器。';

    var grid = document.createElement('div');
    grid.className = 'ct-grid';
    grid.setAttribute('role', 'radiogroup');
    grid.setAttribute('aria-label', '选择界面主题');

    for (var t = 0; t < THEMES.length; t++) {
      (function (theme) {
        var opt = document.createElement('button');
        opt.type = 'button';
        opt.className = 'ct-option';
        opt.setAttribute('data-theme-option', theme.id);
        opt.setAttribute('role', 'radio');
        opt.setAttribute('aria-checked', 'false');
        opt.title = theme.name + ' · ' + theme.desc;

        var swatch = document.createElement('span');
        swatch.className = 'ct-swatch';
        swatch.style.background = theme.swatch;
        swatch.setAttribute('aria-hidden', 'true');
        var swatchDot = document.createElement('span');
        swatchDot.className = 'ct-swatch-dot';
        swatchDot.style.background = theme.accentLight;
        swatch.appendChild(swatchDot);

        var name = document.createElement('span');
        name.className = 'ct-name';
        name.textContent = theme.name;
        var sub = document.createElement('span');
        sub.className = 'ct-sub';
        sub.textContent = theme.desc;

        var check = document.createElement('span');
        check.className = 'ct-check';
        check.setAttribute('aria-hidden', 'true');
        check.textContent = '✓';

        opt.appendChild(swatch);
        opt.appendChild(name);
        opt.appendChild(sub);
        opt.appendChild(check);
        opt.addEventListener('click', function () {
          applyTheme(theme.id, true);
        });
        grid.appendChild(opt);
      })(THEMES[t]);
    }

    var foot = document.createElement('div');
    foot.className = 'ct-foot';
    var note = document.createElement('span');
    note.className = 'ct-note';
    note.textContent = '💾 仅保存在当前浏览器，不会上传；换设备或清除浏览器数据后需要重新选择。';
    var restore = document.createElement('button');
    restore.type = 'button';
    restore.className = 'ct-restore';
    restore.textContent = '恢复默认';
    var done = document.createElement('button');
    done.type = 'button';
    done.className = 'ct-done';
    done.textContent = '完成';
    foot.appendChild(note);
    foot.appendChild(restore);
    foot.appendChild(done);

    panel.appendChild(head);
    panel.appendChild(desc);
    panel.appendChild(grid);
    panel.appendChild(foot);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);

    function onKey(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closePicker();
      }
    }

    function openPicker() {
      lastFocused = document.activeElement;
      overlay.classList.remove('hidden');
      fab.setAttribute('aria-expanded', 'true');
      document.addEventListener('keydown', onKey);
      var selected = overlay.querySelector('.ct-option.selected') || overlay.querySelector('.ct-option');
      if (selected) {
        try { selected.focus({ preventScroll: true }); } catch (e) { selected.focus(); }
      }
    }

    function closePicker() {
      if (overlay.classList.contains('hidden')) return;
      overlay.classList.add('hidden');
      fab.setAttribute('aria-expanded', 'false');
      document.removeEventListener('keydown', onKey);
      if (lastFocused && typeof lastFocused.focus === 'function') {
        try { lastFocused.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
      }
    }

    fab.addEventListener('click', openPicker);
    close.addEventListener('click', closePicker);
    done.addEventListener('click', closePicker);
    restore.addEventListener('click', function () { applyTheme(DEFAULT_ID, true); });
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) closePicker();
    });

    syncUI();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', buildUI);
  } else {
    buildUI();
  }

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
      return { id: t.id, name: t.name, desc: t.desc, themeColor: t.themeColor, swatch: t.swatch };
    }),
    current: function () { return currentId; },
    set: function (id) { return applyTheme(id, true); },
    reset: function () { return applyTheme(DEFAULT_ID, true); }
  };
})();
