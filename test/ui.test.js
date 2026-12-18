'use strict';
/**
 * ui.test.js — 主页契约 / 样式 / 构建产物 / 维护者工具 的静态回归
 *
 * 依赖 `node tools/build.js` 先产出 dist/（npm test 已包含构建步骤）。
 * 覆盖历史上被 UI 重写、深色模式、构建链与部署清单改动破坏过的契约，
 * 目的是让「改了样式却丢功能」「产物缺许可文本」「推送清单过时」这类问题
 * 在 npm test 阶段就失败，而不是等到真机或发布后才发现。
 *
 * 用法：node test/ui.test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const exists = (p) => fs.existsSync(path.join(root, p));

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok - ' + name);
}

const html = read('index.template.html');
const app = read('src/app.js');
const css = read('src/styles.css');
const guard = read('src/boot-guard.js');
const hint = read('src/browser-hint.js');
const sw = read('src/sw.js');
const serve = read('tools/serve.js');
const push = read('tools/github-push.js');
const pkg = JSON.parse(read('package.json'));

console.log('[ui/build] 静态契约检查开始');

/* ---------- 1. 构建占位符与 DOM 契约 ---------- */
test('模板 8 个构建占位符存在且唯一', () => {
  ['/*GUARD*/', '/*HINT*/', '/*VENDOR*/', '/*MP3DEC*/', '/*AACDEC*/',
    '/*STYLES*/', '/*CORE*/', '/*APP*/'].forEach((t) => {
    assert.strictEqual(html.split(t).length - 1, 1, t + ' 应恰好出现一次');
  });
});

test('app.js 引用的 DOM id 全部在模板中定义', () => {
  const ids = Array.from(new Set(
    Array.from(app.matchAll(/\$\('([^']+)'\)/g), (m) => m[1])
  )).sort();
  const defined = new Set(Array.from(html.matchAll(/\bid="([^"]+)"/g), (m) => m[1]));
  const missing = ids.filter((id) => !defined.has(id));
  assert.ok(ids.length >= 30, '应确实扫描到 DOM 引用，实际 ' + ids.length);
  assert.deepStrictEqual(missing, [], '缺失 id: ' + missing.join(', '));
});

test('模板内 id 无重复', () => {
  const all = Array.from(html.matchAll(/\bid="([^"]+)"/g), (m) => m[1]);
  assert.strictEqual(new Set(all).size, all.length, '存在重复 id');
});

test('关键交互结构契约（label[for] / 格式按钮 / 结果区）', () => {
  assert.match(html, /<label[^>]*id="btnImport"[^>]*for="fileInput"/,
    'iOS WKWebView 需要 label[for] 激活 file input');
  assert.match(html, /data-fmt="mp3"/);
  assert.match(html, /id="bitrateSel"/);
  ['fileInputAny', 'progressWrap', 'status', 'resultBox', 'actionBar', 'btnMerge', 'saveLink',
    'btnDownload', 'downloadHint']
    .forEach((id) => assert.ok(html.includes('id="' + id + '"'), '缺少 #' + id));
});

test('结果区「保存到设备」与「分享」是独立按钮，Android 不误入原生分享', () => {
  assert.match(html, /id="btnDownload"[^>]*>保存到设备<\/button>/,
    '保存应有独立的大按钮，不能只靠一个混合按钮');
  assert.ok(!/id="btnShare"[^>]*>[^<]*下载/.test(html),
    '分享按钮文案不应含"下载"，避免与保存按钮语义混淆');
  // Android 上 navigator.share 被显式排除，避免系统面板把 audio/* 当歌曲弹播放器
  assert.match(app, /navigator\.share\s*&&\s*!isAndroidDevice\(\)/,
    '系统分享必须在 Android 上跳过');
  assert.match(app, /function isAndroidDevice\(\)[\s\S]{0,120}Android/i,
    '需要有 Android UA 判定');
  assert.match(app, /function downloadToDevice\(\)/, '需要独立下载函数');
  assert.match(app, /\$\('btnDownload'\)\.addEventListener\('click',\s*downloadToDevice\)/,
    '下载按钮需绑定到 downloadToDevice');
  assert.match(app, /\$\('btnShare'\)\.hidden\s*=\s*isAndroidDevice\(\)/,
    'Android 上应隐藏分享按钮');
});

test('下载链接不得用 target=_blank（Android 会新开标签页播放而非保存）', () => {
  assert.match(app, /a\.removeAttribute\('target'\)/,
    'downloadViaAnchor 必须去掉 target，否则 Android 会触发播放器');
  assert.match(app, /if \(isAndroidDevice\(\)\) link\.removeAttribute\('target'\)/,
    'showSaveLink 在 Android 上也需移除 target');
  assert.ok(!/downloadViaAnchor[\s\S]{0,200}window\.open/.test(app),
    '下载通道不得调用 window.open');
});

/* ---------- 2. 深浅色与布局（含用户反馈的码率下拉同色问题） ---------- */
test('CSS 提供 light / dark 两套 color-scheme（data-theme 机制）', () => {
  assert.match(css, /:root\s*\{[^}]*color-scheme:\s*light/s, '浅色模式需声明 color-scheme: light');
  assert.match(css, /:root\[data-theme="dark"\]\s*\{[^}]*color-scheme:\s*dark/s,
    '深色需在 data-theme=dark 下声明 color-scheme: dark，否则 UA 会用浅色画原生 option 列表');
});

test('select 与 option 使用不透明背景 + 显式文字色（明暗各一套）', () => {
  assert.match(css, /select\s*\{[^}]*background-color:\s*var\(--fill\)/s);
  assert.match(css, /select option,\s*select optgroup\s*\{[^}]*background-color:\s*var\(--bg\)[^}]*color:\s*var\(--label\)/s,
    'option 必须显式配色，否则深色下白字会落在 UA 绘制的浅底上');
  assert.strictEqual((css.match(/--select-chevron:/g) || []).length, 2,
    '明暗两套下拉箭头都要定义');
  assert.match(css, /select:disabled/);
});

test('[hidden] 全局兜底与关键动态类样式仍存在', () => {
  assert.match(css, /\[hidden\][^{]*\{[^}]*display:\s*none/);
  ['.seg-warn', '.trim-num', '.trim-range', '.seg-actions', '.seg-drag']
    .forEach((c) => assert.ok(css.includes(c), '缺少样式 ' + c));
});

test('窄屏：剪切面板列不再被挤压，位率行单列、操作按钮换行', () => {
  assert.match(css, /@media \(max-width:\s*480px\)[\s\S]*?\.opt-row-select\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /@media \(max-width:\s*480px\)[\s\S]*?\.seg-actions\s*\{[^}]*grid-column:\s*1 \/ -1/);
  assert.match(css, /@media \(max-width:\s*400px\)[\s\S]*?\.opt-row-select\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(html, /class="opt-row opt-row-select" id="bitrateRow"/);
});

test('CSS 花括号配对且不含会提前闭合标签的序列', () => {
  assert.strictEqual((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length);
  ['</script', '</style', '<script'].forEach((s) => {
    assert.ok(!css.toLowerCase().includes(s), '内联 CSS 不能含 ' + s);
  });
});

/* ---------- 3. 构建产物（需先 npm run build） ---------- */
test('dist 产物存在且无残留占位符', () => {
  assert.ok(exists('dist/index.html'), '缺少 dist/index.html，请先运行 node tools/build.js');
  const out = read('dist/index.html');
  ['/*GUARD*/', '/*HINT*/', '/*VENDOR*/', '/*MP3DEC*/', '/*AACDEC*/', '/*STYLES*/',
    '/*CORE*/', '/*APP*/', '__CACHE_VERSION__']
    .forEach((t) => assert.ok(!out.includes(t), '产物残留 ' + t));
  assert.ok(!out.includes('\u0000'), '产物含 NUL');
});

test('第三方许可文本随单文件产物分发，且独立副本存在', () => {
  const out = read('dist/index.html');
  assert.ok(out.includes('THIRD-PARTY-NOTICES'), '单文件产物必须内联许可声明');
  assert.ok(out.includes('LGPL-3.0') && out.includes('MIT'), '产物需含组件许可标识');
  assert.ok(exists('dist/THIRD-PARTY-NOTICES.md'));
  assert.ok(exists('dist/LICENSE'));
});

test('PWA 缓存清单含 maskable 图标，sw.js 缓存名已注入版本', () => {
  assert.ok(sw.includes('icon-maskable-512.png'));
  assert.ok(exists('dist/icons/icon-maskable-512.png'));
  const distSw = read('dist/sw.js');
  assert.ok(!distSw.includes('__CACHE_VERSION__'));
  assert.match(distSw, /audio-merge-lab-v\d+\.\d+\.\d+/);
});

/* ---------- 4. 维护者工具与部署链 ---------- */
test('github-push 文件清单跟随 git、不做 force push、Edge 路径可配置', () => {
  assert.ok(push.includes('git ls-files'), '清单必须由 git 跟踪集生成，避免停在旧版本');
  assert.ok(push.includes('force: false'), '默认不得强推');
  assert.ok(push.includes('EDGE_PATH') && push.includes('GH_PUSH_PUBLIC'),
    'Edge 路径与公开开关应可配置');
  assert.ok(!push.includes('NODE_PATH=C:\\Users\\k'), '不得残留开发者本机 NODE_PATH 提示');
  assert.ok(push.includes('loadPlaywright'), 'playwright-core 缺失时应给可操作提示');
});

test('package.json：test 自包含构建与全部测试，verify 串联测试', () => {
  assert.ok(pkg.scripts.test.includes('tools/build.js'));
  ['core.test.js', 'mp3.test.js', 'serve.test.js', 'ui.test.js'].forEach((f) => {
    assert.ok(pkg.scripts.test.includes(f), 'test 未包含 ' + f);
  });
  assert.ok(pkg.scripts.verify.includes('npm test') && pkg.scripts.verify.includes('verify_wav.py'));
  assert.ok(pkg.scripts['cap:add:android'].includes('npm run build'));
  assert.ok(pkg.devDependencies['playwright-core'], '维护者工具依赖需声明');
});

test('boot-guard 监听 unhandledrejection 且保持 ES5', () => {
  assert.ok(guard.includes('unhandledrejection'));
  [/=>/, /\bconst\s/, /\blet\s/, /`/].forEach((bad) => {
    assert.ok(!bad.test(guard), '启动守卫不能含 ES6+ 语法 ' + bad);
  });
});

test('serve.js：上传异常路径可 settle、文件流有错误兜底、孤儿清理限定命名规则', () => {
  assert.ok(serve.includes("req.on('aborted'"));
  assert.ok(serve.includes('__ABORTED__'), 'aborted 必须让上传 Promise settle');
  assert.ok(serve.includes('function pipeFile'), '流式阶段错误需要独立兜底');
  assert.ok(serve.includes('uploadNameParts'), '索引与清理需限定本服务生成的文件');
});

test('app.js：导出通道可复位、上传有锁与超时、状态机关键防护在位', () => {
  ['setServerReady', 'uploadState.busy', 'xhr.timeout', 'recordPending',
    'pendingRender', 'removeFile', 'reportDecodeStatus', 'probeDownloadServer']
    .forEach((s) => assert.ok(app.includes(s), '缺少 ' + s));
  assert.ok(!app.includes('mergedOpfsName'), '不应残留未使用的 OPFS 状态');
});

test('.gitattributes 覆盖 .webmanifest / .svg，guide 不再声称随时可切格式', () => {
  const attr = read('.gitattributes');
  assert.ok(attr.includes('*.webmanifest'));
  assert.ok(attr.includes('*.svg'));
  assert.ok(!read('guide.html').includes('格式可随时切换'));
});

test('compat.html 区分 CSP 受限与内核不支持', () => {
  const compat = read('compat.html');
  assert.ok(compat.includes('evalAllowed'));
  assert.ok(compat.includes('unknownCount'));
  assert.ok(compat.includes("ok === null"), '受限项不得被判成缺失');
});

test('录音容器按平台排序：非 iOS 优先 opus，iOS 才优先 mp4', () => {
  assert.ok(app.includes('function mimeCandidates'), '录音容器候选需集中一处，便于按平台排序');
  assert.ok(app.includes('var candidates = mimeCandidates()'), 'pickMimeType 必须消费 mimeCandidates');

  // 定位「非 iOS」那一支的候选数组（mimeCandidates 内、isIOSDevice 之后的第一处 return [）
  const fnAt = app.indexOf('function mimeCandidates');
  assert.ok(fnAt > 0);
  const body = app.slice(fnAt, app.indexOf('function pickMimeType'));
  const iosEnd = body.indexOf('}\n    return [');
  assert.ok(iosEnd > 0, '应能在 iOS 分支之后找到非 iOS 候选列表');
  const list = body.slice(iosEnd, body.indexOf('];', iosEnd));
  const webmAt = list.indexOf("'audio/webm;codecs=opus'");
  const mp4At = list.indexOf("'audio/mp4;codecs=mp4a.40.2'");
  assert.ok(webmAt > 0 && mp4At > 0, '非 iOS 候选需同时包含 webm/opus 与 mp4');
  assert.ok(webmAt < mp4At, '非 iOS 必须优先 webm/opus，mp4 只能作为后备');
});

test('录音完整性校验：录制时长与解码时长偏差过大要给出警示', () => {
  assert.ok(app.includes('expectDuration'), '缺少预期时长字段');
  assert.ok(app.includes('[recordedSec]'), '录音入队需传入实际录制时长');
  assert.ok(app.includes('丢帧') && app.includes('应为'), '缺少时长偏差提示文案');
});

test('安卓 AAC 丢帧兜底：WASM faad2 解码器必须就位并接入降级链', () => {
  assert.ok(app.includes('fallbackDecodeAac'), '缺少 WASM AAC 解码入口');
  assert.ok(app.includes('mp4ExtractAac'), 'app 必须调用核心层的 MP4 解封装');
  assert.ok(app.includes("__AACDEC_B64"), '缺少 AAC 解码器的 base64 注入引用');
  assert.ok(app.includes("window['aac-decoder']"), '解码器模块挂载名不正确');
  assert.ok(fs.existsSync(path.join(root, 'src', 'vendor', 'aac-decoder.min.js')),
    'src/vendor/aac-decoder.min.js 缺失');
  // faad2 为 GPL-2.0：许可文本必须随包声明
  const notices = read('THIRD-PARTY-NOTICES.md');
  assert.ok(notices.includes('faad2'), 'THIRD-PARTY-NOTICES.md 缺少 faad2 条目');
});

test('OPFS 同步写入必须处理部分写入（否则安卓上数据整体错位）', () => {
  // write() 允许只写一部分并返回字节数；丢弃返回值会让后续数据前移，
  // WAV 采样错位、成品短于头部声明。必须按偏移循环写完。
  assert.ok(app.includes('while (off < bytes.byteLength)'), '缺少部分写入的重试循环');
  assert.ok(app.includes('access.write(chunk, { at: writePos + off })'), '需用显式偏移写入');
  assert.ok(app.includes("if (!n || n <= 0)"), '写入 0 字节必须报错，不能静默丢数据');
});

test('两条合并路径都要逐段释放 PCM（M4A 不得常驻解码数据）', () => {
  // WAV/MP3：streamMerge 每段消费后释放
  const sm = app.slice(app.indexOf('async function streamMerge('),
    app.indexOf('function encodeM4AScheduled('));
  assert.ok(sm.includes('releaseSegmentPcm(seg)'), 'streamMerge 缺少逐段释放');

  // M4A：实时调度路径此前完全没有释放，连续合并时解码数据常驻到删片段/刷新
  const m4 = app.slice(app.indexOf('function encodeM4AScheduled('),
    app.indexOf('async function doMerge()'));
  assert.ok(m4.includes('releaseSegmentPcm(seg)'),
    'M4A 调度路径必须释放已消费片段的 PCM');

  // 释放时机必须在 segmentBuffer 之后：buf 已生成并交给 WebAudio 才能断开引用，
  // 否则 src.buffer 拿到的是已失效数据。
  const p = m4.indexOf('releaseSegmentPcm(seg)');
  const b = m4.indexOf('var buf = segmentBuffer(seg)');
  assert.ok(b >= 0 && p > b, 'M4A 释放必须发生在 segmentBuffer 生成缓冲之后');

  // 共享函数本身只断引用、保留 blob 与元数据，供 ensureAllDecoded 重建
  assert.ok(app.includes('seg.pcm = null;') && app.includes('seg.released = true'),
    'releaseSegmentPcm 必须保留可重建性');
});

test('容器声明与内部编码不符时，自动提取内部 MP3 切片（V0.5.3）', () => {
  const core = read('src/audio-core.js');
  assert.ok(core.includes('function mp3ExtractStream'), '核心层缺少 MPEG 帧提取函数');
  assert.ok(core.includes('mp3ExtractStream: mp3ExtractStream'), '帧提取函数必须导出');
  assert.ok(app.includes('async function extractEmbeddedMp3'), '应用层缺少切片提取通道');
  assert.ok(app.includes('async function decodeMpegStream'), '应用层缺少裸流解码入口');

  // WAV 分支：decodeWav 拒绝压缩格式后必须回退到帧提取，而不是把文件判死
  const wavSrc = app.slice(
    app.indexOf("if (info.container === 'wav') {"),
    app.indexOf("if (info.container === 'mp3') {")
  );
  assert.ok(wavSrc.includes('catch (eWav)'), 'WAV 分支缺少异常回退');
  assert.ok(wavSrc.includes('extractEmbeddedMp3'), 'MP3-in-WAV 必须回退到帧提取');

  // MP4 分支：拿不到 AudioSpecificConfig 后必须回退（MP4 + MPEG audio 音轨）
  const mp4Src = app.slice(
    app.indexOf("if (info.container === 'mp4' || info.container === 'aac-adts') {"),
    app.indexOf('// 未知容器')
  );
  assert.ok(mp4Src.includes('extractEmbeddedMp3'), 'MP4 分支缺少 MPEG 音轨回退');

  // 降级链不得按容器白名单过滤：Ogg/FLAC 等容器里装 MP3 的情况同样要能救回
  assert.ok(!app.includes("info.container === 'wav' || info.container === 'mp3' ||"),
    '兜底链不得用容器白名单挡住切片提取');

  // 用户可见文案与诊断可观测性
  assert.ok(app.includes('容器内 MP3 切片'), '缺少切片解码的来源标签');
  assert.ok(app.includes('★ 容器内切片'), '诊断面板缺少切片信息行');
});

test('导入控件覆盖 mov/mp4，解码基准优先取音频轨时长（V0.5.3）', () => {
  const tpl = read('index.template.html');
  const accept = (tpl.match(/id="fileInput"[^>]*accept="([^"]*)"/) || [])[1] || '';
  assert.ok(accept.includes('.mov'), 'accept 必须包含 .mov（iOS 录屏文件）');
  assert.ok(accept.includes('.mp4'), 'accept 必须包含 .mp4');
  assert.ok(accept.includes('.m4v'), 'accept 必须包含 .m4v');
  // mov 的 MIME 是 video/quicktime，只有 audio/* 匹配不到，部分系统选择器会过滤掉
  assert.ok(accept.includes('video/quicktime'), 'accept 必须包含 video/quicktime');
  assert.ok(accept.includes('video/mp4'), 'accept 必须包含 video/mp4');

  assert.ok(app.includes('mp4AudioTrackDuration'), '解码基准应优先使用音频轨时长');
  assert.ok(app.includes("sniffDur.container === 'mp4'"), '仅对 mp4/mov 容器使用该基准');
});

test('mp4/mov 内置优先解码：AAC 解封装 → 切片 → 回退平台（V0.5.3）', () => {
  assert.ok(app.includes('var preFb = null'), '缺少内置预解码变量');
  assert.ok(app.includes("sniffPre.container === 'mp4'"), '只对 mp4/mov 做内置优先');
  const i1 = app.indexOf('preFb = await fallbackDecodeAac');
  const i2 = app.indexOf('preFb = await extractEmbeddedMp3');
  assert.ok(i1 > 0, '应先试 AAC 解封装');
  assert.ok(i2 > i1, 'AAC 失败后应接着试切片提取');
  assert.ok(app.includes('preSec < trueDur * 0.97'), '内置结果明显偏短时必须回退平台');
  assert.ok(app.includes('for (var att = 0; !preFb && att < MAX_ATTEMPTS; att++)'),
    '内置成功时不得再走平台解码/重试');
  assert.ok(app.includes('var fb = preFb'), '降级链应复用已解好的结果，避免重复解码');
});

/* ---------- 5. Android 微信 / QQ 内置浏览器强提示（V0.8.2） ---------- */
test('四个页面都接入提示脚本，构建产物内联后无残留', () => {
  ['index.template.html', 'guide.html', 'convert.html', 'compat.html'].forEach((p) => {
    assert.strictEqual(read(p).split('/*HINT*/').length - 1, 1, p + ' 应恰好一个提示占位符');
  });
  ['dist/index.html', 'dist/guide.html', 'dist/convert.html', 'dist/compat.html'].forEach((p) => {
    const out = read(p);
    assert.ok(out.includes('amlBrowserHint'), p + ' 未内联提示脚本');
    assert.ok(!out.includes('/*HINT*/'), p + ' 残留占位符');
  });
  assert.ok(read('tools/build.js').includes("'src/browser-hint.js'"), '构建链需内联该脚本');
});

test('提示脚本保持 ES5，且不含会提前闭合标签的序列', () => {
  [/=>/, /\bconst\s/, /\blet\s/, /`/].forEach((bad) => {
    assert.ok(!bad.test(hint), '提示脚本不能含 ES6+ 语法 ' + bad);
  });
  ['</script', '</style', '<script'].forEach((s) => {
    assert.ok(!hint.toLowerCase().includes(s), '内联脚本不能含 ' + s);
  });
});

test('只在 Android + 微信/QQ 内置环境触发，Chrome / Edge 不受影响', () => {
  assert.ok(hint.includes('var isAndroid = /Android/i.test(ua);'), '必须先判定 Android');
  assert.ok(hint.includes('var shouldWarn = force || (isAndroid && (inWeChat || inQQ));'),
    '触发条件必须是 Android 且命中微信/QQ，不能只凭 Android UA');
  assert.ok(hint.includes('MicroMessenger|wxwork'), '缺少微信/企业微信标识');
  assert.ok(hint.includes('V1_AND_SQ_|V1_IPH_SQ_'), '缺少 QQ 应用标识');
  assert.ok(hint.includes('qqStandalone') && hint.includes('!qqStandalone'),
    '必须排除独立的 QQ 浏览器，同时不能误伤 MQQBrowser 的 QQ 内置');
  assert.ok(!/Chrome\//.test(hint) && !/EdgA\//.test(hint),
    '不应把 Chrome / Edge 也纳入命中规则');
  assert.ok(hint.includes('if (!force && !mainPage()) return'), '子页面不应弹遮罩');
});

test('强提示界面：警告标识 + 品牌蓝主操作 + 可点继续', () => {
  [
    '当前浏览器可能无法正常支持部分音频处理功能。',
    '建议使用 Microsoft Edge 或 Google Chrome 打开本页面，以获得更好的兼容性。',
    '点击', '右上角菜单。', '选择「在浏览器中打开」。', '选择 Edge 或 Chrome。',
    '更换浏览器可改善兼容性；能否使用全部功能仍取决于设备与系统版本。',
    '复制页面链接', '我知道风险，仍然继续', '建议更换浏览器打开'
  ].forEach((s) => {
    assert.ok(hint.includes(s), '缺少文案 ' + s);
  });
  assert.ok(hint.includes("'aml-gate-badge'"), '缺少小面积警告标识');
  assert.ok(hint.includes("setAttribute('role', 'dialog')") && hint.includes("'aria-modal', 'true'"),
    '强提示应为对话框语义');
  assert.ok(hint.includes("continueBtn.onclick = closeGate"), '继续按钮必须真实可点');
  assert.ok(!hint.includes('disabled = true') && !hint.includes('.disabled'),
    '继续按钮不得伪装成禁用状态');
});

test('继续后本次页面不再弹，刷新重新检测（不写任何存储）', () => {
  assert.ok(hint.includes('var continued = false;'));
  assert.ok(hint.includes('continued = true;'));
  assert.ok(!hint.includes('sessionStorage.setItem') && !hint.includes('localStorage.setItem'),
    '不能用存储记住继续，否则刷新不会再提示');
  assert.ok(hint.includes('html.aml-gate-open'), '遮罩期间需锁背景滚动');
});

test('复制链接有降级通道，预览参数不进复制内容', () => {
  ['navigator.clipboard', 'legacyCopy', 'execCommand(', 'showUrl', 'pageUrl',
    'amlhint=1', '再试一次', '长按上面的地址手动复制'].forEach((s) => {
    assert.ok(hint.includes(s), '缺少 ' + s);
  });
  assert.ok(hint.includes('^amlhint=1$'), '复制的 URL 必须剔除预览参数');
  assert.ok(!hint.includes('window.open('), '不得尝试强制打开外部浏览器');
});

test('明暗两套跟随 data-theme，按钮点击区不小于 48px', () => {
  assert.ok(hint.includes(':root[data-theme="dark"] .aml-gate-card'));
  assert.ok(!hint.includes('@media (prefers-color-scheme') &&
    !hint.includes('prefers-color-scheme: dark'),
    '深色必须走 data-theme，否则强制浅色会被系统深色覆盖');
  assert.ok(hint.includes('min-height:50px'));
  assert.ok(hint.includes('min-height:48px'), '窄屏兜底仍需 48px 点击区');
  assert.ok(hint.includes('var(--btn-fill,#007AFF)') && hint.includes('var(--fill,#F2F2F7)'),
    '主按钮与次级按钮需走语义变量并带字面值兜底');
});

/* ---------- 8. 全面审查修复的回归契约 ---------- */
test('合并中禁止入列新片段，且 OPFS 初始化在 try 内', () => {
  const eq = app.slice(app.indexOf('function enqueueFiles('), app.indexOf('function pumpQueue('));
  assert.ok(eq.includes('if (state.busy)'), 'enqueueFiles 缺少 busy 守卫');
  const busy = app.slice(app.indexOf('function setBusy('), app.indexOf('function decodingCount('));
  assert.ok(busy.includes('btnImportAny') && busy.includes("$('fileInputAny').disabled"),
    'setBusy 必须同时锁住兼容模式入口');
  const sm = app.slice(app.indexOf('async function streamMerge('), app.indexOf('function encodeM4AScheduled('));
  const tryPos = sm.indexOf('try {');
  const ratePos = sm.indexOf('pickTargetRate(segs.map');
  assert.ok(tryPos >= 0 && ratePos > tryPos,
    '依赖 seg.pcm 的初始化必须在 try 内，否则 sink.abort 不执行');
});

test('MP4 解封装计数有上界，恶意文件不能卡死主线程', () => {
  const core = read('src/audio-core.js');
  assert.ok(core.includes('frameCount > bytes.length'), 'stsz 帧数上界缺失');
  assert.ok(core.includes('cnt > room'), 'stco/co64 计数上界缺失');
  assert.ok(core.includes('scCount > Math.floor'), 'stsc 计数上界缺失');
  assert.ok(core.includes('itemSize === 4 ? u32'), 'fullEntries 的 itemSize 分支错误未修');
  assert.ok(core.includes("num('gapSec', 0, 3600)"), 'gapSec 缺少上界');
});

test('M4A 有墙钟兜底且按格式选择 MIME', () => {
  const m4 = app.slice(app.indexOf('function encodeM4AScheduled('), app.indexOf('async function doMerge()'));
  assert.ok(m4.includes('wallStart') && m4.includes('wallLimit'),
    'M4A 进度必须加真实时间兜底，防止 AudioContext 挂起时录制不停');
  const mime = app.slice(app.indexOf('function mimeCandidates('), app.indexOf('function pickMimeType('));
  assert.ok(mime.indexOf("state.format === 'm4a'") < mime.indexOf('isIOSDevice()'),
    'M4A 输出时 mp4 MIME 必须优先于 webm');
  assert.ok(app.includes('if (state.busy) return; // 合并中试听会覆盖进度/取消提示'),
    '试听缺少 busy 守卫');
});

test('文档在线链接带 sharecode，按钮文案无旧名残留', () => {
  const rd = read('README.md'), use = read('使用说明.md'), gd = read('guide.html');
  assert.ok(!rd.includes('host/)') && rd.includes('sharecode=D4YMBOSNDJ'),
    'README 在线链接必须带 sharecode');
  assert.ok(use.includes('sharecode=D4YMBOSNDJ'), '使用说明在线链接必须带 sharecode');
  assert.ok(!/分享 \/ 下载/.test(gd), 'guide.html 仍含旧按钮名');
  assert.ok(!app.includes('请再点一次「分享 / 下载」'), 'app.js 仍含旧按钮名');
});

test('构建与服务层修补：清单完整、错误不外泄、ES5 检查增强', () => {
  const push = read('tools/github-push.js'), serve = read('tools/serve.js'), build = read('tools/build.js');
  for (const f of ['browser-hint.js', 'doc.css', 'aac-decoder.min.js', 'test/ui.test.js']) {
    assert.ok(push.includes(f), 'github-push 回退清单缺少 ' + f);
  }
  assert.ok(serve.includes("写入失败（服务端已记录详细错误）"), '写入错误仍外泄内部信息');
  assert.ok(serve.includes('req.setTimeout(120000)'), '服务缺少连接超时');
  assert.ok(build.includes('\\bclass\\s'), 'ES5 检查未增强');
  assert.ok(!build.includes('replaceAll'), 'build.js 仍依赖 replaceAll（需 Node>=15）');
});


/* ---------- 9. 结果重命名契约 ---------- */
test('默认文件名为当日日期，不含 merge 等字样', () => {
  assert.ok(app.includes('function todayDate()'), '缺少当日日期函数');
  assert.ok(/return d\.getFullYear\(\) \+ '-' \+ p\(d\.getMonth\(\) \+ 1\)/.test(app),
    '日期格式必须是 YYYY-MM-DD');
  assert.ok(app.includes('var base = custom || todayDate();'), '默认名应取当日日期');
  assert.ok(!/merged-[\s\S]{0,20}nowStamp/.test(app), '仍存在 merged- 前缀的导出文件名');
  // 导出通道必须统一使用统一入口
  // 函数定义 1 处 + 下载 / 分享 / 保存链接调用 3 处
  assert.strictEqual((app.match(/resultFileName\(ext\)/g) || []).length, 4,
    '下载 / 分享 / 保存链接三处都应使用统一命名函数');
});

test('结果区有重命名输入框，文件名做跨平台清洗与重复扩展名剥离', () => {
  assert.ok(html.includes('id="resultName"'), '模板缺少重命名输入框');
  assert.ok(html.includes('id="resultNameExt"'), '模板缺少扩展名提示');
  assert.ok(app.includes('function sanitizeResultBaseName(raw, ext, fallback)') &&
    app.includes('function truncateUtf8Bytes(str, maxBytes)'), '缺少文件名清洗/截断函数');
  assert.ok(app.includes("base.replace(/[\\\\/:*?\"<>|\\x00-\\x1f\\x7f]/g, '_')"),
    '未过滤文件系统非法字符（含 DEL）');
  assert.ok(app.includes('var extRe = /\\.(wav|mp3|m4a|aac|webm|ogg|flac)$/i;'), '未剥离重复扩展名');
  assert.ok(app.includes("base = base.replace(/[. ]+$/g, '').trim();"), '未去除尾部点与空格');
  assert.ok(app.includes("if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\\..*)?$/i.test(base)) base = '_' + base;"),
    '未处理 Windows 保留设备名');
  assert.ok(app.includes('var maxBytes = 255 - (cleanExt.length + 1);'), '缺少 255 字节上限');
  assert.ok(app.includes("$('resultName').value = todayDate();"), '合并完成未复位为当日日期');
  assert.ok(css.includes('.name-row input'), '缺少重命名输入框样式');
});

/* ---------- 10. 整体复制 / 打乱顺序（V0.6.0） ---------- */
test('模板提供整体复制 ×5 / ×10 与打乱顺序，且位于列表上方', () => {
  ['btnDup5', 'btnDup10', 'btnShuffle'].forEach((id) => {
    assert.ok(html.includes('id="' + id + '"'), '缺少 #' + id);
  });
  // 按钮必须在片段列表之上：复制后列表变长，连点不应被推到屏幕外
  assert.ok(html.indexOf('id="btnDup10"') < html.indexOf('id="segmentList"'),
    '整体复制按钮应位于列表上方');
  assert.ok(css.includes('.card-tools'), '缺少工具条样式');
});

test('整体复制按原顺序重复，副本共享 PCM 且不重复入队解码', () => {
  const fn = app.slice(app.indexOf('function duplicateAll('), app.indexOf('function shuffleSegments('));
  assert.ok(/for \(var pass = 0; pass < times; pass\+\+\)/.test(fn),
    '必须按遍数生成 A B C A B C…，而不是把副本整块堆在末尾');
  assert.ok(fn.includes('makeSegmentCopy'), '副本应走统一的零拷贝构造函数');
  assert.ok(fn.includes('MAX_SEGMENTS'), '缺少段数上限，反复 ×10 会拖死标签页');
  assert.ok(!fn.includes('decodeQueue.push'), '副本不应自带解码队列项（否则 ×10 会解 10 遍）');
  const mk = app.slice(app.indexOf('function makeSegmentCopy('), app.indexOf('function copySegment('));
  assert.ok(/pcm:\s*seg\.pcm/.test(mk), '副本必须共享原件 PCM 引用');
  assert.ok(mk.includes('trimStart'), '副本必须继承剪切范围');
});

test('打乱顺序保证顺序确实改变，并保持解码失败片段在末尾', () => {
  const fn = app.slice(app.indexOf('function shuffleSegments('), app.indexOf('function resetTrim('));
  assert.ok(fn.includes('Math.random'), '未使用随机洗牌');
  assert.ok(fn.includes('attempt < 6'), '缺少"洗回原序则重试"的兜底');
  assert.ok(fn.includes('failed'), '解码失败片段应固定排末尾');
  assert.ok(app.includes("$('btnShuffle').addEventListener('click', shuffleSegments)"),
    '打乱按钮未绑定');
  assert.ok(app.includes("$('btnDup5').addEventListener('click', function () { duplicateAll(5); })"),
    '×5 按钮未绑定');
  assert.ok(app.includes("$('btnDup10').addEventListener('click', function () { duplicateAll(10); })"),
    '×10 按钮未绑定');
});

test('合并中锁定整体复制与打乱，避免输出顺序与界面不一致', () => {
  const busy = app.slice(app.indexOf('function setBusy('), app.indexOf('function decodingCount('));
  ['btnDup5', 'btnDup10', 'btnShuffle'].forEach((id) => {
    assert.ok(busy.includes(id), 'setBusy 未禁用 ' + id);
  });
});

test('同源副本只解码一次，且内存估算按共享去重', () => {
  const ensure = app.slice(app.indexOf('async function ensureAllDecoded('),
    app.indexOf('function estimateMergeBytes('));
  assert.ok(ensure.includes('pcmByBlob'), '缺少按 blob 去重的解码缓存');
  assert.ok(ensure.includes('pcmByBlob.get(seg.blob)'), '同源片段未复用已解 PCM');
  const est = app.slice(app.indexOf('function estimateMergeBytes('), app.indexOf('function streamMerge('));
  assert.ok(est.includes('countedPcm') && est.includes('countedBlob'),
    '内存估算未对共享 PCM / 同一源文件去重');
});

/* ---------- 11. 面向"零基础用户"的界面契约（V0.7.0） ---------- */
test('首屏给出三步导览，且三张卡片与之对应', () => {
  assert.ok(html.includes('class="quick-steps"'), '缺少顶部三步导览');
  const steps = (html.match(/<li><b aria-hidden="true">\d<\/b><span>/g) || []).length;
  assert.strictEqual(steps, 3, '三步导览应恰好 3 项，实际 ' + steps);
  assert.strictEqual((html.match(/class="card step-card/g) || []).length, 3, '应有 3 张步骤卡片');
  ['导入音频', '重复与排序', '输出音频'].forEach((t) => {
    assert.ok(html.includes(t), '缺少步骤标题：' + t);
  });
});

test('每个片段的操作按钮写中文，不靠图标猜', () => {
  assert.ok(app.includes("'▶ 试听'") && app.includes("'✂ 剪切'"),
    '试听/剪切按钮必须有中文标签');
  assert.ok(app.includes("'⧉ 复制'") && app.includes("'✕ 删除'"),
    '复制/删除按钮必须有中文标签');
  assert.ok(!app.includes("el('button', 'icon-btn"), '不应再生成纯图标按钮');
  assert.ok(css.includes('.seg-act'), '缺少行内按钮样式');
  assert.ok(html.includes('点击片段右侧按钮'), '列表需要有按钮说明');
});

test('技术选项默认折叠，不挡主流程', () => {
  assert.match(html, /<details class="adv">/, '高级设置应放在 details 里');
  assert.ok(!/<details class="adv" open/.test(html), '高级设置不能默认展开');
  assert.ok(html.indexOf('id="bitrateRow"') > html.indexOf('<details class="adv">'),
    '位率等选项必须收进高级设置');
  assert.match(html, /id="btnDownload"[^>]*>保存到设备</, '保存按钮文案应为「保存到设备」');
});

test('底栏常驻"现在该点什么"，拒绝原因显示在底栏', () => {
  assert.ok(html.includes('id="coach"'), '缺少底栏引导语元素');
  assert.ok(html.includes("id=\"coach\">请先导入音频"), 'coach 需要初始文案');
  assert.ok(app.includes('function updateCoach()'), '缺少引导语计算函数');
  assert.ok(app.includes('function flashCoach('), '缺少底栏临时提示');
  assert.ok(app.includes('function refuse(') && app.includes('flashCoach(msg, true)'),
    '拒绝操作必须同时显示在底栏');
  assert.ok(app.includes('clearCoachFlash()'), '列表变化后应清掉过期提示');
  assert.ok(css.includes('.coach-error'), '缺少底栏错误态样式');
  // 进度百分比同步到底栏：进度条在页面下方，按完按钮常看不到
  assert.ok(app.includes("'正在合成 · ' + Math.round(p * 100) + '%'"),
    '合成进度应同步到底栏');
});

test('术语统一：旧称不得回流（V0.7.0 文案方案）', () => {
  // 统一用「重复 / 随机排序 / 合成 / 试听 / 保存 / 分享」
  ['变长', '打乱', '存到手机', '发给别人', '下载到设备', '合并为 MP3'].forEach((w) => {
    assert.ok(!html.includes(w), 'HTML 仍有旧称：' + w);
    assert.ok(!app.includes(w), 'app.js 仍有旧称：' + w);
  });
  // 关键按钮与新术语必须成对出现
  ['重复 5 次', '重复 10 次', '随机排序', '合成一个文件', '保存到设备'].forEach((w) => {
    assert.ok(html.includes(w), 'HTML 缺少新文案：' + w);
  });
});

/* ---------- 12. 三态主题（V0.8.0） ---------- */
test('三态主题：data-theme + 持久化 + 首屏前置脚本', () => {
  assert.ok(html.includes('id="themeGroup"'), '缺少外观切换控件');
  ['auto', 'light', 'dark'].forEach((v) => {
    assert.ok(html.includes('data-theme-opt="' + v + '"'), '缺少外观选项 ' + v);
  });
  // 主题脚本必须在样式表之前，否则首屏会先按错误配色渲染一帧
  assert.ok(html.indexOf('/*THEME*/') < html.indexOf('/*STYLES*/'),
    '主题脚本必须早于样式表');
  assert.ok(html.indexOf('/*THEME*/') < html.indexOf('/*GUARD*/'),
    '主题脚本必须早于 boot-guard');
  assert.ok(app.includes('function syncThemeButtons('), '缺少外观选中态同步');
  assert.ok(app.includes("localStorage.setItem('aml-theme'"), '主题偏好必须持久化');
  assert.ok(css.includes(':root[data-theme="dark"]'), '缺少 data-theme 深色覆盖');
  assert.ok(!css.includes('@media (prefers-color-scheme: dark)'),
    '样式表不应再依赖媒体查询判色（强制主题会失效）');
});

/* ---------- 13. 导入性能（V0.8.3） ---------- */
test('导入性能：WAV 头时长、两路解码、渲染合并与解码器串行', () => {
  const core = read('src/audio-core.js');
  assert.ok(core.includes('function wavDurationSec('), '核心层缺少 WAV 头时长推算');
  assert.ok(app.includes('AudioCore.wavDurationSec(headBytes'), 'WAV 应直接用文件头算时长');
  assert.ok(app.includes('var DECODE_MAX = 2;'), '解码应允许两路并发');
  assert.ok(app.includes('var DECODE_PCM_BUDGET'), '并发必须有内存预算');
  assert.ok(app.includes('function estimateDecodeBytes('), '缺少解码内存估算');
  assert.ok(app.includes('function scheduleListRender('), '缺少列表渲染合并');
  assert.ok(app.includes('function withWasmLock('), '内置解码器必须串行排队');
  assert.ok(!app.includes('decodeRunning'), '旧的串行标志应移除');
  assert.ok(app.includes('var a = new Audio();'), '时长探测必须用独立元素，否则并发串台');
});

/* ---------- 14. V0.8.3 复审修补 ---------- */
test('复审修补：延迟渲染不得清掉成品、AAC 解码器按 ASC 分键、校正时长按帧数算', () => {
  /* ① scheduleListRender 的 80ms 延迟重建，若在合成结束后才执行，
   *    会走 renderList() → hideResult()，把刚生成的成品整块清掉
   *    （实测每次「再次合成」必现）。同步重建必须撤销排队的那一次。 */
  const rlStart = app.indexOf('function renderList(keepResult)');
  const rlEnd = app.indexOf('function segMetaText(');
  assert.ok(rlStart > 0 && rlEnd > rlStart, '找不到 renderList 函数体');
  const renderListBody = app.slice(rlStart, rlEnd);
  assert.ok(/if \(segDrag\) \{ pendingRender = true; return; \}/.test(renderListBody),
    '拖拽期间的推迟渲染不能被破坏');
  const dragIdx = renderListBody.indexOf('pendingRender = true; return;');
  const cancelIdx = renderListBody.indexOf('clearTimeout(listRenderTimer)');
  assert.ok(cancelIdx > dragIdx, '同步重建必须在拖拽提前返回之后撤销排队渲染');
  assert.ok(renderListBody.indexOf('listRenderDirty = false;') > dragIdx,
    '同步重建必须同时清掉脏标记');

  /* ② faad2 实例的 ASC 在构造时固定：绑定 ASC 的实例不能解 ADTS，
   *    未绑定 ASC 的实例解 MP4 裸帧会错。缓存必须按 ASC 分键。 */
  assert.ok(app.includes('function ascCacheKey('), '缺少 ASC 缓存键函数');
  assert.ok(app.includes('aacDecoders.has(key)'), 'AAC 解码器必须按 ASC 复用');
  assert.ok(!app.includes('if (aacDecoderPromise) return aacDecoderPromise;'),
    '不得再用单一实例缓存覆盖所有 AAC 配置');
  assert.ok(app.includes('aacDecoderOrder') && app.includes('AAC_DECODER_CACHE'),
    '多配置缓存必须有上限（wasm 实例不自动回收）');

  /* ③ 采样率校正后时长 = 帧数 ÷ 新采样率；比例写反会让校正过的片段被报短。 */
  assert.ok(app.includes('declaredDur * (audioBuf.sampleRate / decRate)'),
    '校正后的时长必须按 原率/新率 换算');
  assert.ok(!app.includes('declaredDur * (decRate / audioBuf.sampleRate)'),
    '旧的反向比例不得回流');

  /* ④ pcm 被释放后采样率不能丢，否则合计/体积显示会与实际产物不符。 */
  assert.ok(app.includes('else if (s.sampleRate > 0) rates.push(s.sampleRate);'),
    'estimateTargetRate 必须回退到解码时记录的采样率');

  /* ⑤ 逐行复制也要受 MAX_SEGMENTS 约束。 */
  const copyBody = app.slice(app.indexOf('function copySegment('), app.indexOf('/** 整体复制'));
  assert.ok(/MAX_SEGMENTS/.test(copyBody), '单段复制必须有段数上限');
});

/* ---------- 14. 补够时长与默认音量统一（V1.0.0） ---------- */
test('模板提供「补够 40 / 60 分钟」按钮，且位于片段列表上方', () => {
  ['btnFill40', 'btnFill60'].forEach((id) => {
    assert.ok(html.includes('id="' + id + '"'), '缺少 #' + id);
  });
  assert.ok(html.includes('补够 40 分钟') && html.includes('补够 60 分钟'), '缺少补够按钮文案');
  assert.ok(html.indexOf('id="btnFill40"') < html.indexOf('id="segmentList"'),
    '补够按钮应位于列表上方，列表变长后仍可直接点到');
});

test('补够逻辑：零拷贝追加、收尾副本使用完整原文件、受 500 段上限约束', () => {
  const start = app.indexOf('function fillToMinutes(');
  const end = app.indexOf('function shuffleSegments(');
  assert.ok(start > 0 && end > start, '未找到 fillToMinutes 函数');
  const fn = app.slice(start, end);
  assert.ok(fn.includes('segEffectiveDuration'), '补够必须按剪切后的有效时长计算');
  assert.ok(fn.includes('makeSegmentCopy'), '必须复用零拷贝副本，不能重新解码');
  assert.ok(fn.includes('copy.trimStart = null') && fn.includes('copy.trimEnd = null'),
    '最后一个副本必须使用完整原文件（清空剪切范围）');
  assert.ok(fn.includes('idx === plan.length - 1'), '必须只对收尾副本清空剪切范围');
  assert.ok(fn.includes('MAX_SEGMENTS') && fn.includes('plan.length >= room'),
    '补够必须在改动列表前检查 500 段上限');
  assert.ok(!fn.includes('decodeQueue.push'), '补够追加的副本不应重复入解码队列');
  assert.ok(app.includes("$('btnFill40').addEventListener('click', function () { fillToMinutes(40); })"),
    '40 分钟按钮未绑定');
  assert.ok(app.includes("$('btnFill60').addEventListener('click', function () { fillToMinutes(60); })"),
    '60 分钟按钮未绑定');
  const busy = app.slice(app.indexOf('function setBusy('), app.indexOf('function decodingCount('));
  assert.ok(busy.includes('btnFill40') && busy.includes('btnFill60'), '合成中必须禁用补够按钮');
});

test('「统一各片段音量」默认开启（仍可手动关闭）', () => {
  assert.ok(/<input type="checkbox" id="normalizeChk" checked>/.test(html),
    'normalizeChk 必须默认带 checked，且仍由用户手动控制');
});

/* ---------- 15. V1.1.0 UI 全面优化 ---------- */
test('V1.1.0 头部精简但保留品牌、三步导览与隐私承诺', () => {
  assert.ok(!html.includes('class="app-intro"'), '移除额外说明段落');
  assert.ok(html.includes('本地处理 · 文件不会上传'), '隐私承诺保留');
  assert.ok(html.includes('使用指南'), '使用指南入口保留');
  assert.match(html, /class="privacy-chip"/);
});

test('V1.1.0 第 2 步批量操作按 重复/补足/顺序 分组，随机排序降权', () => {
  assert.strictEqual((html.match(/class="tool-label"/g) || []).length, 3);
  ['重复', '补足', '顺序'].forEach((t) => assert.ok(html.includes('>' + t + '</span>'), '缺少分组标签 ' + t));
  assert.strictEqual((html.match(/class="tool-tile"/g) || []).length, 4);
  assert.match(html, /class="tool-tile tool-tile-quiet" id="btnShuffle"/);
  assert.ok(html.includes('class="tool-note"'), '操作说明改为轻量文字');
  assert.ok(!html.includes('总时长 ×5') && !html.includes('<span>末段使用完整原文件</span>'), '去掉按钮上的重复副标题');
  assert.ok(css.includes('.tool-row') && css.includes('.tool-tile-quiet') && css.includes('.tool-note'));
});

test('V1.1.0 第一步主次分明，兼容入口与录音状态保留', () => {
  assert.ok(html.includes('class="btn secondary btn-record"'), '录音改为中性次要按钮');
  assert.match(html, /id="btnImport"[^>]*for="fileInput"[^>]*role="button" tabindex="0"/);
  assert.match(html, /id="fileInput"[^>]*tabindex="-1"/);
  assert.match(html, /id="btnImportAny"[^>]*role="button" tabindex="0"/);
  assert.ok(app.includes("bindFileKeyboard('btnImport', 'fileInput')") &&
    app.includes("bindFileKeyboard('btnImportAny', 'fileInputAny')"), '键盘触发导入/兼容入口需绑定');
  assert.ok(app.includes("$('recIndicator').classList.add('is-recording')") &&
    app.includes("$('recIndicator').classList.remove('is-recording')"), '录音指示器需显隐切换');
  assert.ok(css.includes('.rec-indicator.is-recording') && css.includes('.alt-import'));
});

test('V1.1.0 高级设置区分音频输出与界面外观，无嵌套灰底', () => {
  assert.strictEqual((html.match(/class="opt-section"/g) || []).length, 2);
  assert.ok(html.indexOf('音频输出') < html.indexOf('id="themeGroup"') &&
    html.indexOf('界面外观') < html.indexOf('id="themeGroup"'), '外观分组标题需位于主题控件之前');
  assert.ok(html.indexOf('id="formatGroup"') < html.indexOf('界面外观'), '格式控件属于音频输出分组');
  const cssAdv = css.slice(css.indexOf('.adv-group'), css.indexOf('.opt-section'));
  assert.ok(!/background:\s*var\(--fill\)/.test(cssAdv), '高级设置分组不再使用大块灰底');
  assert.ok(css.includes('.opt-section-title'));
});

test('V1.1.0 触控尺寸、600px 列表断点；版本号与 package.json 保持一致', () => {
  assert.match(css, /\.tool-tile\s*\{[^}]*min-height:\s*48px/s);
  assert.match(css, /\.seg-act\s*\{[^}]*min-height:\s*44px/s);
  assert.match(css, /@media \(min-width:\s*600px\)\s*\{\s*li\.seg\s*\{[^}]*grid-template-columns:\s*28px minmax\(0, 1fr\) auto/s,
    '列表行需到 600px 才并排，避免 560px 剪切滑杆被挤窄');
  assert.strictEqual(pkg.version, '1.2.0');
  assert.ok(read('src/audio-core.js').includes("APP_VERSION = '1.2.0'"));
});

test('V1.1.0 纯 UI 状态修补：剪切同步、失败态禁合成、分享采用重命名', () => {
  const refresh = app.slice(app.indexOf('function refreshSegRow('), app.indexOf('function trimTargetFrom('));
  assert.ok(refresh.includes('input === document.activeElement') &&
    refresh.includes("input.dataset.trim === 'start' ? start : end"), '滑杆与数字框需互为镜像');
  const mergeBtn = app.slice(app.indexOf('function updateMergeButton('), app.indexOf('function cancelMerge('));
  assert.ok(mergeBtn.includes('hasFailed') &&
    mergeBtn.includes('state.segments.length === 0 || hasFailed'), '存在失败片段时禁用合成按钮');
  const coach = app.slice(app.indexOf('function updateCoach('), app.indexOf(' * 渲染片段列表'));
  assert.ok(coach.includes('有片段无法读取，请删除后再合成') &&
    coach.includes("classList.add('coach-error')"), '失败原因需在底栏显示');
  assert.ok(app.includes('var file = new File([src], filename, { type: mime });'),
    '系统分享必须使用当前重命名');
  assert.ok(app.includes("$('listCount').textContent = state.segments.length + ' 段 · 合计 ' + fmtTime(totalDuration());"),
    '列表标题栏显示数量与总时长');
});

/* ---------- 16. 「↓ 跳至底部」辅助导航 ---------- */
test('跳至底部：列表标题栏包含标题/数量总时长/轻量辅助按钮', () => {
  const headAt = html.indexOf('id="listHead"');
  const btnAt = html.indexOf('id="btnJumpBottom"');
  assert.ok(headAt > 0 && btnAt > headAt && btnAt < html.indexOf('id="segmentList"'), '按钮应在列表标题栏、片段列表之前');
  assert.ok(!html.includes('<span class="count" id="listCount">'), '旧卡片头数量块应移除');
  assert.ok(html.indexOf('id="listCount"') > headAt && html.indexOf('id="listCount"') < btnAt, '数量与总时长位于标题栏左侧');
  assert.ok(html.indexOf('<h3 class="list-title">音频片段</h3>') > headAt);
  assert.match(html, /<button class="jump-bottom" id="btnJumpBottom" type="button" aria-label="跳转到最后一个音频片段" aria-controls="segmentList" hidden>↓ 跳至底部<\/button>/);
  assert.ok(btnAt < html.indexOf('id="actionBar"'), '辅助按钮不放入底部固定操作栏');
  assert.ok(btnAt > html.indexOf('id="btnFill60"'));
});

test('跳至底部：CSS 轻量辅助样式、44px 点击区与不改造整页滚动', () => {
  const jumpCss = css.slice(css.indexOf('.jump-bottom'), css.indexOf('.list-legend'));
  assert.match(jumpCss, /min-height:\s*44px/);
  assert.match(jumpCss, /background:\s*transparent/);
  assert.match(jumpCss, /color:\s*var\(--act-ink\)/);
  assert.ok(!/position:\s*fixed/.test(jumpCss), '辅助按钮不得悬浮固定');
  assert.match(css, /@media \(min-width:\s*600px\)[\s\S]*?\.jump-bottom\s*\{[^}]*min-height:\s*36px/,
    '桌面端降低视觉权重');
  const ulCss = css.slice(css.indexOf('ul.seg-list'), css.indexOf('ul.seg-list li.empty'));
  assert.ok(!/overflow-y|max-height|(^|[^-])height:/.test(ulCss), '不得给片段列表加固定高度或独立滚动条');
});

test('跳至底部：只滚动到最后一个有效片段，且不改数据/顺序/列表', () => {
  const fn = app.slice(app.indexOf('function findJumpTarget('), app.indexOf('   * 渲染片段列表。'));
  assert.ok(fn.includes("li.classList.contains('seg') && !li.classList.contains('failed')"), '目标需跳过末尾失败行');
  assert.ok(fn.includes('for (var i = ul.children.length - 1; i >= 0; i--)'), '需从列表末尾向前找有效片段');
  assert.ok(fn.includes("target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' })"),
    '按减弱动态切换平滑/即时滚动');
  assert.ok(fn.includes("matchMedia('(prefers-reduced-motion: reduce)')"));
  assert.ok(fn.includes("window.addEventListener('scroll', scheduleJumpCheck") &&
    fn.includes("window.removeEventListener('scroll', scheduleJumpCheck"), '滚动监听需按目标生命周期挂载与清理');
  assert.ok(fn.includes('window.requestAnimationFrame') && fn.includes('cancelJumpCheck()'),
    '高频滚动检查需 rAF 合并并可取消');
  const jumpFn = app.slice(app.indexOf('function jumpToLastSegment('), app.indexOf('   * 渲染片段列表。'));
  assert.ok(!/state\.segments\s*=|state\.segments\.(push|splice|sort|pop|shift)|renderList\(|doMerge\(|enqueueFiles\(/.test(jumpFn),
    '跳转函数不得改数据、重排或重建列表');
  assert.ok(app.includes("$('btnJumpBottom').addEventListener('click', jumpToLastSegment)"), '按钮需绑定真实点击处理');
});

test('跳至底部：随列表重建同步、空/全失败隐藏并清理监听', () => {
  const rl = app.slice(app.indexOf('function renderList(keepResult)'), app.indexOf('function segMetaText('));
  assert.ok(rl.includes("$('listHead').hidden = noSeg;"), '空列表时隐藏列表标题栏');
  assert.ok((rl.match(/syncJumpButton\(\);/g) || []).length >= 2, '空列表分支与完整重建末尾都需同步按钮状态');
  assert.ok(rl.includes("$('listCount').textContent = state.segments.length + ' 段 · 合计 ' + fmtTime(totalDuration());"));
  const sync = app.slice(app.indexOf('function syncJumpButton()'), app.indexOf('function backToTop('));
  assert.ok(sync.includes('if (!jumpTargetLi)') && sync.includes("$('btnJumpBottom')") &&
    sync.includes("$('btnBackTop')") && sync.includes('setJumpListeners(false)'),
    '无有效跳转目标时隐藏跳至底部；列表为空时同时隐藏回到顶部并解绑监听');
  assert.ok(!sync.includes('renderList('), '按钮状态更新不能触发列表重建');
});

/* ---------- 17. 「↑ 回到顶部」辅助导航 ---------- */
test('回到顶部：列表底部轻量按钮与 44px/36px 响应式点击区', () => {
  const footAt = html.indexOf('id="listFoot"');
  const clearAt = html.indexOf('id="btnClear"');
  const topAt = html.indexOf('id="btnBackTop"');
  assert.ok(footAt > html.indexOf('id="segmentList"') && clearAt > footAt && topAt > clearAt, '按钮位于列表底部、清空列表右侧');
  assert.ok(topAt < html.indexOf('id="actionBar"'), '不放入底部固定操作栏');
  assert.match(html, /<button class="btn-quiet btn-clear-list" id="btnClear" type="button">清空列表<\/button>/);
  assert.match(html, /<button class="btn-quiet btn-back-top" id="btnBackTop" type="button" aria-label="回到页面顶部" aria-controls="appTop" hidden>↑ 回到顶部<\/button>/);
  assert.ok(html.includes('<header class="app-header" id="appTop">'), '回到顶部需指向页面顶部锚点');
  const quietCss = css.slice(css.indexOf('.btn-quiet {'), css.indexOf('.btn-clear-list {'));
  assert.match(quietCss, /min-height:\s*44px/);
  assert.match(quietCss, /background:\s*transparent/);
  assert.match(quietCss, /color:\s*var\(--act-ink\)/);
  assert.ok(!/position:\s*fixed/.test(quietCss), '不得做成悬浮按钮');
  assert.match(css, /\.card-foot\s*\{[^}]*justify-content:\s*space-between/s);
  assert.match(css, /@media \(min-width:\s*600px\)[\s\S]*?\.card-foot \.btn-quiet\s*\{[^}]*min-height:\s*36px/,
    '桌面端降低视觉权重');
  assert.match(css, /\.btn-clear-list\s*\{[^}]*color:\s*var\(--label-2\)/);
});

test('回到顶部：平滑/减弱动态切换、不改数据且不重建列表', () => {
  const fn = app.slice(app.indexOf('function backToTop()'), app.indexOf('   * 渲染片段列表。'));
  assert.ok(fn.includes("matchMedia('(prefers-reduced-motion: reduce)')"), '需读取减弱动态偏好');
  assert.ok(fn.includes("window.scrollTo({ top: 0, left: 0, behavior: reduce ? 'auto' : 'smooth' })"),
    '普通模式平滑回顶，减弱动态时即时定位');
  assert.ok(fn.includes('window.scrollTo(0, 0)'), '旧内核回退为即时回顶');
  assert.ok(!/state\.segments\s*=|state\.segments\.(push|splice|sort|pop|shift)|renderList\(|doMerge\(|enqueueFiles\(/.test(fn),
    '回到顶部不得改数据、重排、重建列表或触发合成');
  assert.ok(app.includes("$('btnBackTop').addEventListener('click', backToTop)"), '按钮需绑定真实点击处理');
  assert.ok(app.includes('var BACK_TOP_EPS = 24;'));
});

test('回到顶部：距页首 24px 内隐藏、滚动即时更新并复用单一监听', () => {
  const upd = app.slice(app.indexOf('function updateJumpButtonVisibility()'), app.indexOf('function cancelJumpCheck('));
  assert.ok(upd.includes("$('btnBackTop')") && upd.includes('foot.hidden') && upd.includes('y <= BACK_TOP_EPS'),
    '回到顶部显隐需结合列表存在与页首距离');
  const sync = app.slice(app.indexOf('function syncJumpButton()'), app.indexOf('function backToTop('));
  assert.ok(sync.includes('state.segments.length === 0') && sync.includes("$('btnBackTop')") &&
    sync.includes('setJumpListeners(false)') && sync.includes('setJumpListeners(true)'),
    '列表非空时复用现有滚动监听；清空时隐藏回到顶部并解绑');
  assert.ok(sync.includes('if (!jumpTargetLi)') && sync.includes("$('btnJumpBottom')"),
    '仅有失败行时只隐藏跳至底部，不中断回到顶部的滚动检测');
});

/* ---------- 18. 功能审查日志修复（P0/P1/P2 体验与稳健性） ---------- */
test('已移除 40 分钟目标提示与 iOS 内存保护；大体积 WAV 仍建议 MP3', () => {
  assert.ok(!app.includes('GOAL_MINUTES') && !app.includes('goalProgressText'), '不应残留 40 分钟目标提示逻辑');
  const bar = app.slice(app.indexOf('function updateActionBar()'), app.indexOf('function updateStepStates()'));
  assert.ok(!bar.includes('还差') && !bar.includes('已满足'), '底栏摘要只保留段数与合计');
  assert.ok(!app.includes('iOS 上超大 WAV 可能因内存限制被浏览器重载'), 'WAV 格式提示不再追加 iOS 风险说明');
  assert.ok(!app.includes('已取消合成（iOS 内存保护）') && !app.includes('est.out > 200 * 1024 * 1024'),
    '不得保留 iOS 内存保护的合并前劝阻');
  const hint = app.slice(app.indexOf('function updateFormatHint()'), app.indexOf('function updateSizeEstimate()'));
  assert.ok(!/isIOSDevice\(\)/.test(hint), 'WAV 格式提示不再区分 iOS');
  const merge = app.slice(app.indexOf('async function doMerge()'), app.indexOf('function isIOSDevice()'));
  assert.ok(!/isIOSDevice\(\)/.test(merge), '合并前不再按 iOS 平台弹窗劝阻');
  assert.ok(merge.includes('if (!sink && est.total > 1200 * 1024 * 1024)'), '非 OPFS 的通用内存告警应保留');
  const est = app.slice(app.indexOf('function updateSizeEstimate()'), app.indexOf('/* ---------------- 列表渲染'));
  assert.ok(est.includes('bytes > WAV_LARGE_BYTES') && est.includes("'。文件较大，发微信建议改用 MP3（预计约 '"), 'WAV 超 100MB 需给出 MP3 体积建议');
  assert.ok(app.includes("' · 文件较大，发微信建议改用 MP3'"), '结果元信息同样提示大体积 WAV');
});

test('防丢失：beforeunload 覆盖合成中/未保存结果，改名后恢复未保存态', () => {
  assert.ok(html.includes('resultSaved') === false && app.includes('resultSaved: false'));
  assert.ok(app.includes('function hasUnsavedWork()') && app.includes('state.busy || (!!state.mergedBlob && !state.resultSaved)'));
  assert.ok(app.includes("window.addEventListener('beforeunload', onBeforeUnload)"));
  const bu = app.slice(app.indexOf('function onBeforeUnload('), app.indexOf('/* ---------------- 「↓ 跳至底部」'));
  assert.ok(bu.includes('e.preventDefault();') && bu.includes("e.returnValue = '';"));
  ['downloadToDevice', 'shareOrDownload', 'uploadForDownload'].forEach((fn) => {
    const seg = app.slice(app.indexOf('function ' + fn + '('), app.indexOf('function ' + fn + '(') + 7000);
    assert.ok(seg.includes('resultSaved = true'), fn + ' 成功导出后需标记已保存');
  });
  assert.ok(app.includes("$('resultName').addEventListener('input', function () {") && app.includes('if (state.mergedBlob) state.resultSaved = false;'));
  const hide = app.slice(app.indexOf('function hideResult()'), app.indexOf('function announceResultCleared()'));
  assert.ok(hide.includes('state.resultSaved = false;'));
});

test('结果丢弃提示：列表改动清除结果时底栏明确告知', () => {
  assert.ok(app.includes('function announceResultCleared()'));
  assert.ok(app.includes("var RESULT_CLEARED_MSG = '列表已改动，上次合成结果已清除，请重新合成';"));
  assert.ok(app.includes('flashCoach(RESULT_CLEARED_MSG, true)'));
  const rl = app.slice(app.indexOf('function renderList(keepResult)'), app.indexOf('function segMetaText('));
  assert.ok(rl.includes("var hadResult = !keepResult && !!state.mergedBlob && !$('resultBox').hidden;"));
  assert.ok((rl.match(/announceResultCleared\(\);/g) || []).length >= 2, '空列表与正常列表分支都需提示');
  assert.ok(rl.includes('Date.now() < resultClearedUntil') && rl.includes('flashCoach(RESULT_CLEARED_MSG, true)'),
    '异步解码重绘需保住结果清除提示');
});

test('删除撤销：底栏撤销按钮、5 秒窗口、恢复原索引，解码中片段不入撤销', () => {
  assert.match(html, /<div class="action-meta">[\s\S]*?<button class="action-undo" id="btnUndoDelete" type="button" aria-label="撤销删除" hidden>撤销<\/button>/);
  assert.ok(css.includes('.action-undo') && css.includes('html.has-undo .wrap') && css.includes('html.has-undo { scroll-padding-bottom'));
  assert.match(css, /\.action-undo\s*\{[^}]*min-height:\s*44px/s);
  assert.match(css, /@media \(min-width:\s*560px\)[\s\S]*?\.action-undo\s*\{[^}]*min-height:\s*36px/);
  assert.ok(app.includes('var undoDelete = null;') && app.includes('var UNDO_TIMEOUT = 5000;'));
  const rm = app.slice(app.indexOf('function removeSegment(id)'), app.indexOf('/* ---------------- 删除撤销'));
  assert.ok(rm.includes('var canUndo = !seg.decoding;') && rm.includes('undoDelete = { seg: seg, index: idx, timer: 0 };'), '需保存原索引且排除解码中片段');
  const undo = app.slice(app.indexOf('function undoDeleteSegment()'), app.indexOf('function removeFailedSegments()'));
  assert.ok(undo.includes('item.seg.removed = false;') && undo.includes('state.segments.splice(idx, 0, item.seg);'));
  assert.ok(app.includes("$('btnUndoDelete').addEventListener('click', undoDeleteSegment)"));
  assert.ok((app.match(/clearUndoDelete\(\);/g) || []).length >= 8, '重复/补够/排序/复制/清空/拖拽/合成/导入后应清理旧撤销');
  const emptyBar = app.slice(app.indexOf('function updateActionBar()'), app.indexOf('function updateStepStates()'));
  assert.ok(emptyBar.includes('if (!undoDelete)') && emptyBar.includes('0 段 · 列表为空'), '删除最后一段时保留撤销条');
});

test('批量清理失败片段：列表标题栏内危险色文字按钮', () => {
  assert.ok(html.includes('id="btnRemoveFailed"') && html.indexOf('id="btnRemoveFailed"') > html.indexOf('id="listHead"') && html.indexOf('id="btnRemoveFailed"') < html.indexOf('id="segmentList"'));
  assert.match(html, /<button class="clean-failed" id="btnRemoveFailed" type="button" hidden><\/button>/);
  assert.ok(css.includes('.clean-failed') && css.includes('color: var(--danger-ink)'));
  assert.match(css, /\.clean-failed\s*\{[^}]*min-height:\s*44px/s);
  assert.ok(app.includes("cleanFailedBtn.textContent = failedCount > 0 ? '移除 ' + failedCount + ' 个无法读取的片段' : '';"));
  const fn = app.slice(app.indexOf('function removeFailedSegments()'), app.indexOf('/* ---------------- 片段试听'));
  assert.ok(fn.includes("return !s.failed;") && fn.includes('decodeQueue = decodeQueue.filter') && fn.includes('renderList();'));
  assert.ok(app.includes("$('btnRemoveFailed').addEventListener('click', removeFailedSegments)"));
});

test('记住输出偏好：首次默认 WAV，显式修改后沿用并校验脏值', () => {
  ['aml-format', 'aml-bitrate', 'aml-gap', 'aml-normalize'].forEach((k) => assert.ok(app.includes("'" + k + "'"), '缺少偏好键 ' + k));
  assert.ok(app.includes('function loadOutputPrefs()') && app.includes('function canEncodeFormat(fmt)'));
  assert.ok(app.includes('if (BITRATES.indexOf(br) < 0) br = 128;') && app.includes('if (!canEncodeFormat(fmt)) fmt = \'wav\';'));
  assert.ok(!app.includes("      setFormat('wav');\n      syncThemeButtons"), '启动改为读取偏好（无存储时仍回落 WAV）');
  assert.ok(app.includes('loadOutputPrefs(); // 首次默认 WAV'));
  const setFmt = app.slice(app.indexOf('function setFormat(fmt, persist)'), app.indexOf('function mergeTargetChannels()'));
  assert.ok(setFmt.includes("if (persist) writePref(PREF_KEYS.format, fmt);"));
  assert.ok(app.includes("setFormat(btn.dataset.fmt, true)"));
  assert.ok(app.includes("writePref(PREF_KEYS.bitrate, String(state.bitrate))") && app.includes("writePref(PREF_KEYS.gap, gap.toFixed(1))") && app.includes("writePref(PREF_KEYS.normalize, this.checked ? '1' : '0')"));
  assert.ok(app.includes("$('normalizeChk').checked = readPref(PREF_KEYS.normalize) !== '0';"));
});


/* ---------- 19. V1.2.0：可靠性与音频处理专项 ---------- */
test('V1.2.0 MP4/AAC 解析加固与安全采样率校正已接入', () => {
  const core = read('src/audio-core.js');
  assert.ok(core.includes('function safeRateCorrection(decRate, declaredDur, trueDur)') &&
    core.includes('function wavByteLength(numFrames, numChannels, bitDepth)'), '核心层缺少纯函数');
  assert.ok(core.includes('var MAX_AAC_FRAMES = 1000000;') && core.includes('MAX_AAC_FRAMES') &&
    core.includes('帧长度无效') && core.includes('样本大小表超出 box 范围') &&
    core.includes('样本数据超出文件范围') && core.includes('stsc first_chunk 无效'), 'MP4 解析边界保护不完整');
  assert.ok(app.includes('var corr = AudioCore.safeRateCorrection(decRate, declaredDur, trueDur);') &&
    app.includes('未做速度校正'), '解码时长校正必须走安全范围');
  assert.ok(app.includes("if (!(abRate > 0) || !isFinite(abRate) || !(abDur > 0) || !isFinite(abDur))"),
    '平台解码返回无效采样率/时长需转降级链');
  assert.ok(app.includes("if (!(decRate > 0) || !isFinite(decRate)) decRate = audioBuf.sampleRate;"),
    '最终采样率需为有效正数');
});

test('V1.2.0 导出体积预估复用 planMerge（含间隔/剪切/声道），MP3 按帧、WAV 精确', () => {
  assert.ok(app.includes('function planInputForEstimate(seg)') &&
    app.includes('function buildEstimatedPlan()') && app.includes('function estimateExportBytes(info)'));
  const estFn = app.slice(app.indexOf('function updateSizeEstimate()'), app.indexOf('/* ---------------- 列表渲染'));
  assert.ok(estFn.includes('buildEstimatedPlan()') && estFn.includes('estimateExportBytes(info)'));
  assert.ok(estFn.includes('含间隔') && estFn.includes('plan.gapFrames * Math.max(0, plan.parts.length - 1)'),
    '体积预估需体现静音间隔');
  assert.ok(app.includes('AudioCore.wavByteLength(plan.totalFrames, plan.targetChannels, 16)'), 'WAV 预估需按实际帧数与声道');
  assert.ok(app.includes('Math.ceil(plan.totalFrames / 1152) + 1') &&
    app.includes('Math.floor(144 * state.bitrate * 1000 / plan.targetSampleRate)'), 'MP3 预估需计帧长与开销');
  const planFn = app.slice(app.indexOf('function buildEstimatedPlan()'), app.indexOf('function estimateExportBytes(info)'));
  assert.ok(planFn.includes('AudioCore.planMerge(inputs, {') && planFn.includes('gapSec: gapSec'), '预估必须复用 planMerge');
  const memFn = app.slice(app.indexOf('function estimateMergeBytes()'), app.indexOf('async function streamMerge(token, sink)'));
  assert.ok(memFn.includes('estimateExportBytes(info)') && !/dur \* estimateTargetRate\(\)/.test(memFn),
    '内存估算的输出体积也需走同一计划');
  assert.ok(app.includes("$('gapValue').textContent = parseFloat(this.value).toFixed(1) + ' 秒';\n      updateSizeEstimate();"),
    '间隔滑杆变化时需实时刷新体积估算');
  assert.ok(app.includes('bytes = dur * 128000 / 8;'), 'M4A 预估按 128kbps 近似（真实位率由浏览器决定）');
  const ee = app.slice(app.indexOf('function estimateExportBytes(info)'), app.indexOf('function enqueueFiles('));
  assert.ok(ee.includes('overWavLimit = true') && ee.includes('} catch (eWav) {'),
    '超过 WAV 单文件 4GB 上限时预估不得抛错（否则中断列表渲染）');
  assert.ok(app.includes('if (est.overWavLimit) {') && app.includes('预计超过 WAV 单文件 4GB 上限'),
    '超 4GB 预估仅展示说明，不改变格式选择');
  assert.ok(app.includes('if (s.failed) return; // 失败片段不参与合成，也不能影响预估采样率') &&
    app.includes("var live = state.segments.filter(function (s) { return !s.failed; });"),
    '失败片段不得影响预估采样率与目标声道');
  const decCatch2 = app.slice(app.indexOf('async function decodeSegment(seg)'), app.indexOf('function reportDecodeStatus('));
  assert.ok((decCatch2.match(/seg\.duration = 0;/g) || []).length >= 1 &&
    decCatch2.includes('seg.sampleRate = 0;') && decCatch2.includes('seg.channels = 0;'),
    '解码失败需归零时长/采样率/声道，避免残留计入合计');
});

test('V1.2.0 大文件解码生命周期：读取中禁止复制、失败清空缓冲、取消即停', () => {
  const copy = app.slice(app.indexOf('function copySegment(id)'), app.indexOf('/** 段数硬上限'));
  assert.ok(copy.includes('var pending = decodingCount();') &&
    copy.includes("refuse('有 ' + pending + ' 个片段正在读取，请稍后再试');"), '读取中复制会造成同 Blob 重复解码');
  const sd = app.slice(app.indexOf('function startDecode(seg)'), app.indexOf('function finishDecode(seg)'));
  assert.ok(sd.includes('seg.pcm = null;') && sd.includes('seg.audioBuffer = null;'), 'startDecode 异常需清理半成品');
  const dec = app.slice(app.indexOf('async function decodeSegment(seg)'), app.indexOf('function reportDecodeStatus('));
  assert.ok(/} catch \(err\) \{[\s\S]*seg\.pcm = null;[\s\S]*seg\.audioBuffer = null;/.test(dec),
    'decodeSegment 失败需清理半成品');
  const ens = app.slice(app.indexOf('async function ensureAllDecoded(token)'), app.indexOf('/** 合并内存估算'));
  assert.ok(ens.includes('if (seg.failed) break;') && ens.includes('if (token !== state.mergeToken) throw canceledError(); // 取消后立即停止后续解码'),
    '取消/失败后应及时停止后续解码');
});

test('V1.2.0 隐私文案：区分 OPFS 暂存、用户保存与局域网服务', () => {
  const rd = read('README.md'), gd = read('guide.html'), ud = read('使用说明.md');
  assert.ok(!rd.includes('关闭页面后不留存任何音频'), 'README 不得宣称关闭页面后无任何留存');
  assert.ok(rd.includes('OPFS') && rd.includes('关闭页面后可能仍在'), 'README 需说明 OPFS 结果可能保留');
  assert.ok(rd.includes('浏览器本地存储') && rd.includes('用户主动保存或分享') && rd.includes('局域网保存服务'),
    'README 需区分三种落盘位置');
  assert.ok(gd.includes('OPFS 里的结果文件可能在关闭页面后仍暂存于本站点存储'), 'guide 需说明 OPFS 暂存');
  assert.ok(ud.includes('关闭页面后可能仍在') && ud.includes('OPFS'), '使用说明需说明 OPFS 暂存');
  assert.ok(!/代码里没有上传这一步/.test(gd + ud), '不得使用过于绝对的"没有上传这一步"表述');
});

console.log('[ui/build] 全部通过：' + passed + ' 项检查');
