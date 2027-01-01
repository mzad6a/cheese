/* 芝士星球 · 提示消息统一交互
 * - PromptUI.show(el, text[, opts])：显示提示（自动生成 .prompt-text 与右侧 × 按钮；从 0 高度平滑展开，已有提示时平滑过渡到新高度）
 * - PromptUI.hide(el[, immediate])：关闭提示（播放淡出 + 高度折叠动画后再加 .hidden；immediate 或减弱动效时立即关闭）
 * - PromptUI.fill(el, text, onClose)：只填充文字与 × 按钮（供 toast 等自行控制显隐的元素使用）
 */
(function () {
  'use strict';
  if (window.PromptUI) return;

  var OPEN_MS = 310;
  var CLOSE_MS = 210;
  var timers = new WeakMap();
  var COLLAPSE_PROPS = ['height', 'padding-top', 'padding-bottom', 'margin-top', 'margin-bottom', 'border-top-width', 'border-bottom-width'];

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
    el.style.removeProperty('opacity');
    el.style.removeProperty('transform');
    COLLAPSE_PROPS.forEach(function (p) { el.style.removeProperty(p); });
  }

  function clearAnimClasses(el) {
    el.classList.remove('prompt-opening', 'prompt-expanding', 'prompt-closing', 'prompt-enter');
  }

  function snapshot(el) {
    var cs = getComputedStyle(el);
    return {
      height: el.getBoundingClientRect().height,
      opacity: cs.opacity,
      transform: cs.transform && cs.transform !== 'none' ? cs.transform : 'none',
      paddingTop: cs.paddingTop,
      paddingBottom: cs.paddingBottom,
      marginTop: cs.marginTop,
      marginBottom: cs.marginBottom,
      borderTopWidth: cs.borderTopWidth,
      borderBottomWidth: cs.borderBottomWidth
    };
  }

  function applyCollapsedStart(el, snap) {
    el.style.height = '0px';
    el.style.overflow = 'hidden';
    if (snap) {
      el.style.opacity = snap.opacity;
      el.style.transform = snap.transform;
      el.style.paddingTop = snap.paddingTop;
      el.style.paddingBottom = snap.paddingBottom;
      el.style.marginTop = snap.marginTop;
      el.style.marginBottom = snap.marginBottom;
      el.style.borderTopWidth = snap.borderTopWidth;
      el.style.borderBottomWidth = snap.borderBottomWidth;
    } else {
      el.style.paddingTop = '0px';
      el.style.paddingBottom = '0px';
      el.style.marginTop = '0px';
      el.style.marginBottom = '0px';
      el.style.borderTopWidth = '0px';
      el.style.borderBottomWidth = '0px';
    }
  }

  function restoreLayoutTargets(el, targetH, animateVisual) {
    el.style.removeProperty('padding-top');
    el.style.removeProperty('padding-bottom');
    el.style.removeProperty('margin-top');
    el.style.removeProperty('margin-bottom');
    el.style.removeProperty('border-top-width');
    el.style.removeProperty('border-bottom-width');
    el.style.height = targetH + 'px';
    if (animateVisual) {
      el.style.opacity = '1';
      el.style.transform = 'none';
    }
  }

  function finalize(el) {
    cancelTimer(el);
    clearAnimClasses(el);
    resetInline(el);
    el.classList.add('hidden');
    el.textContent = '';
  }

  function finishOpen(el) {
    cancelTimer(el);
    el.classList.remove('prompt-opening', 'prompt-expanding', 'prompt-enter');
    resetInline(el);
  }

  function hide(el, immediate) {
    if (!el) return;
    if (el.classList.contains('hidden')) {
      cancelTimer(el);
      clearAnimClasses(el);
      resetInline(el);
      return;
    }
    if (immediate === true || prefersReduced()) {
      finalize(el);
      return;
    }
    if (el.classList.contains('prompt-closing')) return;
    cancelTimer(el);
    var cs = getComputedStyle(el);
    var startOpacity = cs.opacity;
    var startTransform = cs.transform && cs.transform !== 'none' ? cs.transform : '';
    var h = el.getBoundingClientRect().height;
    if (!h) {
      finalize(el);
      return;
    }
    el.classList.remove('prompt-opening', 'prompt-expanding', 'prompt-enter');
    el.style.height = h + 'px';
    el.style.overflow = 'hidden';
    if (startOpacity && startOpacity !== '1') el.style.opacity = startOpacity;
    if (startTransform) el.style.transform = startTransform;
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

    var wasHidden = el.classList.contains('hidden') || !el.querySelector('.prompt-text');
    var startSnap = null;
    if (!wasHidden) {
      var startH = el.getBoundingClientRect().height;
      if (startH > 0.5) {
        startSnap = snapshot(el);
        startSnap.height = startH;
      }
    }

    clearAnimClasses(el);
    el.classList.remove('hidden');
    resetInline(el);
    fill(el, text, typeof opts.onClose === 'function' ? opts.onClose : function (target) { hide(target); });

    if (prefersReduced()) {
      resetInline(el);
      return;
    }

    // 先测量自然高度（此时还没有收起类，内容完整参与布局）
    var targetH = el.getBoundingClientRect().height;
    if (!targetH) return;

    if (startSnap) {
      // 已有提示（连续触发 / 关闭途中重开）：从当前可见状态平滑过渡到新高度，不瞬间收缩或跳变
      applyCollapsedStart(el, startSnap);
      el.style.height = startSnap.height + 'px';
      void el.offsetWidth;
      el.classList.add('prompt-expanding');
      restoreLayoutTargets(el, targetH, true);
    } else {
      // 从隐藏出现：先贴到 0 高度起点，再在下一帧前展开到自然高度；透明度/位移由 promptIn 负责
      applyCollapsedStart(el, null);
      void el.offsetWidth;
      el.classList.add('prompt-expanding', 'prompt-enter');
      restoreLayoutTargets(el, targetH, false);
    }
    timers.set(el, setTimeout(function () {
      finishOpen(el);
    }, OPEN_MS));
  }

  window.PromptUI = {
    show: show,
    hide: hide,
    fill: fill
  };
})();
