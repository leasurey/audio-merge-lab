/* theme-init.js — 主题初始化（在样式表解析前执行，避免白闪 / 黑闪）
 *
 * 三种偏好：auto（跟随系统，默认）/ light / dark，保存在 localStorage。
 * 解析结果写到 <html data-theme="light|dark">，CSS 只认这个属性，
 * 因此"跟随系统"和"强制主题"走同一条渲染路径，不需要两套样式。
 *
 * 必须保持 ES5：它要在旧内核里先于一切脚本跑起来；
 * 任何异常都不能抛出，否则会拖住后续的 boot-guard 与页面渲染。
 */
(function () {
  'use strict';

  var KEY = 'aml-theme';
  var META_LIGHT = '#F2F2F7';
  var META_DARK = '#000000';

  function readPref() {
    try {
      var v = window.localStorage.getItem(KEY);
      return (v === 'light' || v === 'dark') ? v : 'auto';
    } catch (e) {
      return 'auto'; // 隐私模式 / 禁用存储：退回跟随系统
    }
  }

  function systemDark() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    } catch (e) {
      return false;
    }
  }

  function resolve(pref) {
    if (pref === 'light' || pref === 'dark') return pref;
    return systemDark() ? 'dark' : 'light';
  }

  /** 应用偏好：写 data-theme + 同步浏览器地址栏颜色 */
  function apply(pref) {
    var p = pref || readPref();
    var mode = resolve(p);
    var root = document.documentElement;
    root.setAttribute('data-theme', mode);
    root.setAttribute('data-theme-pref', p);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', mode === 'dark' ? META_DARK : META_LIGHT);
    return mode;
  }

  window.__AML_THEME__ = {
    KEY: KEY,
    readPref: readPref,
    resolve: resolve,
    apply: apply
  };

  apply(readPref());

  /* 跟随系统时，系统切换要实时跟上；强制模式下忽略 */
  try {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var onChange = function () {
      if (readPref() === 'auto') apply('auto');
    };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  } catch (e) {
    /* 老内核没有 matchMedia 事件：保持初始解析结果 */
  }
})();
