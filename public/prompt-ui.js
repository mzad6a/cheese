/* 芝士星球 · 提示消息统一交互
 * - PromptUI.show(el, text[, opts])：显示提示（自动生成 .prompt-text 与右侧 × 按钮，重播进入动画）
 * - PromptUI.hide(el[, immediate])：关闭提示（播放淡出 + 高度折叠动画后再加 .hidden；immediate 或减弱动效时立即关闭）
 * - PromptUI.fill(el, text, onClose)：只填充文字与 × 按钮（供 toast 等自行控制显隐的元素使用）
 */
(function () {
  'use strict';
  if (window.PromptUI) return;

  var CLOSE_MS = 210;
  var timers = new WeakMap();

  function prefersReduced() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function cancelTimer(el) {
    var t = timers.get(el);
    if (t) {
      clearTimeout(t);
      timers.delete(el);
    }
  }

  function fill(el, text, onClose) {
    if (!el) return null;
    el.textContent = '';
    var span = document.createElement('span');
    span.className = 'prompt-text';
    span.textContent = text == null ? '' : String(text);
    el.appendChild(span);
    if (typeof onClose === 'function') {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'prompt-close';
      btn.setAttribute('aria-label', '关闭提示');
      btn.title = '关闭';
      btn.textContent = '×';
      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        onClose(el);
      });
      el.appendChild(btn);
    }
    return span;
  }

  function resetInline(el) {
    el.style.removeProperty('height');
    el.style.removeProperty('overflow');
  }

  function finalize(el) {
    cancelTimer(el);
    el.classList.remove('prompt-closing', 'prompt-enter');
    resetInline(el);
    el.classList.add('hidden');
    el.textContent = '';
  }

  function hide(el, immediate) {
    if (!el) return;
    if (el.classList.contains('hidden')) {
      cancelTimer(el);
      el.classList.remove('prompt-closing', 'prompt-enter');
      resetInline(el);
      return;
    }
    if (immediate === true || prefersReduced()) {
      finalize(el);
      return;
    }
    if (el.classList.contains('prompt-closing')) return;
    cancelTimer(el);
    el.classList.remove('prompt-enter');
    var h = el.getBoundingClientRect().height;
    if (!h) {
      finalize(el);
      return;
    }
    el.style.height = h + 'px';
    el.style.overflow = 'hidden';
    void el.offsetWidth;
    el.classList.add('prompt-closing');
    timers.set(el, setTimeout(function () {
      timers.delete(el);
      if (el.classList.contains('prompt-closing')) finalize(el);
    }, CLOSE_MS));
  }

  function show(el, text, opts) {
    if (!el) return;
    opts = opts || {};
    cancelTimer(el);
    el.classList.remove('hidden', 'prompt-closing', 'prompt-enter');
    resetInline(el);
    fill(el, text, typeof opts.onClose === 'function' ? opts.onClose : function (target) { hide(target); });
    // 强制重排，保证连续提示 / 关闭途中重开时进入动画能重新播放
    void el.offsetWidth;
    if (!prefersReduced()) el.classList.add('prompt-enter');
  }

  window.PromptUI = {
    show: show,
    hide: hide,
    fill: fill
  };
})();
