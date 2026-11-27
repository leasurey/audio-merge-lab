/**
 * browser-hint.js — Android 微信 / QQ 内置浏览器强提示（纯 ES5，请勿使用 ES6+ 语法）
 *
 * 为什么需要：微信、QQ 的聊天窗口内打开网页时用的是应用自带的 WebView，
 * 文件选取、录音与本地解码都可能受限。网页无法从这类 WebView 里可靠地唤起
 * 系统浏览器（安卓的 intent 链接会被拦截），因此只做「说明限制 + 给出步骤 +
 * 复制链接」，不尝试调用外部浏览器，也不假装已经成功跳转。
 *
 * 触发范围（V0.8.2 起收窄）：
 *   仅在 Android 且 UA 命中微信 / 企业微信 / QQ 内置 WebView 时展示遮罩式提示。
 *   Android Chrome、Android Edge、其他安卓浏览器、iOS、桌面端都不触发。
 *   UA 识别本身有局限（可被篡改、新版本可能改标识），只作为启发式判断。
 *
 * 与兼容性自检的分工：本文件只回答「是不是微信/QQ 内置浏览器」，
 * 不判断内核是否满足运行条件——那由 compat.html 的自检模块负责，两者互不替代。
 *
 * 设计约束：
 *  - 与 boot-guard.js 一样必须是纯 ES5：越旧的内核越需要看到这条提示。
 *  - 由 tools/build.js 内联进四个页面，因此不能含会提前闭合标签的序列；
 *    样式由本文件运行时注入，四个页面共用一份。
 *  - 配色走页面语义变量并提供字面值兜底；深色用 :root[data-theme="dark"]，
 *    不用 prefers-color-scheme——否则「强制浅色」会被系统深色覆盖。
 *  - 只在主页面挂载；指南 / 转换 / 自检页是阅读型页面，不弹遮罩。
 *  - 「仍然继续」不写任何存储：刷新或重新进入会重新检测并再次提示。
 *
 * 预览：在任意浏览器加 ?amlhint=1 可强制显示，便于核对浅色 / 深色排版。
 */
(function () {
  'use strict';

  var ua = navigator.userAgent || '';
  var search = window.location.search || '';
  var force = /(?:^|[?&])amlhint=1(?:&|$)/.test(search);

  /* ---------------- 环境识别 ---------------- */
  var isAndroid = /Android/i.test(ua);
  // 微信与企业管理微信（wxwork）共用 MicroMessenger 标识
  var inWeChat = /MicroMessenger|wxwork/i.test(ua);
  // QQ 内置 WebView 会同时带 V1_AND_SQ_ / QQ 版本号 与 MQQBrowser；
  // 独立的 QQ 浏览器只有 MQQBrowser（或 QQBrowser/），没有 QQ 应用标识。
  // 注意不能用 /QQBrowser/ 排除——它是 MQQBrowser 的子串，会把 QQ 内置也排掉。
  var qqAppToken = /(?:^|\s)QQ\/[0-9.]+/i.test(ua) ||
    /V1_AND_SQ_|V1_IPH_SQ_/i.test(ua);
  var qqStandalone = /(?:^|[^A-Za-z])QQBrowser\//i.test(ua);
  var inQQ = qqAppToken && !qqStandalone;

  var shouldWarn = force || (isAndroid && (inWeChat || inQQ));
  if (!shouldWarn) return;

  var appName = inWeChat ? '微信' : (inQQ ? 'QQ' : '应用');

  /* ---------------- 本次页面内是否已确认 ---------------- */
  // 刻意不用 sessionStorage：需求是「刷新或重新进入后重新检测」。
  // 放在闭包里，刷新即失效，同一页面内不再重复弹出。
  var continued = false;
  var root = null;

  /* ---------------- 工具 ---------------- */
  function node(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== null && text !== undefined) {
      n.appendChild(document.createTextNode(text));
    }
    return n;
  }

  function mainPage() {
    // 主页面标志：应用入口存在。路径兜底覆盖 body 尚未解析到该节点的时机，
    // 也让部署在任意子路径下的站点同样能命中。
    if (document.getElementById('fileInput')) return true;
    var p = window.location.pathname || '';
    return /\/$/.test(p) || /\/index\.html?$/i.test(p);
  }

  /** 复制的链接去掉预览参数，避免用户在系统浏览器里又看到同一条提示 */
  function pageUrl() {
    var parts = window.location.href.split('#')[0].split('?');
    if (parts.length < 2) return parts[0];
    var kept = [];
    var pairs = parts.slice(1).join('?').split('&');
    for (var i = 0; i < pairs.length; i++) {
      if (pairs[i] && !/^amlhint=1$/.test(pairs[i])) kept.push(pairs[i]);
    }
    return kept.length ? parts[0] + '?' + kept.join('&') : parts[0];
  }

  /** execCommand 兜底：微信 / QQ 的 WebView 里 Clipboard API 常不可用 */
  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'readonly');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    var ok = false;
    try {
      // iOS 需要可编辑元素才能选中；这里只写值再选中，不产生输入
      ta.contentEditable = 'true';
      ta.readOnly = false;
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, text.length);
      ok = document.execCommand('copy');
    } catch (e) { ok = false; }
    try { document.body.removeChild(ta); } catch (e2) { /* 忽略 */ }
    return !!ok;
  }

  /* ---------------- 样式 ---------------- */
  function injectStyle() {
    var head = document.getElementsByTagName('head')[0];
    if (!head) return;
    var css = [
      /* 遮罩：不做全屏红色，只用一层压暗，焦点留在中间那张卡片上 */
      '.aml-gate{position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483000;',
      'display:-webkit-box;display:-webkit-flex;display:flex;',
      '-webkit-box-align:center;-webkit-align-items:center;align-items:center;',
      '-webkit-box-pack:center;-webkit-justify-content:center;justify-content:center;',
      'padding:20px 16px;',
      'background:rgba(0,0,0,.42);',
      '-webkit-overflow-scrolling:touch;overflow-y:auto;',
      'font:15px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",Arial,sans-serif;',
      '-webkit-text-size-adjust:100%;}',
      '.aml-gate *{box-sizing:border-box;}',
      '.aml-gate-card{width:100%;max-width:420px;max-height:92vh;overflow-y:auto;',
      'padding:24px 20px 20px;',
      'background:#ffffff;background:var(--card,#ffffff);',
      'color:#000000;color:var(--label,#000000);',
      'border-radius:16px;border-radius:var(--r-card,16px);',
      'box-shadow:0 20px 60px rgba(0,0,0,.28);}',
      '.aml-gate-head{display:-webkit-box;display:-webkit-flex;display:flex;',
      '-webkit-box-align:center;-webkit-align-items:center;align-items:center;',
      'margin:0 0 14px;}',
      /* 小面积警告标识：琥珀色底 + 深琥珀字，不铺满 */
      '.aml-gate-badge{width:28px;height:28px;flex:0 0 28px;margin-right:10px;',
      'border-radius:8px;background:rgba(255,149,0,.14);',
      'background:var(--warn-bg,rgba(255,149,0,.14));',
      'color:#B25000;color:var(--warn,#B25000);',
      'font-size:17px;font-weight:700;line-height:28px;text-align:center;}',
      '.aml-gate-title{margin:0;font-size:18px;font-weight:600;line-height:1.35;',
      'color:#000000;color:var(--label,#000000);}',
      '.aml-gate-lead{margin:0 0 6px;font-size:15px;line-height:1.55;',
      'color:#000000;color:var(--label,#000000);}',
      '.aml-gate-text{margin:0 0 14px;font-size:14px;line-height:1.55;',
      'color:#6C6C70;color:var(--label-2,#6C6C70);}',
      '.aml-gate-steps-head{margin:0 0 6px;font-size:13px;font-weight:600;',
      'letter-spacing:.02em;color:#6C6C70;color:var(--label-2,#6C6C70);}',
      '.aml-gate-steps{margin:0 0 12px;padding:0 0 0 20px;font-size:14px;line-height:1.7;',
      'color:#000000;color:var(--label,#000000);}',
      '.aml-gate-note{margin:0 0 4px;font-size:12.5px;line-height:1.5;',
      'color:#6C6C70;color:var(--label-2,#6C6C70);}',
      '.aml-gate-feedback{margin:10px 0 0;font-size:13px;line-height:1.5;',
      'color:#0062CC;color:var(--act-ink,#0062CC);}',
      '.aml-gate-url{display:block;width:100%;margin:10px 0 0;padding:10px;',
      'border:1px solid rgba(60,60,67,.18);',
      'border:1px solid var(--separator,rgba(60,60,67,.18));',
      'border-radius:8px;background:#F2F2F7;background:var(--fill,#F2F2F7);',
      'color:#000000;color:var(--label,#000000);',
      'font-family:inherit;font-size:13px;line-height:1.4;}',
      '.aml-gate-actions{margin:16px 0 0;}',
      '.aml-gate-btn{display:block;width:100%;min-height:50px;margin:0 0 10px;',
      'padding:12px 16px;border:0;border-radius:12px;border-radius:var(--r-control,12px);',
      'font-family:inherit;font-size:16px;font-weight:600;line-height:1.3;',
      'text-align:center;cursor:pointer;-webkit-appearance:none;',
      '-webkit-tap-highlight-color:transparent;}',
      '.aml-gate-btn:active{opacity:.82;}',
      /* 白字落在 iOS 蓝上只有 4.02:1；按 WCAG 大字号（19px 粗体）判定，阈值 3:1。
         与主界面大按钮的 19px/700 保持一致，不额外改品牌色。 */
      '.aml-gate-primary{background:#007AFF;background:var(--btn-fill,#007AFF);',
      'color:#ffffff;color:var(--on-btn,#ffffff);font-size:19px;font-weight:700;}',
      '.aml-gate-primary:focus{outline:none;}',
      '.aml-gate-quiet{background:#F2F2F7;background:var(--fill,#F2F2F7);',
      'color:#000000;color:var(--label,#000000);font-size:16px;font-weight:500;',
      'margin-bottom:0;}',
      /* 深色：跟随 data-theme，保证「强制浅色」时不会被系统深色覆盖 */
      ':root[data-theme="dark"] .aml-gate-card{',
      'background:#1C1C1E;background:var(--card,#1C1C1E);',
      'color:#FFFFFF;color:var(--label,#FFFFFF);}',
      ':root[data-theme="dark"] .aml-gate-title,',
      ':root[data-theme="dark"] .aml-gate-lead{color:#FFFFFF;color:var(--label,#FFFFFF);}',
      ':root[data-theme="dark"] .aml-gate-text,',
      ':root[data-theme="dark"] .aml-gate-steps-head,',
      ':root[data-theme="dark"] .aml-gate-note{color:#96969B;color:var(--label-2,#96969B);}',
      ':root[data-theme="dark"] .aml-gate-steps{color:#FFFFFF;color:var(--label,#FFFFFF);}',
      ':root[data-theme="dark"] .aml-gate-badge{',
      'background:rgba(255,179,64,.16);background:var(--warn-bg,rgba(255,179,64,.16));',
      'color:#FFB340;color:var(--warn,#FFB340);}',
      ':root[data-theme="dark"] .aml-gate-feedback{',
      'color:#4DA3FF;color:var(--act-ink,#4DA3FF);}',
      ':root[data-theme="dark"] .aml-gate-url{background:#2C2C2E;',
      'background:var(--fill,#2C2C2E);color:#FFFFFF;color:var(--label,#FFFFFF);',
      'border-color:#38383A;border-color:var(--separator,#38383A);}',
      ':root[data-theme="dark"] .aml-gate-primary{',
      'background:#0A84FF;background:var(--btn-fill,#0A84FF);}',
      ':root[data-theme="dark"] .aml-gate-quiet{background:#2C2C2E;',
      'background:var(--fill,#2C2C2E);color:#FFFFFF;color:var(--label,#FFFFFF);}',
      /* 滚动锁：遮罩期间背景不跟着滑动 */
      'html.aml-gate-open,html.aml-gate-open body{overflow:hidden;}',
      '@media (max-width:360px){.aml-gate{padding:12px;}',
      '.aml-gate-card{padding:20px 16px 16px;}',
      '.aml-gate-title{font-size:17px;}',
      '.aml-gate-btn{min-height:48px;font-size:15px;}}'
    ].join('');
    var style = document.createElement('style');
    if (style.styleSheet) {
      style.styleSheet.cssText = css;
    } else {
      style.appendChild(document.createTextNode(css));
    }
    head.appendChild(style);
  }

  /* ---------------- 交互 ---------------- */
  function closeGate() {
    continued = true;
    if (root && root.parentNode) root.parentNode.removeChild(root);
    root = null;
    var de = document.documentElement;
    de.className = de.className.replace(/\s*aml-gate-open\b/, '');
  }

  function showUrl(card, actions, feedback, url) {
    if (card.querySelector('.aml-gate-url')) return;
    var input = document.createElement('input');
    input.className = 'aml-gate-url';
    input.type = 'text';
    input.readOnly = true;
    input.value = url;
    input.setAttribute('aria-label', '页面地址，长按可手动复制');
    card.insertBefore(input, actions);
    // 自动选中，多数 WebView 里长按即可「复制」
    try { input.focus(); input.select(); } catch (e) { /* 忽略 */ }
    feedback.textContent = '未能自动复制，请长按上面的地址手动复制。';
  }

  function bindCopy(btn, card, actions, feedback) {
    btn.onclick = function () {
      var url = pageUrl();
      var fail = function () {
        btn.textContent = '再试一次';
        showUrl(card, actions, feedback, url);
      };
      var success = function () {
        btn.textContent = '已复制链接';
        feedback.textContent = '链接已复制，请粘贴到 Edge 或 Chrome 的地址栏打开。';
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        var p = null;
        try { p = navigator.clipboard.writeText(url); } catch (e) { p = null; }
        if (p && p.then) {
          p.then(success, function () {
            if (legacyCopy(url)) success(); else fail();
          });
          return;
        }
      }
      if (legacyCopy(url)) success(); else fail();
    };
  }

  function build() {
    var gate = node('div', 'aml-gate');
    gate.id = 'amlBrowserHint';
    gate.setAttribute('role', 'dialog');
    gate.setAttribute('aria-modal', 'true');
    gate.setAttribute('aria-labelledby', 'amlGateTitle');

    var card = node('div', 'aml-gate-card');
    var head = node('div', 'aml-gate-head');
    // 视觉上是警告标识，语义由标题承担，读屏不重复念符号
    var badge = node('span', 'aml-gate-badge', '!');
    badge.setAttribute('aria-hidden', 'true');
    head.appendChild(badge);
    var title = node('h2', 'aml-gate-title', '建议更换浏览器打开');
    title.id = 'amlGateTitle';
    head.appendChild(title);
    card.appendChild(head);

    card.appendChild(node('p', 'aml-gate-lead',
      '当前浏览器可能无法正常支持部分音频处理功能。'));
    card.appendChild(node('p', 'aml-gate-text',
      '建议使用 Microsoft Edge 或 Google Chrome 打开本页面，以获得更好的兼容性。'));

    card.appendChild(node('p', 'aml-gate-steps-head', '操作步骤'));
    var steps = document.createElement('ol');
    steps.className = 'aml-gate-steps';
    steps.appendChild(node('li', '', '点击' + appName + '右上角菜单。'));
    steps.appendChild(node('li', '', '选择「在浏览器中打开」。'));
    steps.appendChild(node('li', '', '选择 Edge 或 Chrome。'));
    card.appendChild(steps);

    card.appendChild(node('p', 'aml-gate-note',
      '更换浏览器可改善兼容性；能否使用全部功能仍取决于设备与系统版本。'));

    var feedback = node('p', 'aml-gate-feedback', '');
    feedback.setAttribute('role', 'status');
    feedback.setAttribute('aria-live', 'polite');
    card.appendChild(feedback);

    var actions = node('div', 'aml-gate-actions');
    var copyBtn = node('button', 'aml-gate-btn aml-gate-primary', '复制页面链接');
    copyBtn.type = 'button';
    bindCopy(copyBtn, card, actions, feedback);
    actions.appendChild(copyBtn);

    // 真实可点击：不设 disabled，用户确认后进入主界面
    var continueBtn = node('button', 'aml-gate-btn aml-gate-quiet', '我知道风险，仍然继续');
    continueBtn.type = 'button';
    continueBtn.onclick = closeGate;
    actions.appendChild(continueBtn);

    card.appendChild(actions);
    gate.appendChild(card);
    return { gate: gate, copyBtn: copyBtn };
  }

  function mount() {
    if (continued || root) return;
    if (!document.body) { setTimeout(mount, 30); return; }
    if (!force && !mainPage()) return;   // 子页面不弹
    injectStyle();
    var built = build();
    root = built.gate;
    document.documentElement.className += ' aml-gate-open';
    document.body.insertBefore(root, document.body.firstChild);
    try { built.copyBtn.focus(); } catch (e) { /* 忽略 */ }
  }

  mount();
})();
