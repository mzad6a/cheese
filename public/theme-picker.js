/* 芝士星球 · 界面外观选择器
 * 只在提供外观设置的页面（首页弹窗、账号设置内嵌）按需加载。
 * 主题读取 / 应用 / 本地保存仍由 head 中的 theme-init.js 负责。
 */
(function () {
  'use strict';

  var T = window.CheeseTheme;
  if (!T) return;

  function buildOption(theme) {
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
    swatchDot.style.background = theme.dot || '#60a5fa';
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
      T.set(theme.id);
    });
    return opt;
  }

  function buildGrid() {
    var grid = document.createElement('div');
    grid.className = 'ct-grid';
    grid.setAttribute('role', 'radiogroup');
    grid.setAttribute('aria-label', '选择界面主题');
    for (var i = 0; i < T.themes.length; i++) {
      grid.appendChild(buildOption(T.themes[i]));
    }
    return grid;
  }

  /* 把主题选项直接渲染到指定容器（账号设置 -> 界面外观） */
  function renderInline(container) {
    if (!container) return;
    container.innerHTML = '';
    container.appendChild(buildGrid());
    T.sync();
  }

  /* 首页等入口使用弹窗选择主题 */
  var overlay = null;
  var lastFocused = null;
  var triggerEl = null;
  var closeTimer = null;
  var CLOSE_MS = 190;

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function finalizeClose() {
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
    if (!overlay) return;
    overlay.classList.remove('closing');
    overlay.classList.add('hidden');
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeModal();
    }
  }

  function ensureModal() {
    if (overlay) return overlay;

    overlay = document.createElement('div');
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
    close.id = 'ctClose';
    close.setAttribute('aria-label', '关闭');
    close.textContent = '✕';
    head.appendChild(title);
    head.appendChild(close);

    var desc = document.createElement('p');
    desc.id = 'ctDesc';
    desc.className = 'ct-desc';
    desc.textContent = '挑一个喜欢的主题，点亮你的芝士星球。点一下立即生效，并自动保存在当前浏览器。';

    var grid = buildGrid();

    var foot = document.createElement('div');
    foot.className = 'ct-foot';
    var note = document.createElement('span');
    note.className = 'ct-note';
    note.textContent = '💾 仅保存在当前浏览器，不会上传；换设备或清除浏览器数据后需要重新选择。';
    var restore = document.createElement('button');
    restore.type = 'button';
    restore.className = 'ct-restore';
    restore.id = 'ctRestore';
    restore.textContent = '恢复默认';
    var done = document.createElement('button');
    done.type = 'button';
    done.className = 'ct-done';
    done.id = 'ctDone';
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

    close.addEventListener('click', closeModal);
    done.addEventListener('click', closeModal);
    restore.addEventListener('click', function () { T.reset(); });
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) closeModal();
    });
    return overlay;
  }

  function openModal(trigger) {
    ensureModal();
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
    overlay.classList.remove('closing');
    triggerEl = trigger || document.activeElement || null;
    lastFocused = triggerEl;
    if (triggerEl && triggerEl.setAttribute) triggerEl.setAttribute('aria-expanded', 'true');
    T.sync();
    overlay.classList.remove('hidden');
    document.addEventListener('keydown', onKey);
    var selected = overlay.querySelector('.ct-option.selected') || overlay.querySelector('.ct-option');
    if (selected) {
      try { selected.focus({ preventScroll: true }); } catch (e) { selected.focus(); }
    }
  }

  function closeModal() {
    if (!overlay || overlay.classList.contains('hidden') || overlay.classList.contains('closing')) return;
    overlay.classList.add('closing');
    document.removeEventListener('keydown', onKey);
    if (triggerEl && triggerEl.setAttribute && triggerEl.id) triggerEl.setAttribute('aria-expanded', 'false');
    if (lastFocused && typeof lastFocused.focus === 'function') {
      try { lastFocused.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
    if (prefersReducedMotion()) {
      finalizeClose();
      return;
    }
    closeTimer = setTimeout(finalizeClose, CLOSE_MS);
  }

  window.CheeseThemePicker = {
    renderInline: renderInline,
    openModal: openModal,
    closeModal: closeModal
  };
})();
