/**
 * app.js — 录音合并器 UI 层（依赖 window.AudioCore 与 window.lamejs）
 *
 * 职责：文件导入 / 录音 / 片段试听与排序 / 合并（WAV·MP3·M4A）/ 导出与分享。
 * 所有音频处理均在本地完成，不上传任何数据。
 *
 * 导入性能设计（2026-10-17 实测驱动）：
 *   - 选中文件立即入列显示「解码中」，队列顺序解码，逐条汇报——不等；
 *   - 点「导入」（文件选择器打开前）/「开始录音」（权限弹窗前）预热音频管线，
 *     移动端选择器/权限框要数秒，预热完全藏在这段等待里；
 *   - PCM 零拷贝存储（持有 AudioBuffer 声道视图，合并管线从不原地改输入）；
 *   - 合并目标采样率自适应：输入同为 48kHz 时沿用，免重采样。
 */
(function () {
  'use strict';

  /* ---------------- 状态 ---------------- */
  var state = {
    segments: [],     // {id, name, source, blob, url, pcm, duration, sampleRate, channels, decoding, failed, errorMsg,
    //                   trimStart, trimEnd（剪切范围，秒；null = 不剪切）, trimOpen（面板展开）}
    audioCtx: null,
    mediaRecorder: null,
    recordChunks: [],
    recordTimer: null,
    recordStart: 0,
    seq: 0,
    playingId: null,  // 正在试听的片段 id
    format: 'wav',    // 输出格式：wav / mp3 / m4a（默认 WAV：无损、合并最快，先保证能听清）
    bitrate: 128,     // MP3 位率（kbps）
    m4aSupported: false,
    m4aRecorder: null,
    busy: false,
    mergeToken: 0,    // 取消令牌：每次合并自增，回调里比对
    mergedBlob: null,
    mergedUrl: null,
    mergedExt: 'mp3',
    recordPending: false, // 录音权限请求进行中（防止连点产生多个 MediaRecorder/流）
    resultSaved: false,   // 当前合成结果是否已触发过保存/分享/保存链接（用于离开页面提醒）
    serverReady: false    // 是否检测到局域网下载服务（tools/serve.js）
  };

  var WAV_LARGE_BYTES = 100 * 1024 * 1024; // 超过 100 MB 时在体积估算处建议改用 MP3
  var BITRATES = [96, 128, 192, 256, 320];
  var PREF_KEYS = {
    format: 'aml-format',
    bitrate: 'aml-bitrate',
    gap: 'aml-gap',
    normalize: 'aml-normalize'
  };

  // 拖拽排序状态（pointer events，一套代码兼容鼠标与触摸）
  var segDrag = null; // {id, li, pointerId}
  var pendingRender = false; // 拖拽期间被推迟的列表重建

  /* 「↓ 跳至底部」辅助导航：只滚动到最后一个有效片段，不改数据/顺序/列表。
     scroll/resize 监听仅在存在有效目标时挂载，空列表或全失败时立即解绑并清理待执行帧。 */
  var jumpTargetLi = null;
  var jumpListening = false;
  var jumpRafId = 0;
  var BACK_TOP_EPS = 24; // 距页首 24px 内视为已在顶部，「↑ 回到顶部」隐藏

  /* 单条删除撤销：保留被删片段与原索引；新的列表结构改动会清掉过期撤销。
     解码中的片段不进入撤销（避免与活动解码/队列竞态）。 */
  var undoDelete = null; // { seg, index, timer }
  var UNDO_TIMEOUT = 5000;
  var RESULT_CLEARED_MSG = '列表已改动，上次合成结果已清除，请重新合成';
  var resultClearedUntil = 0; // 短暂保持「结果已清除」提示，避免紧随其后的异步解码重绘把它冲掉

  /* 解码队列：最多两路并发。decodeAudioData 的等待时间占导入耗时的大头，
   * 串行执行时解码器在等 I/O 与元数据，CPU 是空闲的；但 PCM 与 AudioBuffer
   * 常驻内存，长时间录音并行两路会抬高峰值，因此用"预计解码字节"限流，
   * 超预算的片段仍按原顺序独占解码。 */
  var decodeQueue = [];
  var decodeActive = 0;
  var decodePcmInFlight = 0;
  var DECODE_MAX = 2;
  var DECODE_PCM_BUDGET = 192 * 1024 * 1024; // 预计峰值上限（含 AudioBuffer + PCM）
  var listRenderTimer = null;               // 批量解码时合并列表重建
  var listRenderDirty = false;
  var warmStarted = false; // 音频管线预热只做一次

  // 上传通道：双入口（分享按钮 / 保存链接按钮）共用一把锁，且必须可超时、可取消
  var uploadState = { xhr: null, busy: false };

  // 预热燃料：0.1 秒 128kbps MPEG-1 Layer III（FF FB 头，与真实文件同解码路径）。
  // 由 tools 生成脚本用官方 lamejs 编码后内联，仅用于预热，解码后即丢弃。
  var TINY_MP3_B64 =
    '//uQBAAIglsnQJsaGNBLZOgTY0MaCfDfFayYaQE+G+K1kw0gCjjQAARwCEBDAKzIgTENjiMgMkRQU3ceJuW/8bjcvpw' +
    'AAABCIiI7u7u7+n8RM93d3hf/6Fu7n/v/AA5kIfPyjgTHAgMOLP//+D/ygUcaAACOAQgIYBWZECYhscRkBkiKCm7' +
    'jxNy3/jcbl9OAAAAIRERHd3d3f0/iJnu7u8L//Qt3c/9/4AHMhD5+UcCY4EBhxZ///wf+UCUbl2tZFaGnaa8nsaf' +
    'waazl3Y0FAx1USJEpmZIkSMrGZmZmZVC0lJaxsbRg3lSq2LEo7Mez9Vg7kucYuo17mV0Fhjae5EoQ1EYGpV/ln/t' +
    'CUbl2tZFaGnaa8nsafwaazl3Y0FAx1USJEpmZIkSMrGZmZmZVC0lJaxsbRg3lSq2LEo7Mez9Vg7kucYuo17mV0Fhj' +
    'ae5EoQ1EYGpV/ln/tTEFNRQMACQgABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
    'AAAAAAAAAAAAAAAAAAAA//uSBAAIgrQ4QcuCKuBWhwg5cEVcDH2bAs4Iq4GPs2BZwRVwAAAJ+pApaaGXCEAJMowM' +
    'ycCWDUuVLDQEXv/uHRfV5go5XOM5XM86DKOt0yuLiD+lai4Nt1ZyDDdHY24K3dkxo3aWvbq05hLmItF36NeK2mKR' +
    'zAh96aaAAACfqQKWmhlwhACTKMDMnAlg1LlSw0BF7/7h0X1eYKOVzjOVzPOgyjrdMri4g/pWouDbdWcgw3R2NuCt' +
    '3ZMaN2lr26tOYS5iLRd+jXitpikcwIfemmgK0oBnYjbDAKDTRUhNDg0vQ19/4YdMDrt+mEMt9VdSDswMktGYxxj' +
    'McQOQiKKRQJJ1slYIitzs8Yzas5aDxdPdMiv+yXrvpfx3jzTLSzashH6519T+WyWOm6Ijiq3t7jL3Dz0eFaUAzs' +
    'RthgFBpoqQmhwaXoa+/8MOmB12/TCGW+qupB2YGSWjMY4xmOIHIRFFIoEk62SsERW52eMZtWctB4unumRX/ZL13' +
    '0v47x5plpZtWQj9c6+p/LZLHTdERxVb29xl7h56PTEFNRQMACQgAP/7kgQACIK0T0JTZhGQVonoSmzCMgt04QdN' +
    'gKxBbpwg6bAViAAALckaQAypZU6IjBDQOQz8CZalJIFE+33RoVVZG+CHFQptkctQSyOo2DIQWYQ1lZmQGgNWtg+' +
    '7M1bvIcCVbMU2HBP0W+7p//9Fu/+0F1MTfuV1s+AugAAC3JGkAMqWVOiIwQ0DkM/AmWpSSBRPt90aFVWRvghxUK' +
    'bZHLUEsjqNgyEFmENZWZkBoDVrYPuzNW7yHAlWzFNhwT9Fvu6f//Rbv/tBdTE37ldbPgLoQqNpIgDDOUOWFAI2f' +
    'ONiAlL3cjErfSk35yq0WqzvVWUYLpIZnVTNQY91S6DVYcNbrZVU4MR+VXnEVuqmciocMranEBjlJGTTUejDRFl+' +
    'XdYhtT7dGOIPYmkfdLoVG0kQBhnKHLCgEbPnGxASl7uRiVvpSb85VaLVZ3qrKMF0kMzqpmoMe6pdBqsOGt1sqq' +
    'cGI/KrziK3VTORUOGVtTiAxykjJpqPRhoiy/LusQ2p9ujHEHsTSPul0xBTUUDAAkIAAQAAAAAAAAAAAAAAAAAA' +
    'AAD/+5IEAAiCiThCU2YpkFEnCEpsxTILkOEHTYirgXIcIOmxFXAAAB1I2kAKtaUukIgUz3rM6BWvEaIgwt7/rj' +
    'hjN1d2CUpggYk/Ywx2Uhn1dR4W/ZmSdwJX5rK/ZHV0FhP3q8a7mNRs7q8dcjSvl9W21Phj5/UAAA6kbSAFWtKX' +
    'SEQKZ71mdArXiNEQYW9/1xwxm6u7BKUwQMSfsYY7KQz6uo8LfszJO4Er81lfsjq6Cwn71eNdzGo2d1eOuRpXy+' +
    'rbanwx8/qAqJtsgDtJK3IBoCbRimzgKajvxuUQGBp/92FPZspTIGIzBlRnY71GPIZSNUWcVYfuhXOw0gRGr7C0' +
    '5B7noWZUFxb2Rcg2um96bctjZ9qKR77VHKu9gExrHUaqaKQKibbIA7SStyAaAm0Yps4Cmo78blEBgaf/dhT2b' +
    'KUyBiMwZUZ2O9RjyGUjVFnFWH7oVzsNIERq+wtOQe56FmVBcW9kXINrpvem3LY2faike+1RyrvYBMax1Gqmil' +
    'MQU1FAwAJCAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//uSBAAMwr44QxtPMaBXxwhjaeY0C1xa7AzhKIFri' +
    '12BnCUQLjjhAV4jeqYIAAkiY/oNsy2hfSkNORNK9qUTMSQPqLrLnYfYfYbE49tNntF1llbD/M3/dpth+0/amAp' +
    'tb47b+db/vPx/Y1cPuPPo1Fjw43b/kr/V0f//pLjjhAV4jeqYIAAkiY/oNsy2hfSkNORNK9qUTMSQPqLrLnYfY' +
    'fYbE49tNntF1llbD/M3/dpth+0/amAptb47b+db/vPx/Y1cPuPPo1Fjw43b/kr/V0f//pM3IJPPSE09gTecxR5' +
    'gHNKYeAEWJ/G4aMy11ctKftroKiQGgqUFxSk9Em5Eqw0qliK3SvJKg6HQkDoUAqWgUkFQESCmMR/oFiQVT/pFw' +
    'E0f0D2D/jCT0CqVJFkGbkEnnpCaewJvOYo8wDmlMPACLE/jcNGZa6uWlP210FRIDQVKC4pSeiTciVYaVSxFbpX' +
    'klQdDoSB0KAVLQKSCoCJBTGI/0CxIKp/0i4CaP6B7B/xhJ6BVKkiyExBTUUDAAkIAAQAAAAAAAAAAAAAAAAAAAA' +
    '==';

  var FORMAT_LABELS = { wav: 'WAV', mp3: 'MP3', m4a: 'M4A' };

  /**
   * 嗅探用头部字节数：魔数识别只需要文件开头几十字节，但为兼容"信息块很长、
   * 载体 magic 稍靠后"的情况留足余量。必须是**副本**，不能是与解码共享的视图。
   */
  var SNIFF_HEAD_BYTES = 65536;

  /**
   * 解码结果的最短有效时长（秒）。
   *
   * 实测依据（Edge/Chrome）：对"魔数合法但内容损坏"的文件，平台解码器既**不报错**，
   * 又只解出极短的一小段——例如伪造 MPEG 头 + 垃圾数据会给出 1253 帧 / 0.026 秒。
   * 这种结果完全不可用，但走的是成功分支（连承promise 都 resolve），
   * 于是用户看到「已解码 0:00」，合并时又被 planMerge 静默跳过：那一段无声无息消失。
   *
   * 0.05 秒（约 2400 帧 @48kHz）是「警示阈值」而不是拒绝阈值：
   * 极短但非零的结果统一「警告但保留」——合法短音效不该被误杀，损坏文件解出的
   * 噪声则通过列表里的黄色警示行交用户试听判断。只有 0 帧 / 非数时长才转降级链
   * 或报错（见 AudioCore.assessShortAudio）。
   */
  var MIN_VALID_SEC = 0.05;

  /* ---------------- DOM 助手 ---------------- */
  function $(id) { return document.getElementById(id); }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function isAndroid() {
    return /Android/i.test(navigator.userAgent || '');
  }
  // isAndroidDevice() 在文件后段定义，语义相同；此处保留 isAndroid 供后台调度使用。

  function nextFrame() {
    return new Promise(function (r) {
      /* 后台标签页里 rAF 完全停摆——切后台/锁屏时合并会卡住不动，直到回到前台。
       * setTimeout 在后台虽被节流（约 1 秒/次）但仍能推进；长音频里每 8 块让出一次，
       * 累积起来可能是数分钟纯等待。
       * 安卓优先优化：MessageChannel 的 task 不依赖 timer 节流，能大幅减少后台等待；
       * 仅安卓启用，iOS 保持原路径，且创建失败时自动回退到 setTimeout。 */
      if (typeof document !== 'undefined' && document.hidden) {
        if (isAndroid() && typeof MessageChannel === 'function') {
          var ch = null, fallback = null;
          try {
            ch = new MessageChannel();
            /* 必须有超时兜底：后台 task 队列可能被冻结/BFCache，消息永不派发时
               若只靠 onmessage，Promise 永不 settle → 合并永久卡死、结果丢失。
               timer 与 onmessage 谁先到谁生效（Promise resolve 幂等）。 */
            fallback = setTimeout(function () {
              try { ch.port1.close(); ch.port2.close(); } catch (e) { /* 忽略 */ }
              r();
            }, 1000);
            ch.port1.onmessage = function () {
              clearTimeout(fallback);
              try { ch.port1.close(); ch.port2.close(); } catch (e) { /* 忽略 */ }
              r();
            };
            ch.port2.postMessage(0);
            return;
          } catch (e) {
            if (fallback) clearTimeout(fallback);
            /* 回退到 setTimeout */
          }
        }
        setTimeout(r, 0);
      } else if (window.requestAnimationFrame) requestAnimationFrame(function () { r(); });
      else setTimeout(r, 16);
    });
  }

  function fmtTime(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function fmtSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(2) + ' MB';
  }

  /* ---------------- 诊断模式 ----------------
   * 仅 `?diag=1` / `?nosink=1` 触发，正常使用完全不受影响。
   * 背景：安卓端"导出有杂音、段落静音/缺失"在 Windows Edge 与 iOS 上无法复现，
   * 只能让设备自己把关键事实打印出来——解码出的 PCM 是否已经坏了、落盘走了哪条
   * 分支、写出字节数与头部声明是否一致。三条信息足以把问题锁在解 码 / 落盘 / 传输 之一。
   */
  var DIAG = /[?&]diag=1/.test(location.search);
  var NO_SINK = /[?&]nosink=1/.test(location.search);
  /* 解码上下文锁定采样率：部分安卓内核对"解码时按设备输出采样率重采样"的实现有差异，
   * 若主 AudioContext 恰好落在 48kHz，就会多出一次不可控的重采样。
   *   ?decoderate=48000 → 用 OfflineAudioContext(48000) 解码（48k 素材完全不重采样）
   *   ?decoderate=44100 / ?decode44=1 → 锁定 44.1k
   * 用于 A/B 判断"杂音是否来自解码重采样"。 */
  var rateMatch = location.search.match(/[?&]decoderate=(\d{4,6})/);
  var DECODE_RATE = rateMatch ? parseInt(rateMatch[1], 10)
    : (/[?&]decode44=1/.test(location.search) ? 44100 : 0);
  var decodeCtx = null;
  var diagSegs = [];

  function pcmStats(pcm) {
    var chs = (pcm && pcm.channels) || [];
    var frames = chs.length ? chs[0].length : 0;
    var nan = 0, peak = 0, sum = 0, silent = 0, total = 0;
    var per = [];
    for (var c = 0; c < chs.length; c++) {
      var a = chs[c];
      var cNan = 0, cPeak = 0, cSum = 0, cN = 0;
      for (var i = 0; i < a.length; i++) {
        var v = a[i];
        if (v !== v) { cNan++; nan++; continue; } // NaN
        var av = v < 0 ? -v : v;
        if (av > cPeak) cPeak = av;
        if (av > peak) peak = av;
        if (av < 1e-4) silent++;
        cSum += v * v;
        sum += v * v;
        cN++;
        total++;
      }
      per.push({
        rms: cN ? +Math.sqrt(cSum / cN).toFixed(4) : 0,
        peak: +cPeak.toFixed(4),
        nan: cNan
      });
    }
    return {
      frames: frames,
      nan: nan,
      peak: +peak.toFixed(4),
      rms: total ? +Math.sqrt(sum / total).toFixed(4) : 0,
      silent: total ? +(silent / total).toFixed(3) : 0,
      per: per
    };
  }

  function diagSeg(seg, via) {
    if (!DIAG) return;
    var s = pcmStats(seg.pcm);
    diagSegs.push({
      name: seg.name,
      type: (seg.blob && seg.blob.type) || '?',
      size: seg.blob ? seg.blob.size : 0,
      via: via,
      rate: seg.sampleRate,
      ch: seg.channels,
      frames: s.frames,
      dur: +(seg.duration || 0).toFixed(2),
      nan: s.nan,
      peak: s.peak,
      rms: s.rms,
      silent: s.silent,
      per: s.per,
      fix: seg.decodeFixNote || null,
      embed: seg.embedNote || null,
      attempts: seg.decodeAttempts || null
    });
  }

  /** 记录一次合并的关键事实（由 streamMerge 调用） */
  function diagMerge(info) {
    if (!DIAG) return;
    diagSegs.push({ merge: info });
  }

  function renderDiag() {
    if (!DIAG) return;
    var L = [];
    L.push('=== 录音合并器 诊断报告 ===');
    L.push('时间: ' + new Date().toString());
    L.push('UA: ' + navigator.userAgent);
    L.push('AudioContext.sampleRate: ' + (state.audioCtx ? state.audioCtx.sampleRate : '未创建'));
    L.push('落盘: ' + (NO_SINK ? '已强制关闭（内存拼接）' : '自动选择'));
    L.push('解码上下文: ' + (DECODE_RATE ? 'OfflineAudioContext ' + DECODE_RATE + 'Hz（开关已开启）' : '主 AudioContext'));
    L.push('');
    L.push('-- 片段（' + diagSegs.length + ' 条记录） --');
    for (var i = 0; i < diagSegs.length; i++) {
      var d = diagSegs[i];
      if (d.merge) {
        L.push('');
        L.push('-- 合并 --');
        L.push('目标: ' + d.merge.rate + 'Hz / ' + d.merge.ch + 'ch | 落盘方式: ' + d.merge.sink);
        L.push('归一化: ' + (d.merge.normalize ? '开' : '关') + ' | 增益: ' + d.merge.gain +
          ' | 间隔: ' + d.merge.gap + 's');
        L.push('计划帧数: ' + d.merge.totalFrames + ' | 实写帧数: ' + d.merge.writtenFrames +
          ' | 一致: ' + (d.merge.totalFrames === d.merge.writtenFrames));
        L.push('成品: ' + d.merge.blobSize + ' 字节');
        L.push('落盘写入: ' + (d.merge.sinkBytes == null ? '—（内存拼接）' : d.merge.sinkBytes + ' 字节') +
          (d.merge.sinkBytes == null ? '' : ' | 与成品一致: ' + (d.merge.sinkBytes === d.merge.blobSize)));
        L.push('头部回读: ' + (d.merge.header || '未读取'));
        continue;
      }
      L.push('[' + (i + 1) + '] ' + d.name);
      L.push('    blob: ' + d.type + ' | ' + d.size + ' 字节 | 解码通道: ' + d.via);
      L.push('    PCM: ' + d.rate + 'Hz / ' + d.ch + 'ch / ' + d.frames + ' 帧 / ' + d.dur + 's');
      L.push('    NaN: ' + d.nan + ' | 峰值: ' + d.peak + ' | RMS: ' + d.rms + ' | 近静音占比: ' + d.silent);
      L.push('    各声道: ' + (d.per || []).map(function (p, i) {
        return 'ch' + i + ' RMS=' + p.rms + ' 峰值=' + p.peak + (p.nan ? ' NaN=' + p.nan : '');
      }).join(' | '));
      if (d.attempts && d.attempts.length > 1) {
        L.push('    解码尝试: ' + d.attempts.join('s, ') + 's（取最长 ' + d.frames / d.rate + 's）');
      }
      if (d.fix) L.push('    ★ 速度校正: ' + d.fix);
      if (d.embed) L.push('    ★ 容器内切片: ' + d.embed);
    }

    ensureDiagEls();
    diagPre.textContent = L.join('\n');
    diagBtn.textContent = '📋 诊断' + (diagOpen ? ' ▼' : ' ▲');
  }

  /* 诊断面板 UI：默认收起为一个右下角小按钮，展开时才显示内容。
   * 第一版固定铺满底部，把「合并」按钮挡住了（雷电实测反馈），故改为可折叠悬浮层。 */
  var diagWrap = null, diagPre = null, diagBtn = null, diagOpen = false;

  function diagCopy() {
    var text = diagPre.textContent;
    var done = function () {
      diagBtn.textContent = '✅ 已复制';
      setTimeout(function () {
        diagBtn.textContent = '📋 诊断' + (diagOpen ? ' ▼' : ' ▲');
      }, 1500);
    };
    var fallback = function () {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { /* 忽略 */ }
      document.body.removeChild(ta);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else {
      fallback();
    }
  }

  function ensureDiagEls() {
    if (diagWrap) return;
    diagWrap = document.createElement('div');
    diagWrap.id = 'diagBox';
    diagWrap.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;display:none;' +
      'background:rgba(20,20,22,.97);color:#e8e8ea;border-top:2px solid #4f8cff';
    var bar = document.createElement('div');
    bar.style.cssText = 'display:flex;gap:8px;align-items:center;padding:8px 12px;' +
      'border-bottom:1px solid rgba(255,255,255,.15);font:13px/1.4 sans-serif';
    var title = document.createElement('span');
    title.textContent = '诊断报告（点文字可全选）';
    title.style.cssText = 'flex:1;color:#9fb4d8';
    var btnCopy = document.createElement('button');
    btnCopy.textContent = '复制全部';
    btnCopy.style.cssText = 'padding:4px 10px;font-size:13px;background:#2f6fe4;color:#fff;' +
      'border:0;border-radius:6px';
    btnCopy.onclick = diagCopy;
    var btnHide = document.createElement('button');
    btnHide.textContent = '收起';
    btnHide.style.cssText = 'padding:4px 10px;font-size:13px;background:#444;color:#fff;' +
      'border:0;border-radius:6px';
    btnHide.onclick = function () { toggleDiag(false); };
    bar.appendChild(title);
    bar.appendChild(btnCopy);
    bar.appendChild(btnHide);

    diagPre = document.createElement('pre');
    diagPre.style.cssText = 'margin:0;max-height:48vh;overflow:auto;padding:10px 12px 16px;' +
      'font:12px/1.5 monospace;white-space:pre-wrap;word-break:break-all;' +
      '-webkit-user-select:text;user-select:text';
    diagPre.addEventListener('click', function () {
      try {
        var r = document.createRange();
        r.selectNodeContents(diagPre);
        var s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
      } catch (e) { /* 忽略 */ }
    });
    diagWrap.appendChild(bar);
    diagWrap.appendChild(diagPre);
    document.body.appendChild(diagWrap);

    diagBtn = document.createElement('button');
    diagBtn.id = 'diagToggle';
    diagBtn.textContent = '📋 诊断 ▲';
    diagBtn.style.cssText = 'position:fixed;right:10px;bottom:10px;z-index:100000;' +
      'padding:8px 12px;font-size:13px;background:rgba(20,20,22,.92);color:#e8e8ea;' +
      'border:1px solid #4f8cff;border-radius:18px';
    diagBtn.onclick = function () { toggleDiag(!diagOpen); };
    document.body.appendChild(diagBtn);
  }

  function toggleDiag(open) {
    diagOpen = !!open;
    diagWrap.style.display = diagOpen ? 'block' : 'none';
    diagBtn.textContent = '📋 诊断' + (diagOpen ? ' ▼' : ' ▲');
  }

  function nowStamp() {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
      '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  /** 当日日期（中国标准 YYYY-MM-DD，本地时区） */
  function todayDate() {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  /** 按 UTF-8 字节数截断字符串（不切碎代理对），用于跨平台文件名长度上限 */
  function truncateUtf8Bytes(str, maxBytes) {
    if (!(maxBytes > 0)) return '';
    var bytes = 0, out = '';
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      var step = 1, n;
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        var next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) { step = 2; n = 4; }
      }
      if (step === 1) n = code < 0x80 ? 1 : (code < 0x800 ? 2 : 3);
      if (bytes + n > maxBytes) break;
      out += step === 2 ? str.slice(i, i + 2) : str.charAt(i);
      bytes += n;
      if (step === 2) i++;
    }
    return out;
  }

  /**
   * 清洗导出文件名主干（不含扩展名），兼顾 Windows / macOS / Linux / Android：
   * - 去掉 Windows 与 POSIX 非法字符及控制字符（含 DEL）；
   * - 反复剥离用户输入的已知音频扩展名（foo.wav.wav → foo），避免双扩展名；
   * - 去掉尾部点与空格（Windows 不允许，会被静默截断或拒绝保存）；
   * - Windows 保留设备名（CON/PRN/AUX/NUL/COM1-9/LPT1-9，含 CON.txt 形式）前加下划线；
   * - 按 UTF-8 字节截到总长 ≤255 字节（ext4/Android 单文件名上限，也兼容 NTFS）；
   * - 清理后为空 / 仅点号时回退 fallback（默认当日日期）。
   */
  function sanitizeResultBaseName(raw, ext, fallback) {
    var cleanExt = String(ext || 'wav').toLowerCase();
    var base = String(raw == null ? '' : raw).trim();
    base = base.replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, '_');
    var extRe = /\.(wav|mp3|m4a|aac|webm|ogg|flac)$/i;
    while (extRe.test(base)) base = base.replace(extRe, '');
    base = base.replace(/[. ]+$/g, '').trim();
    if (!base || /^\.+$/.test(base)) base = String(fallback || todayDate());
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(base)) base = '_' + base;
    var maxBytes = 255 - (cleanExt.length + 1);
    base = truncateUtf8Bytes(base, maxBytes);
    base = base.replace(/[. ]+$/g, '').trim();
    if (!base || /^\.+$/.test(base)) base = String(fallback || todayDate());
    return base;
  }

  /**
   * 结果文件名：默认仅为当日日期；用户在结果区输入自定义名时采用之。
   * 统一入口，避免下载 / 分享 / 保存链接三处命名不一致。
   */
  function resultFileName(ext) {
    var el = $('resultName');
    var custom = el ? String(el.value || '').trim() : '';
    var e = String(ext || 'wav').toLowerCase();
    var base = custom || todayDate();
    base = sanitizeResultBaseName(base, e, todayDate());
    return base + '.' + e;
  }

  function base64ToArrayBuffer(b64) {
    var bin = atob(b64);
    var buf = new ArrayBuffer(bin.length);
    var view = new Uint8Array(buf);
    for (var i = 0; i < bin.length; i++) view[i] = bin.charCodeAt(i);
    return buf;
  }

  /* ---------------- 音频管线预热 ---------------- */
  /**
   * 预热：创建 AudioContext 并解码一个微型 MP3。
   * 调用时机刻意选在「文件选择器打开前」和「权限弹窗前」——
   * 这两步在手机上都要数秒，预热完全藏在这段等待里，
   * 用户无感知。实测首个文件解码约 1.6s → 0.9s（桌面 Edge）。
   */
  function warmAudioPipeline() {
    if (warmStarted) return;
    warmStarted = true;
    getCtx().then(function () {
      return decodeAudioData(base64ToArrayBuffer(TINY_MP3_B64));
    }).catch(function () { /* 预热失败不影响主流程 */ });
  }

  /* ---------------- 状态栏 / 进度 / 忙碌态 ---------------- */
  function setStatus(msg, isError) {
    var s = $('status');
    s.textContent = msg || '';
    s.classList.toggle('error', !!isError);
  }

  function showProgress(p, label) {
    $('progressWrap').hidden = false;
    // 新一轮进度开始：清空节流窗口与上一轮的标签，保证第一条中间进度一定可见
    lastProgressPaint = 0;
    lastProgressLabel = '';
    setProgress(p, label);
  }

  var lastProgressPaint = 0;
  var lastProgressLabel = '';
  function setProgress(p, label) {
    // 低端安卓上每块一次 DOM 写入有明显布局成本；按时间节流，
    // 起始(0)、完成(1)、阶段(label)变化与首次显示强制刷新，避免进度条卡在旧值。
    var now = Date.now();
    var stageChanged = (label || '') !== lastProgressLabel;
    if (p > 0 && p < 1 && !stageChanged && now - lastProgressPaint < 80) return;
    lastProgressPaint = now;
    lastProgressLabel = label || '';
    $('progressFill').style.width = Math.round(p * 100) + '%';
    $('progressLabel').textContent = (label ? label + ' · ' : '') + Math.round(p * 100) + '%';
    /* 进度条在页面靠下，按完"合成"的人往往看不到它；
       把百分比同步到始终可见的底栏，手上有没有在动一眼就知道。 */
    var coach = $('coach');
    if (coach && state.busy && !coachTimer) {
      coach.textContent = '正在合成 · ' + Math.round(p * 100) + '%';
    }
  }

  /* ---------- 底栏临时提示（比页面下方的状态栏更靠近视线） ---------- */
  var coachTimer = null;
  /**
   * 在底栏说一句话，3 秒后自动回到常规引导。
   * 用途：按钮点下去"什么都没发生"最容易让人以为坏了——所有拒绝/失败原因
   * 都直接显示在手指旁边，而不是页面底部的 #status。
   */
  function flashCoach(msg, isError) {
    var p = $('coach');
    if (!p) return;
    p.textContent = msg;
    p.classList.toggle('coach-error', !!isError);
    if (coachTimer) clearTimeout(coachTimer);
    coachTimer = setTimeout(function () {
      coachTimer = null;
      p.classList.remove('coach-error');
      updateCoach();
    }, 3200);
  }

  /** 列表发生实质变化时，清掉上一次的临时提示，避免旧话挡着新状态 */
  function clearCoachFlash() {
    if (!coachTimer) return;
    clearTimeout(coachTimer);
    coachTimer = null;
    var p = $('coach');
    if (p) p.classList.remove('coach-error');
  }

  function hideProgress() {
    lastProgressPaint = 0;
    $('progressWrap').hidden = true;
    $('progressFill').style.width = '0%';
  }

  function setBusy(busy) {
    state.busy = busy;
    if (busy) {
      clearUndoDelete(); // 合成期间所有删除/撤销入口关闭
      resultClearedUntil = 0; // 进入新一轮合成，清掉上一轮「结果已清除」提示窗口
    }
    $('btnImport').classList.toggle('disabled', busy);
    // 兼容模式入口也必须锁：它是 label[for=fileInputAny]，不加 disabled 时
    // 合并中仍可选文件并入列，绕过主按钮的 pointer-events:none 保护
    $('btnImportAny').classList.toggle('disabled', busy);
    $('fileInputAny').disabled = busy;
    $('btnRecord').disabled = busy;
    // 合成中禁止整体重复/随机排序：state.segments 已被合成流程按引用捕获，
    // 此时增删或重排只改变界面顺序，输出仍是开始时的顺序，结果与界面不符。
    ['btnDup5', 'btnDup10', 'btnShuffle', 'btnFill40', 'btnFill60'].forEach(function (id) {
      var btn = $(id);
      if (btn) btn.disabled = busy;
    });
    // 合并中禁止改动输出格式/位率：streamMerge 的头部与编码器按进入时格式
    // 初始化一次，中途切换会崩在 enc=null 或产出头部与数据不符的损坏文件。
    $('bitrateSel').disabled = busy;
    var fmtBtns = document.querySelectorAll('#formatGroup .seg-btn');
    for (var i = 0; i < fmtBtns.length; i++) fmtBtns[i].disabled = busy;
    updateMergeButton();
    updateCoach(); // 底部那句话随"合并中 / 正在读取"一起变
  }

  function decodingCount() {
    return state.segments.filter(function (s) { return s.decoding; }).length;
  }

  function updateMergeButton() {
    var btn = $('btnMerge');
    if (state.busy) {
      btn.textContent = '取消';
      btn.disabled = false;
      btn.classList.remove('primary', 'danger');
      btn.classList.add('cancel');
      return;
    }
    btn.classList.remove('danger', 'cancel');
    btn.classList.add('primary');
    if (decodingCount() > 0) {
      btn.textContent = '正在读取…';
      btn.disabled = true;
      return;
    }
    /* 按钮上不写格式：格式在「高级设置」里，默认 WAV。
       目标用户只需要知道"按一下会合成一个文件"。
       有无法读取的片段时合并必然被拒绝，直接禁用并把原因交给底栏提示。 */
    btn.textContent = '合成一个文件';
    var hasFailed = state.segments.some(function (s) { return s.failed; });
    btn.disabled = state.segments.length === 0 || hasFailed;
  }

  function cancelMerge() {
    if (!state.busy) return;
    state.mergeToken++;
    if (state.m4aRecorder) {
      try { state.m4aRecorder.stop(); } catch (e) { /* 忽略 */ }
    }
    setStatus('正在取消…');
  }

  /* ---------------- 音频上下文与解码 ---------------- */
  function getCtx() {
    if (!state.audioCtx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) throw new Error('当前浏览器不支持 Web Audio API');
      state.audioCtx = new AC();
    }
    if (state.audioCtx.state === 'suspended') {
      return state.audioCtx.resume().then(function () { return state.audioCtx; });
    }
    return Promise.resolve(state.audioCtx);
  }

  function decodeAudioData(arrayBuffer) {
    // 诊断开关：用独立的离线上下文按指定采样率解码，绕开设备主上下文的重采样
    if (DECODE_RATE) {
      if (!decodeCtx) {
        var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        try { if (OAC) decodeCtx = new OAC(1, 1, DECODE_RATE); } catch (e) { decodeCtx = null; }
      }
      if (decodeCtx) {
        return new Promise(function (resolve, reject) {
          var q = decodeCtx.decodeAudioData(arrayBuffer, resolve, reject);
          if (q && typeof q.then === 'function') q.then(resolve, reject);
        });
      }
    }
    // 同时兼容新版（Promise）与旧版（回调）API
    return new Promise(function (resolve, reject) {
      var p = state.audioCtx.decodeAudioData(arrayBuffer, resolve, reject);
      if (p && typeof p.then === 'function') p.then(resolve, reject);
    });
  }

  /**
   * AudioBuffer → 内部 PCM 格式（零拷贝：直接持有声道视图）。
   * 安全性：合并管线从不原地修改输入——conformPcm 先 slice 再处理，
   * 编码路径只读。省掉一次全量拷贝（11 分钟立体声约省 120 MB 内存峰值）。
   */
  function audioBufferToPcm(buf) {
    var channels = [];
    for (var c = 0; c < buf.numberOfChannels; c++) channels.push(buf.getChannelData(c));
    return { sampleRate: buf.sampleRate, channels: channels };
  }

  /**
   * 用媒体元素的元数据读取真实时长。
   *
   * 背景（安卓实测 bug，2026-11-07）：部分安卓内核的 decodeAudioData 返回的 PCM
   * 帧数是「源文件的帧数」，但 AudioBuffer.sampleRate 却声明为上下文采样率——
   * 44.1kHz 的素材被标成 48kHz，整段音频加速 8.8%，听感是变调的刺耳杂音，
   * 且每段时长缩短（同一批素材 iOS 导出 108.6s、安卓只有 100.3s）。
   * 媒体播放器（<audio>）解码这条路径是正确的（原始片段试听干净），因此它的
   * duration 可作为基准：两者偏差超过 3% 就按比例校正有效采样率。
   * 返回 null 表示拿不到（webm 无时长头、加载超时），此时不做校正。
   */
  function probeMediaDuration(blob) {
    return new Promise(function (resolve) {
      try {
        /* 每次探测用独立元素：并发导入时可能同时探测两个文件，
         * 共用同一个 <audio> 会互相覆盖 onloadedmetadata，拿到对方的时长。 */
        var a = new Audio();
        var done = false;
        var url = URL.createObjectURL(blob);
        var finish = function (v) {
          if (done) return;
          done = true;
          a.onloadedmetadata = null;
          a.onerror = null;
          a.removeAttribute('src');
          try { URL.revokeObjectURL(url); } catch (e) { /* 忽略 */ }
          resolve(v);
        };
        a.preload = 'metadata';
        a.onloadedmetadata = function () {
          var d = a.duration;
          finish(d && isFinite(d) && d > 0 ? d : null);
        };
        a.onerror = function () { finish(null); };
        setTimeout(function () { finish(null); }, 5000);
        a.src = url;
      } catch (e) {
        resolve(null);
      }
    });
  }

  function readAsArrayBuffer(blob) {
    if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(new Error('文件读取失败')); };
      fr.readAsArrayBuffer(blob);
    });
  }

  /* ---------------- 片段管理 ---------------- */
  /**
   * 片段的有效时长（秒）：应用剪切范围后的长度。
   * 列表元信息、底部合计、体积估算、合并计划全部以此为准，
   * 保证"看到多少就是合并出多少"。
   */
  function segEffectiveDuration(seg) {
    if (!seg || !seg.duration) return 0;
    // 统一到核心层纯函数：无效剪切范围回退整段（与 segTrimFrames 一致）。
    // 旧实现返回 0 / 负值，界面承诺与实际 planMerge 输出相反。
    return AudioCore.effectiveDurationSec(seg.duration, seg.trimStart, seg.trimEnd);
  }

  function totalDuration() {
    var sum = 0;
    state.segments.forEach(function (s) { sum += segEffectiveDuration(s); });
    return sum;
  }

  /** 片段剪切范围 → 源 PCM 帧区间（无效范围回退整段） */
  function segTrimFrames(seg) {
    var len = seg.pcm ? seg.pcm.channels[0].length : 0;
    if (!len) return { start: 0, end: 0 };
    var start = typeof seg.trimStart === 'number'
      ? Math.max(0, Math.min(Math.round(seg.trimStart * seg.pcm.sampleRate), len)) : 0;
    var end = typeof seg.trimEnd === 'number'
      ? Math.max(0, Math.min(Math.round(seg.trimEnd * seg.pcm.sampleRate), len)) : len;
    if (end <= start) return { start: 0, end: len };
    return { start: start, end: end };
  }

  /**
   * 生成一个与原片段共享 blob / 解码 PCM 的副本对象（零拷贝）。
   * 合并管线只读输入，副本与原件共用同一份 PCM 不会互相干扰；
   * 原件尚未解码（或已被合并释放）时，副本标记 released，由调用方自行入队解码。
   */
  function makeSegmentCopy(seg, name) {
    state.seq++;
    return {
      id: 'seg' + state.seq,
      name: name || seg.name,
      source: seg.source,
      blob: seg.blob,
      url: null,
      pcm: seg.pcm,             // 共享引用：合并管线只读输入，释放仅断开各自引用
      audioBuffer: seg.audioBuffer,
      duration: seg.duration,
      sampleRate: seg.sampleRate,
      channels: seg.channels,
      decoding: false,
      failed: false,
      warn: seg.warn || null,    // 短音频/内置解码的试听警示必须随副本保留
      released: !seg.pcm,
      trimStart: seg.trimStart != null ? seg.trimStart : null,
      trimEnd: seg.trimEnd != null ? seg.trimEnd : null,
      trimOpen: false
    };
  }

  /** 复制片段：共享同一 blob 与 PCM 引用（零拷贝、零重新解码） */
  function copySegment(id) {
    if (state.busy) {
      refuse('当前正在合成，请先取消合成后再操作');
      return;
    }
    var seg = state.segments.find(function (s) { return s.id === id; });
    if (!seg) return;
    var pending = decodingCount();
    if (pending > 0) {
      // 读取中的片段 pcm 尚未就绪，复制会另排一次同一 blob 的解码（大文件峰值翻倍）
      refuse('有 ' + pending + ' 个片段正在读取，请稍后再试');
      return;
    }
    /* 与「整体复制」共用同一上限：逐行点"复制"同样能无限增长列表，
     * 500 段之后每次重绘都要为几千个节点做布局，标签页会直接卡死。 */
    if (state.segments.length >= MAX_SEGMENTS) {
      refuse('已达到 ' + MAX_SEGMENTS + ' 个片段上限。可以先合成现有片段，再重新导入合成后的文件');
      return;
    }
    clearUndoDelete(); // 列表结构改变，旧的删除撤销位置不再可靠
    var copy = makeSegmentCopy(seg, seg.name + ' 副本');
    state.segments.push(copy);
    // 原片段已解完但 pcm 为空（合并后被释放）时，为副本排一次按 blob 去重的解码
    if (copy.released) {
      copy.decoding = true;
      decodeQueue.push(copy);
    }
    renderList();
    if (copy.released) pumpQueue();
    setStatus('已复制「' + seg.name + '」');
  }

  /** 段数硬上限：防止误点 ×10 反复叠加后把标签页拖到卡死（500 段足够 40 分钟级合成） */
  var MAX_SEGMENTS = 500;

  /**
   * 整体复制：把当前列表按原顺序重复 times 遍（A B C → A B C A B C …）。
   * 副本与原件共享 blob / PCM，不额外占用音频数据内存，只增加列表行数与输出时长，
   * 对应"把几段短录音凑成一段长录音"的实际用途。
   */
  function duplicateAll(times) {
    if (state.busy) {
      refuse('当前正在合成，请先取消合成后再操作');
      return;
    }
    // 解码失败的片段不参与复制：复制只会把同一次失败再排一遍队
    var usable = state.segments.filter(function (s) { return !s.failed; });
    if (usable.length === 0) {
      refuse('请先导入音频片段');
      return;
    }
    var pending = decodingCount();
    if (pending > 0) {
      refuse('有 ' + pending + ' 个片段正在读取，请稍后再试');
      return;
    }
    var target = usable.length * times;
    if (target > MAX_SEGMENTS) {
      refuse('已达到 ' + MAX_SEGMENTS + ' 个片段上限。可以先合成现有片段，再重新导入合成后的文件');
      return;
    }

    clearUndoDelete(); // 重复操作会重建列表结构
    stopSegPlayback();
    var failed = state.segments.filter(function (s) { return s.failed; });
    var next = [];
    for (var pass = 0; pass < times; pass++) {
      for (var i = 0; i < usable.length; i++) {
        if (pass === 0) {
          next.push(usable[i]);          // 第一遍沿用原对象，保证 id / 试听状态不变
          continue;
        }
        var copy = makeSegmentCopy(usable[i]);
        // 不把副本塞进解码队列：它们与原件共用同一个 blob，合并前由
        // ensureAllDecoded 按 blob 去重、只解一次，避免 ×10 后同一文件被解 10 遍。
        next.push(copy);
      }
    }
    // 读取失败的片段原样留在末尾，不改变它们之间原有的先后
    for (var f = 0; f < failed.length; f++) next.push(failed[f]);

    state.segments = next;
    renderList();
    setStatus('已重复 ' + times + ' 次：' + usable.length + ' 段 → 共 ' +
      state.segments.length + ' 段，合计 ' + fmtTime(totalDuration()));
  }

  /**
   * 补够目标时长：沿用「整体重复」的零拷贝副本，按当前顺序追加副本，
   * 直到合计有效时长达到目标分钟数。只追加、不修改列表中原有的片段。
   *
   * 收尾的那一个副本**不继承剪切范围**：直接使用原导入文件的完整内容
   * （完整时长），让列表最后一段自然播完，而不是停在剪切点生硬断开。
   * 因此最终合计可能略超目标，这是「完整收尾」的必然代价。
   * 段数仍受 MAX_SEGMENTS 上限约束；超限时在改动列表前整体拒绝。
   * @param {number} minutes 目标时长（分钟）
   */
  function fillToMinutes(minutes) {
    if (state.busy) {
      refuse('当前正在合成，请先取消合成后再操作');
      return;
    }
    var usable = state.segments.filter(function (s) {
      return !s.failed && segEffectiveDuration(s) > 0;
    });
    if (usable.length === 0) {
      refuse('请先导入音频片段');
      return;
    }
    var pending = decodingCount();
    if (pending > 0) {
      refuse('有 ' + pending + ' 个片段正在读取，请稍后再试');
      return;
    }
    var target = minutes * 60;
    var total = 0;
    usable.forEach(function (s) { total += segEffectiveDuration(s); });
    if (total >= target) {
      setStatus('当前合计 ' + fmtTime(total) + '，已达到 ' + minutes + ' 分钟，无需补足');
      flashCoach('当前合计 ' + fmtTime(total) + '，已达到 ' + minutes + ' 分钟');
      return;
    }

    /* 先完整演算、再改列表：超 500 段上限时拒绝，不留半截结果。 */
    var room = MAX_SEGMENTS - state.segments.length;
    var plan = [];
    var acc = total;
    for (var i = 0; acc < target; i++) {
      if (plan.length >= room) {
        refuse('补够 ' + minutes + ' 分钟会超过 ' + MAX_SEGMENTS +
          ' 个片段上限。可以先合成现有片段，再重新导入合成后的文件');
        return;
      }
      var src = usable[i % usable.length];
      var eff = segEffectiveDuration(src);
      var closes = acc + eff >= target;
      plan.push(src);
      /* 收尾副本按完整原文件计算增量（可能比剪切后的更长），保证达标且自然结束 */
      acc += closes ? Math.max(eff, src.duration || 0) : eff;
    }

    clearUndoDelete(); // 整体复制/补够会重建列表结构
    stopSegPlayback();
    var copies = plan.map(function (src, idx) {
      var copy = makeSegmentCopy(src);
      if (idx === plan.length - 1) {
        copy.trimStart = null;
        copy.trimEnd = null;
        copy.trimOpen = false;
      }
      return copy;
    });
    var failed = state.segments.filter(function (s) { return s.failed; });
    var live = state.segments.filter(function (s) { return !s.failed; });
    state.segments = live.concat(copies, failed);
    renderList();
    setStatus('已补够 ' + minutes + ' 分钟：新增 ' + copies.length + ' 段 → 共 ' +
      state.segments.length + ' 段，合计 ' + fmtTime(totalDuration()) +
      '（最后一段使用完整原文件收尾）');
    flashCoach('已补够 ' + minutes + ' 分钟（合计 ' + fmtTime(totalDuration()) + '）');
  }

  /**
   * 随机排序：Fisher–Yates 洗牌，并保证结果与排序前不同（否则用户以为按钮失效）。
   * 解码失败的片段固定排在末尾，与「整体复制」保持一致。
   */
  function shuffleSegments() {
    if (state.busy) {
      refuse('当前正在合成，请先取消合成后再操作');
      return;
    }
    var usable = state.segments.filter(function (s) { return !s.failed; });
    if (usable.length < 2) {
      refuse('至少需要 2 个片段才能随机排序');
      return;
    }
    var failed = state.segments.filter(function (s) { return s.failed; });
    var ids = usable.map(function (s) { return s.id; });
    var unchanged = function () {
      for (var i = 0; i < ids.length; i++) {
        if (usable[i].id !== ids[i]) return false;
      }
      return true;
    };
    // 段数很少时存在"洗回原序"的概率，最多重试 6 次
    for (var attempt = 0; attempt < 6 && unchanged(); attempt++) {
      for (var i = usable.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var t = usable[i];
        usable[i] = usable[j];
        usable[j] = t;
      }
    }
    if (unchanged()) { // 兜底：交换前两段，确保用户看得到变化
      var t2 = usable[0];
      usable[0] = usable[1];
      usable[1] = t2;
    }
    clearUndoDelete(); // 随机排序会改变原索引
    stopSegPlayback();
    state.segments = usable.concat(failed);
    renderList();
    setStatus('已随机排序（共 ' + usable.length + ' 段）');
    flashCoach('已随机排序');
  }

  /** 重置某片段的剪切范围为整段 */
  function resetTrim(seg) {
    seg.trimStart = null;
    seg.trimEnd = null;
  }

  function estimateTargetRate() {
    var rates = [];
    state.segments.forEach(function (s) {
      if (s.failed) return; // 失败片段不参与合成，也不能影响预估采样率
      if (s.pcm) rates.push(s.pcm.sampleRate);
      // 流式合并会逐段释放 pcm，但解码时记录的 sampleRate 仍在：合并后列表
      // 若只剩 pcm=null 的片段，旧实现会退回 44100，把"合计/体积/采样率"
      // 显示成与实际产物（48kHz）不符的数字，且再合成一次又会变回来。
      else if (s.sampleRate > 0) rates.push(s.sampleRate);
    });
    return AudioCore.pickTargetRate(rates);
  }

  /**
   * 估算用片段输入：与 streamMerge 传给 planMerge 的结构一致。
   * pcm 在就用实际源帧数与 segTrimFrames；已释放 / 尚未解码时按
   * duration × sampleRate 推导等效帧长（planMerge 只读 pcm.channels[0].length）。
   */
  function planInputForEstimate(seg) {
    if (seg.pcm && seg.pcm.channels && seg.pcm.channels.length) {
      var t = segTrimFrames(seg);
      return { name: seg.name, pcm: seg.pcm, trimStart: t.start, trimEnd: t.end };
    }
    var rate = seg.sampleRate > 0 ? seg.sampleRate : 0;
    if (!rate) return null;
    var srcFrames = Math.round((seg.duration || 0) * rate);
    if (!(srcFrames > 0)) return null;
    var start = typeof seg.trimStart === 'number'
      ? Math.max(0, Math.min(Math.round(seg.trimStart * rate), srcFrames)) : 0;
    var end = typeof seg.trimEnd === 'number'
      ? Math.max(0, Math.min(Math.round(seg.trimEnd * rate), srcFrames)) : srcFrames;
    if (end <= start) { start = 0; end = srcFrames; }
    return {
      name: seg.name,
      pcm: { sampleRate: rate, channels: [{ length: srcFrames }] },
      trimStart: start, trimEnd: end
    };
  }

  /**
   * 复用实际合成的 planMerge 计算当前导出计划（剪切、重复、间隔、目标声道同口径）。
   * @returns {{plan:Object, gapSec:number}|null} 无可用片段或计划失败时 null
   */
  function buildEstimatedPlan() {
    var inputs = [];
    state.segments.forEach(function (s) {
      if (s.failed) return;
      var one = planInputForEstimate(s);
      if (one) inputs.push(one);
    });
    if (!inputs.length) return null;
    var gapSec = parseFloat($('gapRange') && $('gapRange').value) || 0;
    try {
      var plan = AudioCore.planMerge(inputs, {
        targetSampleRate: estimateTargetRate(),
        targetChannels: mergeTargetChannels(),
        gapSec: gapSec,
        fadeMs: 8
      });
      return { plan: plan, gapSec: gapSec };
    } catch (e) {
      return null;
    }
  }

  /**
   * 按计划估算导出字节数：WAV 精确（44 字节头 + 16bit PCM 数据）、
   * MP3 按 MPEG1 Layer III 帧长估算（+1 帧为 LAME 信息帧/尾帧开销）、
   * M4A 按 128kbps 近似（MediaRecorder 实际位率由浏览器决定）。
   */
  function estimateExportBytes(info) {
    var plan = info.plan;
    var dur = plan.totalFrames / plan.targetSampleRate;
    var bytes;
    var overWavLimit = false;
    if (state.format === 'wav') {
      try {
        bytes = AudioCore.wavByteLength(plan.totalFrames, plan.targetChannels, 16);
      } catch (eWav) {
        /* 预计超过 RIFF 单文件 4GB 上限：预估阶段只展示数值与说明，
         * 不能抛错中断 renderList（实际合成时由 buildWavHeader 给出明确错误）。 */
        overWavLimit = true;
        bytes = 44 + Math.round(plan.totalFrames) * plan.targetChannels * 2;
      }
    } else if (state.format === 'mp3') {
      var frames = Math.ceil(plan.totalFrames / 1152) + 1;
      bytes = frames * Math.floor(144 * state.bitrate * 1000 / plan.targetSampleRate);
    } else {
      bytes = dur * 128000 / 8;
    }
    return { bytes: bytes, dur: dur, plan: plan, overWavLimit: overWavLimit };
  }

  /**
   * 文件入队：立即生成「解码中」占位片段并渲染（用户瞬间看到反馈），
   * 然后按队列顺序解码，控制内存峰值。
   */
  function enqueueFiles(files, expectDurations) {
    /* 合并进行中禁止入列：doMerge/streamMerge 持有 state.segments 的 live 引用，
     * 此时 push 一个 pcm=null 的新段会让 streamMerge 读 s.pcm.sampleRate 抛错，
     * 且该行在 try 之外，OPFS 半成品与句柄不会被 abort 清理。 */
    if (state.busy) {
      setStatus('当前正在合成，请先取消合成后再导入', true);
      return;
    }
    var added = [];
    Array.prototype.forEach.call(files || [], function (file, i) {
      if (!file) return;
      state.seq++;
      var seg = {
        id: 'seg' + state.seq,
        name: file.name || '未命名音频',
        source: '导入',
        blob: file,
        decoding: true,
        failed: false,
        pcm: null,
        audioBuffer: null, // 解码时的 AudioBuffer（M4A 调度零拷贝复用）
        released: false,   // PCM 是否已在合并中被释放（重试时自动重新解码）
        duration: 0,
        sampleRate: 0,
        channels: 0,
        // 预期时长（秒）：仅应用内录音时提供，用于识别"解得出但与录制长度不符"的坏文件
        expectDuration: (expectDurations && expectDurations[i]) || 0,
        trimStart: null,   // 剪切范围（秒）；null = 不剪切
        trimEnd: null,
        trimOpen: false    // 剪切面板是否展开
      };
      state.segments.push(seg);
      added.push(seg);
    });
    if (!added.length) return;
    clearUndoDelete(); // 新导入改变列表，旧撤销作废
    resultClearedUntil = 0; // 全新导入开始，不再延续上一轮「结果已清除」提示
    renderList();
    setStatus('已加入 ' + added.length + ' 个文件，正在读取（' + added[0].name + '）…');
    added.forEach(function (seg) { decodeQueue.push(seg); });
    pumpQueue();
  }

  /**
   * 估算一个片段解码后的内存峰值（AudioBuffer + 转出的 Float32 PCM 各一份）。
   *
   * 倍数取"文件大小 → 解码后常驻字节"的经验值：WAV 约 4–8 倍，
   * 压缩音频随码率变化很大（128kbps 约 48 倍，320kbps 约 19 倍），取 24 倍作为
   * 中位估计。AAC / MP4 走主线程 WASM 解码，两路并行不会更快（只是把同一颗
   * CPU 切片），因此直接标记为"独占"，避免白白抬高峰值。
   */
  function estimateDecodeBytes(seg) {
    var size = seg && seg.blob && seg.blob.size ? seg.blob.size : 0;
    var name = (seg && seg.name) || '';
    var type = (seg && seg.blob && seg.blob.type) || '';
    if (/\.(m4a|mp4|mov|aac)$/i.test(name) || /mp4|m4a|aac/i.test(type)) {
      return 2 * 1024 * 1024 * 1024;
    }
    var isWav = /\.wav$/i.test(name) || /wav/i.test(type);
    return Math.round(size * (isWav ? 6 : 24));
  }

  /**
   * 批量解码时把列表重建合并到一次（最多约 12 次/秒）。
   * 每解完一段就整表重建是 O(n²) 的 DOM 工作：20 个文件要重建 20 次，
   * 实测布局耗时占总导入时间的一成以上。
   */
  function scheduleListRender() {
    listRenderDirty = true;
    if (listRenderTimer) return;
    listRenderTimer = setTimeout(function () {
      listRenderTimer = null;
      if (!listRenderDirty) return;
      listRenderDirty = false;
      renderList();
    }, 80);
  }

  function flushListRender() {
    if (listRenderTimer) { clearTimeout(listRenderTimer); listRenderTimer = null; }
    if (!listRenderDirty) return;
    listRenderDirty = false;
    renderList();
  }

  function startDecode(seg) {
    decodeActive++;
    decodePcmInFlight += estimateDecodeBytes(seg);
    decodeSegment(seg).then(function () {
      finishDecode(seg);
    }).catch(function (err) {
      // decodeSegment 内部已尽力处理常见失败；这里兜住意外 rejection，
      // 否则计数永远不归还，后续导入的片段再也不会解码。
      if (!seg.removed) {
        seg.decoding = false;
        seg.failed = true;
        // 失败后不保留半成品解码数据，避免异常分支残留大块 PCM / AudioBuffer
        seg.pcm = null;
        seg.audioBuffer = null;
        seg.released = false;
        seg.duration = 0;
        seg.sampleRate = 0;
        seg.channels = 0;
        seg.errorMsg = '读取异常：' + (err && err.message ? err.message : err);
        setStatus(seg.errorMsg, true);
      }
      renderList(true);
      finishDecode(seg);
    });
  }

  function finishDecode(seg) {
    decodeActive = Math.max(0, decodeActive - 1);
    decodePcmInFlight = Math.max(0, decodePcmInFlight - estimateDecodeBytes(seg));
    pumpQueue();
  }

  function pumpQueue() {
    while (decodeQueue.length) {
      var next = decodeQueue[0];
      if (decodeActive > 0) {
        if (decodeActive >= DECODE_MAX) break;
        // 第二路只在内存预算内开启；大文件保持独占，避免峰值翻倍
        if (decodePcmInFlight + estimateDecodeBytes(next) > DECODE_PCM_BUDGET) break;
      }
      decodeQueue.shift();
      startDecode(next);
    }
    if (decodeActive === 0 && !decodeQueue.length) flushListRender();
  }

  /* ---------------- 解码降级链（V0.3.2） ----------------
   * 平台 decodeAudioData 在部分环境会失败（Android 厂商内核、桌面 Chrome 的
   * AAC、含异常标签的 MP3 等）。失败后按魔数嗅探实际格式，能用内置解析器的
   * 直接解：WAV → 自研 RIFF 解析器；MP3 → mp3 解码器（lamejs 只编码，
   * 因此内置 wasm 版 mpg123）。仍不支持的格式给出精确原因与建议。
   * ------------------------------------------------------ */
  var mp3DecoderLib = null;
  var mp3DecoderPromise = null;

  /** 从内联 base64 还原并执行 mpg123-decoder（NUL 安全，原因见 build.js 注释） */
  function loadMp3DecoderModule() {
    if (window['mpg123-decoder']) return;
    var b64 = window.__MP3DEC_B64;
    if (!b64) throw new Error('内置解码器未随页面加载');
    if (typeof TextDecoder !== 'function') {
      throw new Error('浏览器缺少 TextDecoder，无法启用内置解码器');
    }
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    var src = new TextDecoder('utf-8').decode(bytes);
    (0, eval)(src); // 间接 eval：在全局作用域执行 UMD，挂载 window['mpg123-decoder']
  }

  /** 惰性初始化内置 MP3 解码器（仅在平台解码失败时加载，不增加正常路径成本） */
  function getMp3Decoder() {
    if (mp3DecoderPromise) return mp3DecoderPromise;
    try {
      loadMp3DecoderModule();
    } catch (e) {
      mp3DecoderPromise = Promise.reject(e);
      return mp3DecoderPromise;
    }
    var lib = window['mpg123-decoder'];
    if (!lib || typeof lib.MPEGDecoder !== 'function') {
      mp3DecoderPromise = Promise.reject(new Error('内置 MP3 解码器未加载'));
      return mp3DecoderPromise;
    }
    mp3DecoderLib = new lib.MPEGDecoder();
    mp3DecoderPromise = mp3DecoderLib.ready.then(function () { return mp3DecoderLib; });
    return mp3DecoderPromise;
  }

  function loadAacDecoderModule() {
    if (window['aac-decoder']) return;
    var b64 = window.__AACDEC_B64;
    if (!b64) throw new Error('内置 AAC 解码器未随页面加载');
    if (typeof TextDecoder !== 'function') {
      throw new Error('浏览器缺少 TextDecoder，无法启用内置 AAC 解码器');
    }
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    var src = new TextDecoder('utf-8').decode(bytes);
    (0, eval)(src); // 间接 eval：挂载 globalThis['aac-decoder']
  }

  /**
   * 惰性初始化内置 WASM AAC 解码器（faad2 内核，与平台解码器完全独立）。
   * @param {Uint8Array|null} asc AudioSpecificConfig（MP4 esds 里提取）；
   *        null = ADTS 裸流模式（由解码器自行识别）
   */
  /* ⚠️ ASC 是构造时写死进 faad2 实例的，实例不可跨配置复用：
   *   · 绑定 ASC 的实例调 decodeFile() 会被库直接拒绝（ADTS 路径）；
   *   · 未绑定 ASC 的实例解 MP4 裸帧只能靠猜，采样率/声道数会错。
   * 因此缓存必须按 ASC 分键。只缓存一个实例时，第二个采样率或声道数不同的
   * AAC 文件会按上一个文件的配置解码——时长与音高都不对且不报错（例如 48 kHz
   * 素材按 44.1 kHz 解，整段慢 8.8%）；先解过 MP4 再导入 .aac 裸流则必然失败。
   * 解码本身由 withWasmLock 串行，换实例时不会有别的调用正在使用它。 */
  var aacDecoders = new Map(); // ASC 键 → Promise<decoder>
  var aacDecoderOrder = [];    // 淘汰顺序（FIFO）
  var AAC_DECODER_CACHE = 4;   // 上限：常见素材的不同 ASC 配置通常只有两三种

  /** ASC 字节 → 缓存键；null/空 = ADTS 裸流模式 */
  function ascCacheKey(asc) {
    if (!asc || !asc.length) return 'adts';
    var s = 'asc:';
    for (var i = 0; i < asc.length; i++) {
      s += (asc[i] < 16 ? '0' : '') + asc[i].toString(16);
    }
    return s;
  }

  function getAacDecoder(asc) {
    var key = ascCacheKey(asc);
    if (aacDecoders.has(key)) return aacDecoders.get(key);
    var promise;
    try {
      loadAacDecoderModule();
      var lib = window['aac-decoder'];
      if (!lib || typeof lib.AACDecoder !== 'function') {
        throw new Error('内置 AAC 解码器未加载');
      }
      var dec = asc
        ? new lib.AACDecoder({ audioSpecificConfig: asc })
        : new lib.AACDecoder();
      promise = dec.ready.then(function () { return dec; });
    } catch (e) {
      promise = Promise.reject(e);
    }
    aacDecoders.set(key, promise);
    aacDecoderOrder.push(key);
    // 超出上限淘汰最早的一例；wasm 实例不会自动回收，必须显式 free
    while (aacDecoderOrder.length > AAC_DECODER_CACHE) {
      var oldKey = aacDecoderOrder.shift();
      if (oldKey === key || !aacDecoders.has(oldKey)) continue;
      var oldPromise = aacDecoders.get(oldKey);
      aacDecoders.delete(oldKey);
      oldPromise.then(function (oldDec) {
        try { oldDec.free(); } catch (e) { /* 已释放或不支持，忽略 */ }
      }, function () { /* 本来就没建起来，无需释放 */ });
    }
    return promise;
  }

  /**
   * WASM AAC 解码：安卓平台 AAC 解码器（MediaCodec）会随机丢帧且不报错，
   * 平台解码结果比基准短时改用此路径——faad2 在 WASM 里跑，全平台行为一致。
   * @param {Uint8Array} bytes 完整文件字节
   * @param {string} container sniffFormat 的 container（'mp4' 或 'aac-adts'）
   * @returns {Promise<{pcm:Object, decoder:string}|null>} null = 结构不支持
   */
  async function fallbackDecodeAac(bytes, container) {
    var ex = null;
    var adts = container === 'aac-adts';
    if (!adts) {
      ex = AudioCore.mp4ExtractAac(bytes);
      if (!ex) return null;
    }
    return withWasmLock(async function () {
      var dec = await getAacDecoder(adts ? null : ex.asc);
      var out = adts ? await dec.decodeFile(bytes) : await dec.decodeFrames(ex.frames);
      if (!out || !out.samplesDecoded || !out.channelData || !out.channelData.length) {
        throw new Error('内置 AAC 解码器未产出音频数据');
      }
      if ((out.errors || []).length) {
        console.warn('内置 AAC 解码器报了 ' + out.errors.length + ' 个非致命错误');
      }
      return {
        pcm: { sampleRate: out.sampleRate, channels: out.channelData },
        decoder: 'wasm-faad2'
      };
    });
  }

  /** 用内置 mpg123 解码一段裸 MPEG 流（来源可能是容器内提取出的 MP3 切片） */
  /* 内置解码器（faad2 / mpg123）都是单实例，decode 调用会改写实例内部状态。
   * 允许两路导入并发后，必须把"用内置解码器"的段落串起来，否则两个文件
   * 会互相污染输出。排队只影响内置路径；平台 decodeAudioData 不受影响。 */
  var wasmChain = Promise.resolve();
  function withWasmLock(fn) {
    var run = wasmChain.then(fn, fn);
    wasmChain = run.then(function () {}, function () {});
    return run;
  }

  async function decodeMpegStream(bytes) {
    return withWasmLock(async function () {
      var dec = await getMp3Decoder();
      var out = await dec.decode(bytes);
      if (!out || !out.samplesDecoded || !out.channelData || !out.channelData.length) {
        throw new Error('内置 MP3 解码器未产出音频数据');
      }
      // mpg123 会把单声道上混为双声道；channelData 是每次 decode 新分配的
      // Float32Array（非 wasm 堆视图），可直接作为 PCM 声道持有
      return {
        pcm: { sampleRate: out.sampleRate, channels: out.channelData },
        decoder: 'mpg123'
      };
    });
  }

  /**
   * 兜底：在容器字节流里提取内部的 MPEG 音频帧并解码。
   *
   * 用于「容器声明与实际编码不一致」的文件——MP3-in-WAV（fmt 0x0055）、
   * MP4 容器里的 MPEG audio 音轨、扩展名被改过的 MP3 等。这类文件平台解码器
   * 与容器解析器都会失败，但音频数据本身是合法的 MPEG 帧。
   * V0.4.0 及更早版本没有内置解析器，mp4/wav 全靠平台解码，某些环境能直接解开；
   * 现在补上这条显式通道，不再依赖平台解码器的宽容度。
   *
   * @returns {Promise<?{pcm:Object, decoder:string, embedded:Object}>} null = 没有可提取的帧
   */
  async function extractEmbeddedMp3(bytes) {
    var ex = null;
    try {
      ex = AudioCore.mp3ExtractStream(bytes);
    } catch (e) {
      return null; // 提取本身出错一律视为"没有"，不吞掉原始错误语义
    }
    if (!ex) return null;
    var res = await decodeMpegStream(ex.data);
    res.decoder = 'mpg123-embedded';
    res.embedded = ex;
    return res;
  }

  /**
   * 兜底解码：按嗅探到的实际格式选择内置解析器。
   * @param {Uint8Array} bytes 文件字节
   * @param {Object} info sniffFormat 结果
   * @returns {Promise<{pcm:Object, decoder:string}|null>} null = 该格式无内置解析器
   */
  async function fallbackDecode(bytes, info) {
    if (info.container === 'wav') {
      try {
        return { pcm: AudioCore.decodeWav(bytes), decoder: 'wav' };
      } catch (eWav) {
        // MP3-in-WAV：data 块里是 MPEG 帧，按 PCM 解析只会得到满幅噪声，因此
        // decodeWav 对压缩格式显式报错。此时改走帧提取，而不是把文件判死。
        var embWav = await extractEmbeddedMp3(bytes);
        if (embWav) return embWav;
        throw eWav;
      }
    }
    if (info.container === 'mp3') {
      return await decodeMpegStream(bytes);
    }
    // MP4/M4A（AAC）与 ADTS 裸流：安卓平台 AAC 解码器会随机丢帧，
    // 失败或丢帧时改用内置 faad2（WASM）解码
    if (info.container === 'mp4' || info.container === 'aac-adts') {
      var r = await fallbackDecodeAac(bytes, info.container);
      if (r) return r;
      // 不是 AAC 音轨（MP4 + MPEG audio）或 stsd/esds 结构与预期不符：
      // 退回帧级提取，把容器里的 MP3 切片捞出来
      return await extractEmbeddedMp3(bytes);
    }
    // 未知容器：平台解码器已经拒绝，最后再试一次帧提取，
    // 能救回扩展名/容器头损坏但音频数据完好的文件
    try {
      return await extractEmbeddedMp3(bytes);
    } catch (eUnk) {
      return null;
    }
  }

  async function decodeSegment(seg) {
    try {
      var buf = await readAsArrayBuffer(seg.blob);
      await getCtx();

      /* ⚠️ 关键约定：decodeAudioData 会接管（detach）传入的 ArrayBuffer，
       * 而且**失败时也 detach**（Chrome/WebKit 实测：成功/失败两种路径事后
       * byteLength 均为 0）。因此任何"解码之后还要用的字节"都必须是独立副本，
       * 不能直接持有同一个 buffer 的视图——否则降级链拿到的永远是 0 字节，
       * 会被误判成"空文件（0 字节）"。
       *
       * 做法：解码前先用 slice 复制一份头部（≤64KB）用于嗅探；只有当嗅探结果
       * 表明有对应内置解析器时，才在失败后重新读一次全文交给兜底解析器。
       * 这样成功路径零额外开销，失败路径也只有一次按需重读。 */
      var headLen = Math.min(buf.byteLength, SNIFF_HEAD_BYTES);
      var headBytes = new Uint8Array(buf.slice(0, headLen)); // slice = 独立副本

      var audioBuf = null;
      var primaryErr = null;
      var attemptDurs = [];

      /* 安卓 MediaCodec 解 AAC 会随机丢帧（实测：54.36s 容器只解出 50.15s，丢 4.2s），
       * 且不报错——表现为内容里一阵阵掉样本（刺啦声）、总时长缩短。
       * 丢帧与调度相关、非确定性：多解几次取最长结果可显著缓解。
       * ⚠️ decodeAudioData 每次都会 detach 输入，重试前必须重新读文件。 */
      var trueDur = seg.expectDuration > 0 ? seg.expectDuration : null;
      if (!trueDur) {
        /* MP4/MOV：优先用音频轨 mdhd 的时长，而不是 <audio> 的媒体总时长。
         * mov 的媒体时长由最长的轨（通常是视频）主导，iOS 录屏尤其明显——
         * 视频往往比音频长。拿媒体时长当「解码是否丢帧」的基准，会把视频多出的
         * 那几秒误判成丢帧，进而按比例校正采样率，听感就是整段变调。
         * 此刻 buf 尚未被 decodeAudioData detach，可直接在其上建视图读取。 */
        var sniffDur = AudioCore.sniffFormat(headBytes);
        if (sniffDur.container === 'wav') {
          /* WAV 的 data 长度与 byteRate 都在头里：直接算，精确且无需等媒体元素。
           * 实测每个文件省 10–15ms，顺序导入多个文件时是可见的等待。 */
          var wavDur = AudioCore.wavDurationSec(headBytes, seg.blob.size);
          if (wavDur > 0) trueDur = wavDur;
        } else if (sniffDur.container === 'mp4') {
          try {
            var trackDur = AudioCore.mp4AudioTrackDuration(new Uint8Array(buf));
            /* 下限保护：分片 MP4（MediaRecorder 直接产出的 fMP4）里 mdhd 往往只
             * 记录单个分片的时长（实测 3 秒的录音读到 0.045 秒）。把它当基准会把
             * 正常音频按比例"加速"成几十万赫兹的假采样率，听感是整段变调。
             * 用文件体积能容纳的最短时长做下限：低于它说明这个值不可信。 */
            var minPlausible = seg.blob.size ? (seg.blob.size * 8 / 512000) : 0;
            if (trackDur && isFinite(trackDur) && trackDur > 0 && trackDur >= minPlausible) {
              trueDur = trackDur;
            }
          } catch (eDur) { /* 结构不支持 → 回退到媒体时长 */ }
        }
        if (!trueDur) {
          var mediaDur0 = await probeMediaDuration(seg.blob);
          if (mediaDur0 && isFinite(mediaDur0) && mediaDur0 > 0) trueDur = mediaDur0;
        }
      }
      var closeEnough = function (d) {
        return !trueDur || Math.abs(d - trueDur) / trueDur < 0.02;
      };
      var MAX_ATTEMPTS = trueDur ? 4 : 1;

      /* MP4 / MOV：优先走内置解封装 + faad2，而不是先交给平台解码器。
       * 理由：安卓 MediaCodec 解 AAC 会丢帧、出毛刺（V0.5.2 的根因）；而基于时长的
       * 校验只能识别"变短"，识别不了"时长正常但内容有毛刺"。直接走内置路径，三个
       * 平台行为一致、结果可预测，也才真正做到"导入即提取内部音轨"。
       * 解封装/解码失败、或解出的时长明显短于基准时，仍回退到平台解码器。 */
      var preFb = null;
      // 清掉上一次的解析失败原因，避免错误信息串到别的文件上
      if (AudioCore.mp4ExtractAac) AudioCore.mp4ExtractAac.lastReason = null;
      var sniffPre = AudioCore.sniffFormat(headBytes);
      if (sniffPre.container === 'mp4') {
        try {
          preFb = await fallbackDecodeAac(new Uint8Array(buf), 'mp4');
        } catch (ePre) {
          preFb = null;
        }
        if (!preFb) {
          // 音轨不是 AAC（MP4 + MPEG audio），或 fMP4/异常结构没有 stbl：
          // 接着试帧级切片提取，仍失败才交回平台解码器
          try {
            preFb = await extractEmbeddedMp3(new Uint8Array(buf));
          } catch (ePre2) {
            preFb = null;
          }
        }
        // 解码期间该片段可能已被移除
        if (!state.segments.some(function (s) { return s.id === seg.id; })) return;
        if (preFb) {
          var preSec = AudioCore.pcmDurationSec(preFb.pcm);
          /* 三种情况都视为内置解析不可信，交回平台：
           * ① 解不出时长；② 短于"有效音频"下限（典型：fMP4 的 moov 里 stbl 几乎没有
           * 样本，真实数据在 moof 里）；③ 明显短于音频轨声明的时长。 */
          if (!(preSec > 0) || preSec < MIN_VALID_SEC ||
              (trueDur && preSec < trueDur * 0.97)) {
            preFb = null;
          }
        }
      }

      var best = null;
      for (var att = 0; !preFb && att < MAX_ATTEMPTS; att++) {
        if (att > 0) setStatus('音频读取异常，正在重试（' + (att + 1) + '/' + MAX_ATTEMPTS + '）…');
        var ab = att === 0 ? buf : await readAsArrayBuffer(seg.blob);
        var one = null;
        try {
          one = await decodeAudioData(ab);
        } catch (e) {
          if (!best) primaryErr = e; // 平台解码器失败 → 走降级链
        }
        // 解码期间该片段可能已被移除
        if (!state.segments.some(function (s) { return s.id === seg.id; })) return;
        if (one && one.length > 0) {
          attemptDurs.push(+one.duration.toFixed(2));
          if (!best || one.duration > best.duration) best = one;
          if (closeEnough(one.duration)) break; // 已与基准一致，无需重试
        }
      }
      audioBuf = best;

      /* 部分损坏/不被支持的文件，平台解码器会"成功"返回一个 0 帧的 AudioBuffer
       * （Chrome/Edge 实测：魔数合法但内容无效的 MP3 → duration 0、不报错）。
       * 若按成功处理，合并时该段会被 planMerge 静默跳过——用户那一段无声无息消失，
       * 全是这类文件时还会抛出内部的 "planMerge: 所有片段均为空"。因此必须当失败，
       * 并继续走降级链让内置解析器再试一次。 */
      var platformSuspicious = false;
      var shortWarning = null;
      if (audioBuf && audioBuf.length === 0) {
        primaryErr = new Error('平台解码器返回了 0 帧音频（文件很可能损坏或不完整）');
        audioBuf = null;
        platformSuspicious = true;
      } else if (audioBuf) {
        var abRate = audioBuf.sampleRate;
        var abDur = audioBuf.duration;
        if (!(abRate > 0) || !isFinite(abRate) || !(abDur > 0) || !isFinite(abDur)) {
          primaryErr = new Error('平台解码器返回了无效的采样率或时长');
          audioBuf = null;
          platformSuspicious = true;
        } else {
          // 「警告但保留」：极短但非零的结果保留并挂警示；只有无效时长才转降级链
          var primaryAssessment = AudioCore.assessShortAudio(abDur, MIN_VALID_SEC);
          if (!primaryAssessment.valid) {
            primaryErr = new Error('平台解码器返回了无效时长（文件很可能损坏或不完整）');
            audioBuf = null;
            platformSuspicious = true;
          } else {
            shortWarning = primaryAssessment.warning;
          }
        }
      }

      if (audioBuf) {
        /* 解码速度校正（丢帧兜底）：重试后仍比基准短，说明丢帧在多次解码中都发生了。
         * 先尝试 WASM AAC 解码器（faad2，不走平台解码器）——若它解出更完整的结果
         * （更接近基准时长），优先采用；仅当 WASM 不可用/失败时才按比例校正采样率
         * （缺口无法补回，只能拉回总时长）。 */
        var usedWasm = false;
        var decRate = audioBuf.sampleRate;
        var declaredDur = audioBuf.duration;
        var decFix = null;
        if (trueDur && audioBuf.duration < trueDur * 0.97) {
          var sniff2 = AudioCore.sniffFormat(headBytes);
          if (sniff2.container === 'mp4' || sniff2.container === 'aac-adts') {
            try {
              setStatus('音频读取异常，正在改用兼容方式…');
              var fullBytes = new Uint8Array(await readAsArrayBuffer(seg.blob));
              var wasmRes = await fallbackDecodeAac(fullBytes, sniff2.container);
              var wasmRate = wasmRes && wasmRes.pcm ? wasmRes.pcm.sampleRate : 0;
              var wasmDur = (wasmRes && wasmRes.pcm && wasmRate > 0 && isFinite(wasmRate))
                ? wasmRes.pcm.channels[0].length / wasmRate : 0;
              if (isFinite(wasmDur) && wasmDur > audioBuf.duration * 1.02 &&
                  wasmRate > 0 && isFinite(wasmRate)) {
                usedWasm = true;
                seg.pcm = wasmRes.pcm;
                seg.audioBuffer = null; // WASM 重建的 PCM 与 AudioBuffer 无关
                decRate = wasmRes.pcm.sampleRate;
                declaredDur = wasmDur;
                decFix = '基准 ' + trueDur.toFixed(2) + 's / 平台解出 ' + audioBuf.duration.toFixed(2) +
                  's → 内置解码器解出 ' + wasmDur.toFixed(2) + 's（完整）';
                shortWarning = shortWarning ||
                  ('本机 AAC 解码丢帧，已改用内置解码器（解出 ' + wasmDur.toFixed(1) + 's），建议试听确认');
              }
            } catch (eW) {
              console.warn('WASM AAC 解码失败，回退采样率校正：', eW);
            }
          }
        }
        if (!usedWasm && trueDur) {
          var devT = Math.abs(declaredDur - trueDur) / trueDur;
          if (devT > 0.03) {
            /* 校正倍率与最终采样率都必须落在合理范围（0.25~4 倍、4000~384000 Hz）；
             * 异常声明时长（损坏 mdhd / 伪造基准）不能拿来强行换算采样率。 */
            var corr = AudioCore.safeRateCorrection(decRate, declaredDur, trueDur);
            if (corr) {
              decRate = corr.rate;
              decFix = '基准 ' + trueDur.toFixed(2) + 's / 解出 ' + declaredDur.toFixed(2) +
                's（重试 ' + attemptDurs.length + ' 次）→ 有效采样率按 ' + decRate + 'Hz 校正';
              shortWarning = shortWarning ||
                ('本机解码丢帧（解出 ' + declaredDur.toFixed(1) + 's / 应为 ' +
                 trueDur.toFixed(1) + 's），已校正速度但缺口无法补回，建议改用 MP3/WAV 素材');
            } else {
              decFix = null;
              shortWarning = shortWarning ||
                ('本机解码时长与基准差异异常（解出 ' + declaredDur.toFixed(1) + 's / 基准 ' +
                 trueDur.toFixed(1) + 's），未做速度校正，建议改用 MP3/WAV 素材');
            }
          }
        }

        if (!usedWasm) {
          seg.pcm = audioBufferToPcm(audioBuf);
          seg.pcm.sampleRate = decRate;
        }
        if (decFix && !usedWasm) {
          // AudioBuffer 自带的采样率声明是错的，M4A 调度路径不能再用它
          // （会按错误速度播放），改由 PCM 重建；PCM 同时拷贝为独立数组，
          // 解除对 AudioBuffer 内存的依赖。
          seg.audioBuffer = null;
          var own = [];
          for (var ci = 0; ci < seg.pcm.channels.length; ci++) {
            own.push(new Float32Array(seg.pcm.channels[ci]));
          }
          seg.pcm.channels = own;
        } else if (!usedWasm) {
          seg.audioBuffer = audioBuf; // 保留引用：M4A 调度可直接复用
        }
        seg.decodeFixNote = decFix;
        seg.released = false;      // 复制片段自己解完后必须清标记，否则下次合并又全量重解一遍
        seg.warn = shortWarning; // 极短音频保留但给出试听警示；正常结果为 null
        /* 时长必须以「帧数 ÷ 实际采用的采样率」为准：校正后的 PCM 帧数没变，
         * 只有采样率被改小，播放时间按 原率 ÷ 新率 放大（declaredDur × 原率 ÷ 新率）。
         * 旧写法把比例写反了（新率 ÷ 原率），校正过的片段会被报成更短的时间：
         * 列表合计、体积估算与剪切上限全部按这个值走，成品却按真实帧数输出，
         * 正好破坏"看到多少就是合成出多少"的约定。 */
        if (!(decRate > 0) || !isFinite(decRate)) decRate = audioBuf.sampleRate;
        var finalDur = usedWasm ? declaredDur : declaredDur * (audioBuf.sampleRate / decRate);
        if (!(finalDur > 0) || !isFinite(finalDur)) finalDur = declaredDur;
        seg.duration = finalDur;
        seg.sampleRate = decRate;
        seg.channels = audioBuf.numberOfChannels;
        seg.decodeAttempts = attemptDurs;
        diagSeg(seg, '平台 decodeAudioData' +
          (usedWasm ? '（丢帧 → 已改用内置 faad2）' : '') +
          (attemptDurs.length > 1 ? '（重试 ' + attemptDurs.length + ' 次）' : '') +
          (decFix ? '（速度已校正）' : ''));
        seg.decoding = false;
        if (seg.removed) return; // 解码期间被删除：不再渲染/汇报幽灵片段
        scheduleListRender();
        var rest = decodeQueue.length + Math.max(0, decodeActive - 1);
        reportDecodeStatus(seg, '已读取「' + seg.name + '」（' + fmtTime(seg.duration) + '）' +
          (rest > 0 ? '，队列还剩 ' + rest + ' 个' : '') +
          '。当前共 ' + state.segments.length + ' 段，合计 ' + fmtTime(totalDuration()));
        return;
      }

      // ---- 降级链 ----
      // 注意：此处只能用 headBytes（独立副本）。传给平台解码器的那份 buf 已在上一步
      // 被 detach，任何基于它的视图长度都会变成 0。
      var info = AudioCore.sniffFormat(headBytes);
      seg.sniff = info;
      var fb = preFb, fbErr = null;   // 内置优先路径已解好则直接复用，不重复解码
      try {
        if (!fb) {
          /* 不按容器白名单过滤：所有格式都交给兜底链，由它决定能否处理。
           * 旧实现只把 wav/mp3/mp4/aac-adts 送进兜底链，其余（ogg、flac、m4b 等）
           * 直接判死——但"容器声明与实际编码不符"的文件恰恰常落在这类容器里
           * （Ogg 头包着 MP3 数据、扩展名被改过）。切片提取是纯帧级判断，
           * 与应用层认不认识这个容器无关，因此不该被白名单挡住。
           * 确实不支持的格式仍返回 null，错误信息与原来一致。 */
          var fullBuf = await readAsArrayBuffer(seg.blob);
          fb = await fallbackDecode(new Uint8Array(fullBuf), info);
        }
      } catch (e2) {
        fbErr = e2;
      }
      if (!state.segments.some(function (s) { return s.id === seg.id; })) return;
      // 兜底解析器产出 0 帧仍按失败处理（绝不允许片段静默消失）；
      // 极短但有效的结果按「警告但保留」进入列表并显示黄色警示行。
      var fbSec = fb ? AudioCore.pcmDurationSec(fb.pcm) : 0;
      var fbAssessment = AudioCore.assessShortAudio(fbSec, MIN_VALID_SEC);
      var fbShortWarn = null;
      if (fb && !fbAssessment.valid) {
        fb = null;
        fbErr = new Error('内置解析器未解出有效音频，文件很可能损坏');
      } else if (fb) {
        fbShortWarn = fbAssessment.warning;
      }
      if (fb) {
        seg.pcm = fb.pcm;
        seg.audioBuffer = null; // 无 AudioBuffer，M4A 路径会按 PCM 重建
        seg.released = false;   // 同平台解码路径：解完即清，避免重复解码
        seg.duration = AudioCore.pcmDurationSec(fb.pcm);
        seg.sampleRate = fb.pcm.sampleRate;
        seg.channels = fb.pcm.channels.length;
        // 容器声明与实际编码不符时，记录提取到的切片规模，供诊断面板与提示使用
        if (fb.embedded) {
          seg.embedNote = '容器内 MP3 帧 ' + fb.embedded.frames + ' 帧 / ' +
            fb.embedded.segments + ' 段（起始偏移 ' + fb.embedded.startOffset +
            '，' + fb.embedded.sampleRate + 'Hz）';
        }
        diagSeg(seg, '内置 ' + (fb.decoder || '?'));
        seg.decoding = false;
        seg.usedFallback = true;
        // 平台只解出一小段（典型：损坏 MP3 被解成几十毫秒噪声）时，内置解析器的结果
        // 未必可信——它可能是把垃圾数据硬解出来的。此时仍采用其输出（否则那段会静默消失），
        // 但必须显式标注，让用户试听确认后再决定是否留下。
        seg.warn = fbShortWarn || (platformSuspicious
          ? '平台解码结果为 0 帧，内容由内置解码器还原，请试听确认后再合成'
          : null);
        var label = (fb.decoder === 'mpg123' ? 'MP3/MPEG'
          : fb.decoder === 'wasm-faad2' ? 'AAC'
          : fb.decoder === 'mpg123-embedded' ? '容器内 MP3 切片' : 'WAV');
        if (seg.removed) return;
        scheduleListRender();
        if (fb.embedded) {
          reportDecodeStatus(seg, '「' + seg.name + '」容器与内部编码不一致（识别为 ' +
            (info.label || '未知容器') + '，内部含 MP3 数据），已自动提取 ' +
            fb.embedded.frames + ' 帧读取完成：' + fmtTime(seg.duration) +
            '，合计 ' + fmtTime(totalDuration()));
        } else if (preFb) {
          reportDecodeStatus(seg, '「' + seg.name + '」已用内置解码器（' + label +
            '）提取内部音轨：' + fmtTime(seg.duration) + '，合计 ' + fmtTime(totalDuration()));
        } else if (platformSuspicious) {
          reportDecodeStatus(seg, '「' + seg.name + '」平台解码结果异常，已改用内置解码器（' + label +
            '）解出 ' + fmtTime(seg.duration) +
            '，请试听确认内容是否完整，若不满意可删除该片段');
        } else {
          reportDecodeStatus(seg, '「' + seg.name + '」平台解码器不支持，已用内置解码器（' + label +
            '）读取完成：' + fmtTime(seg.duration) + '，合计 ' + fmtTime(totalDuration()));
        }
        return;
      }
      // 无内置解析器：抛出带格式信息与建议的错误
      throw decorateDecodeError(seg, info, primaryErr, fbErr);
    } catch (err) {
      if (seg.removed || !state.segments.some(function (s) { return s.id === seg.id; })) return;
      seg.decoding = false;
      seg.failed = true;
      // 失败后释放可能已部分写入的 PCM / AudioBuffer（blob 保留用于显示文件信息）；
      // 时长/采样率/声道归零，避免失败行（尤其重解码失败）继续计入合计与预估
      seg.pcm = null;
      seg.audioBuffer = null;
      seg.released = false;
      seg.duration = 0;
      seg.sampleRate = 0;
      seg.channels = 0;
      seg.errorMsg = err && err.message ? err.message : String(err);
      renderList();
      reportDecodeStatus(seg, seg.errorMsg, true);
    }
  }

  /** 解码状态汇报：合并/取消进行中不覆盖进度与取消提示；已删除片段不产生幽灵提示 */
  function reportDecodeStatus(seg, msg, isError) {
    if (!seg || seg.removed || state.busy) return;
    setStatus(msg, isError);
  }

  /** 组装可操作的解码失败信息（含文件大小、检测格式、建议） */
  function decorateDecodeError(seg, info, primaryErr, fbErr) {
    var sizeTxt = seg.blob && typeof seg.blob.size === 'number' ? fmtSize(seg.blob.size) : '大小未知';
    var reason = primaryErr && primaryErr.message ? primaryErr.message : '平台解码器不支持该文件';
    var parts = [
      '「' + seg.name + '」解码失败：' + reason,
      '（文件 ' + sizeTxt + ' · 检测为 ' + (info.label || '未知格式') + '）'
    ];
    /* 具体失败原因优先于通用建议：内置解析器给出的诊断最能说明问题。
     * 旧顺序把 info.advice 放在最前，导致"内置解析为什么失败"永远看不到，
     * 用户只能看到"平台解码器拒绝"这类笼统说法。 */
    if (fbErr) {
      parts.push('。内置解析器也失败：' + (fbErr.message || fbErr));
    } else {
      var builtin = null;
      try {
        if (AudioCore.mp4ExtractAac && AudioCore.mp4ExtractAac.lastReason) {
          builtin = AudioCore.mp4ExtractAac.lastReason;
        }
      } catch (e) { /* 忽略 */ }
      if (builtin) parts.push('。内置解析未成功：' + builtin);
    }
    if (info.advice) parts.push('。建议：' + info.advice + '（转换方法见页脚「格式转换」）');
    else if (!fbErr) parts.push('。可能是文件损坏或不完整，可尝试重新导出该文件，或点下方「兼容模式」重新选择');
    return new Error(parts.join(''));
  }

  function removeSegment(id) {
    // 合并进行中禁止增删：streamMerge 持有的是开始时捕获的片段数组，
    // 此时删除只会从界面上消失，结果里仍然包含——必须先取消合并
    if (state.busy) {
      setStatus('当前正在合成，请先取消合成后再调整片段列表', true);
      return;
    }
    var idx = -1;
    for (var i = 0; i < state.segments.length; i++) {
      if (state.segments[i].id === id) { idx = i; break; }
    }
    if (idx < 0) return;
    var seg = state.segments[idx];
    clearUndoDelete(); // 新删除覆盖旧撤销
    var hadResult = !!state.mergedBlob && !$('resultBox').hidden;
    var canUndo = !seg.decoding; // 正在读取的片段不进入撤销，避免与解码队列竞态
    if (state.playingId === id) stopSegPlayback();
    if (seg.url) { URL.revokeObjectURL(seg.url); seg.url = null; }
    // 仍在排队、或正在解码的片段一并标记：否则解码完成后仍会写状态栏/重渲染，
    // 让用户看到"已解码「已删除的片段」"这种幽灵提示。
    seg.removed = true;
    decodeQueue = decodeQueue.filter(function (q) { return q.id !== id; });
    state.segments.splice(idx, 1);
    if (canUndo) undoDelete = { seg: seg, index: idx, timer: 0 };
    renderList();
    if (canUndo) {
      showUndoDelete(seg, hadResult);
    } else if (!hadResult) {
      setStatus('已删除「' + seg.name + '」');
      flashCoach('已删除「' + seg.name + '」', false);
    }
  }

  /* ---------------- 删除撤销 / 失败片段批量清理 ---------------- */
  function hideUndoUi() {
    var btn = $('btnUndoDelete');
    if (btn) btn.hidden = true;
    document.documentElement.classList.remove('has-undo');
  }

  /** 清掉待撤销状态（不做列表重绘；由调用方随后 renderList / updateActionBar） */
  function clearUndoDelete() {
    if (undoDelete && undoDelete.timer) clearTimeout(undoDelete.timer);
    undoDelete = null;
    hideUndoUi();
  }

  function expireUndoDelete() {
    if (!undoDelete) return;
    undoDelete = null;
    hideUndoUi();
    // 撤销窗口已过：若状态栏还停在「可撤销」，同步改成已确认，避免误导
    if ($('status').textContent.indexOf('可撤销') >= 0) setStatus('删除已确认');
    if (state.segments.length === 0) {
      updateStepStates();
      $('actionBar').hidden = true;
      updateCoach();
    } else {
      updateActionBar();
    }
  }

  function showUndoDelete(seg, hadResult) {
    var btn = $('btnUndoDelete');
    var shortName = seg.name && seg.name.length > 16 ? seg.name.slice(0, 15) + '…' : (seg.name || '片段');
    btn.setAttribute('aria-label', '撤销删除「' + (seg.name || '片段') + '」');
    btn.hidden = false;
    document.documentElement.classList.add('has-undo');
    resultClearedUntil = 0; // 删除提示合并了「结果已清除」，不再单独续期
    undoDelete.timer = setTimeout(expireUndoDelete, UNDO_TIMEOUT);
    if (hadResult) {
      var msg = '上次结果已清除；已删除「' + shortName + '」，可撤销';
      setStatus(msg, true);
      flashCoach(msg, true);
    } else {
      setStatus('已删除「' + shortName + '」，可撤销');
      flashCoach('已删除「' + shortName + '」', false);
    }
  }

  function undoDeleteSegment() {
    if (state.busy) {
      refuse('当前正在合成，请先取消合成后再撤销');
      return;
    }
    if (!undoDelete) return;
    var item = undoDelete;
    if (item.timer) clearTimeout(item.timer);
    undoDelete = null;
    hideUndoUi();
    item.seg.removed = false;
    var idx = Math.max(0, Math.min(item.index, state.segments.length));
    state.segments.splice(idx, 0, item.seg);
    renderList();
    var restoredName = item.seg.name && item.seg.name.length > 16 ? item.seg.name.slice(0, 15) + '…' : (item.seg.name || '片段');
    setStatus('已恢复「' + item.seg.name + '」');
    flashCoach('已恢复「' + restoredName + '」');
  }

  function removeFailedSegments() {
    if (state.busy) {
      refuse('当前正在合成，请先取消合成后再清理片段');
      return;
    }
    var failed = state.segments.filter(function (s) { return s.failed; });
    if (!failed.length) return;
    clearUndoDelete();
    failed.forEach(function (s) {
      s.removed = true;
      if (s.url) { URL.revokeObjectURL(s.url); s.url = null; }
    });
    decodeQueue = decodeQueue.filter(function (q) { return !q.removed; });
    state.segments = state.segments.filter(function (s) { return !s.failed; });
    renderList();
    setStatus('已移除 ' + failed.length + ' 个无法读取的片段');
    flashCoach('已移除 ' + failed.length + ' 个无法读取的片段');
  }

  /* ---------------- 片段试听 ---------------- */
  function stopSegPlayback() {
    var player = $('segPlayer');
    try { player.pause(); } catch (e) { /* 忽略 */ }
    player.removeAttribute('src');
    state.playingId = null;
  }

  function toggleSegPlayback(id) {
    if (state.busy) return; // 合并中试听会覆盖进度/取消提示
    var player = $('segPlayer');
    if (state.playingId === id) {
      stopSegPlayback();
      renderList(true);
      setStatus('已停止试听');
      return;
    }
    var seg = state.segments.find(function (s) { return s.id === id; });
    if (!seg) return;
    if (!seg.blob || seg.decoding || seg.failed) {
      setStatus('该片段暂不可试听', true);
      return;
    }
    stopSegPlayback();
    if (!seg.url) seg.url = URL.createObjectURL(seg.blob);
    player.src = seg.url;
    state.playingId = id;
    renderList(true);
    player.play().then(function () {
      setStatus('正在试听「' + seg.name + '」，再次点击 ▶ 停止');
    }).catch(function (err) {
      setStatus('播放失败：' + (err && err.message ? err.message : err), true);
      stopSegPlayback();
      renderList(true);
    });
  }

  /* ---------------- 输出格式 ---------------- */
  function detectFormats() {
    // M4A 依赖 MediaRecorder 的 mp4 录制能力（iOS Safari / 较新 Chrome/Edge）
    if (typeof MediaRecorder !== 'undefined' &&
        (MediaRecorder.isTypeSupported('audio/mp4') ||
         MediaRecorder.isTypeSupported('audio/mp4;codecs=mp4a.40.2'))) {
      state.m4aSupported = true;
      $('fmtM4a').hidden = false;
    }
    // MP3 依赖内联的 lamejs
    if (!(window.lamejs && typeof window.lamejs.Mp3Encoder === 'function')) {
      var mp3Btn = document.querySelector('#formatGroup .seg-btn[data-fmt="mp3"]');
      if (mp3Btn) {
        mp3Btn.disabled = true;
        mp3Btn.title = '编码器未加载';
      }
    }
  }

  /* ---------------- 输出偏好记忆 ----------------
   * 首次访问仍默认 WAV；只有用户手动切换后才写入 localStorage，下次打开沿用。
   * 读取时严格校验取值与当前浏览器编码能力，脏数据/不可用编码回退默认值。 */
  function readPref(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function writePref(key, value) {
    try { window.localStorage.setItem(key, value); } catch (e) { /* 隐私模式：仅本次生效 */ }
  }
  function canEncodeFormat(fmt) {
    if (fmt === 'mp3') return !!(window.lamejs && typeof window.lamejs.Mp3Encoder === 'function');
    if (fmt === 'm4a') return !!state.m4aSupported;
    return fmt === 'wav';
  }
  function loadOutputPrefs() {
    var fmt = readPref(PREF_KEYS.format);
    if (fmt !== 'wav' && fmt !== 'mp3' && fmt !== 'm4a') fmt = 'wav';
    if (!canEncodeFormat(fmt)) fmt = 'wav';
    var br = parseInt(readPref(PREF_KEYS.bitrate), 10);
    if (BITRATES.indexOf(br) < 0) br = 128;
    state.bitrate = br;
    $('bitrateSel').value = String(br);
    var rawGap = readPref(PREF_KEYS.gap);
    var gap = rawGap === null ? 0 : parseFloat(rawGap);
    if (!isFinite(gap) || gap < 0 || gap > 3) gap = 0;
    gap = Math.round(gap * 10) / 10; // 对齐 0.1 步长，避免浮点尾数写回
    $('gapRange').value = String(gap);
    $('gapValue').textContent = gap.toFixed(1) + ' 秒';
    $('normalizeChk').checked = readPref(PREF_KEYS.normalize) !== '0'; // 默认开启
    setFormat(fmt);
  }

  function setFormat(fmt, persist) {
    if (state.busy) return; // 合并期间格式已由 plan/编码器固定，禁止切换
    if (fmt === 'm4a' && !state.m4aSupported) return;
    state.format = fmt;
    var btns = document.querySelectorAll('#formatGroup .seg-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('active', btns[i].dataset.fmt === fmt);
    }
    $('bitrateRow').hidden = fmt !== 'mp3';
    updateFormatHint();
    updateSizeEstimate();
    updateMergeButton();
    if (persist) writePref(PREF_KEYS.format, fmt);
  }

  /**
   * 整次合并的目标声道数（单一决策点）。
   * WAV/MP3：全部片段单声道 → 1，否则 → 2；M4A 走独立调度路径，恒为立体声。
   * 头部、编码器、交织缓冲全部从同一个 plan.targetChannels 派生，禁止逐段变化。
   */
  function mergeTargetChannels() {
    if (state.format === 'm4a') return 2;
    var live = state.segments.filter(function (s) { return !s.failed; });
    return AudioCore.pickTargetChannels(live);
  }

  function updateFormatHint() {
    var hint;
    if (state.format === 'wav') {
      // 与 updateSizeEstimate 一致：按实际目标声道数计算每秒字节，不能写死立体声
      hint = 'WAV 无损：约 ' + fmtSize(estimateTargetRate() * mergeTargetChannels() * 2) +
        '/秒（' + (mergeTargetChannels() === 1 ? '单声道' : '立体声') + '），兼容性最好，适合存档。';
    } else if (state.format === 'mp3') {
      hint = 'MP3 有损压缩：体积约为 WAV 的 1/10，编码在本地完成，长文件需要几十秒。';
      /* 实测：本项目的 lamejs 在 64/96 kbps 反而比 128 kbps 慢约 2.9 倍，
         选低位率既不会更快也不会明显更省时间，必须明示避免用户误选。 */
      if (state.bitrate < 128) {
        hint += ' 注意：' + state.bitrate + ' kbps 在本编码器上反而比 128 kbps 慢约 2–3 倍，追求速度请选 128 kbps。';
      }
      if (mergeTargetChannels() === 1) {
        hint += ' 已检测到全部片段为单声道，将按单声道编码（更快、体积更小）。';
      }
    } else {
      hint = 'M4A(AAC) 实时编码：按播放速度录制合成结果，耗时与音频等长，期间请保持页面在前台。';
    }
    $('formatHint').textContent = hint;
  }

  function updateSizeEstimate() {
    var total = totalDuration();
    // 与 streamMerge 的 planMerge 同口径：包含剪切、声道归一与片段间静音间隔
    var info = total > 0 ? buildEstimatedPlan() : null;
    if (!info) {
      $('sizeEst').textContent = '';
      return;
    }
    var est = estimateExportBytes(info);
    var plan = est.plan;
    var rate = plan.targetSampleRate;
    var channels = plan.targetChannels;
    var bytes = est.bytes;
    var gapFrames = plan.gapFrames * Math.max(0, plan.parts.length - 1);
    var text = '预计约 ' + fmtSize(bytes) +
      '（' + Math.round(rate / 1000) + 'kHz · ' + (channels === 1 ? '单声道' : '立体声') +
      ' · 当前 ' + state.segments.length + ' 段合计 ' + fmtTime(total) +
      (gapFrames > 0 ? ' · 含间隔 ' + fmtTime(gapFrames / rate) : '') + '）';
    if (state.format === 'wav' && bytes > WAV_LARGE_BYTES) {
      var mp3Bytes = (Math.ceil(plan.totalFrames / 1152) + 1) *
        Math.floor(144 * state.bitrate * 1000 / rate);
      text += '。文件较大，发微信建议改用 MP3（预计约 ' + fmtSize(mp3Bytes) + '）';
    }
    if (est.overWavLimit) {
      text += '。预计超过 WAV 单文件 4GB 上限，实际合成会报错，可改用 MP3 或分段合并';
    }
    $('sizeEst').textContent = text;
  }

  /* ---------------- 列表渲染 ---------------- */
  /** 清理已生成的合并结果（列表变动后结果即过期） */
  function hideResult() {
    // 结果被丢弃时若上传仍在进行，立即中断，避免回调把旧链接写回新界面
    if (uploadState.busy && uploadState.xhr) {
      try { uploadState.xhr.abort(); } catch (e) { /* 忽略 */ }
    }
    var a = $('resultAudio');
    try { a.pause(); } catch (e) { /* 忽略 */ }
    a.removeAttribute('src');
    a.hidden = true;
    if (state.mergedUrl) {
      URL.revokeObjectURL(state.mergedUrl);
      state.mergedUrl = null;
    }
    state.mergedBlob = null;
    state.resultSaved = false;
    $('resultBox').hidden = true;
  }

  /** 列表改动 / 清空导致既有合成结果被丢弃时，在始终可见的底栏给出明确提示 */
  function announceResultCleared() {
    resultClearedUntil = Date.now() + 4000;
    setStatus(RESULT_CLEARED_MSG, true);
    flashCoach(RESULT_CLEARED_MSG, true);
  }

  /** 离开页面提醒：合成中，或已有成品但尚未保存/分享/生成保存链接 */
  function hasUnsavedWork() {
    return state.busy || (!!state.mergedBlob && !state.resultSaved);
  }

  function onBeforeUnload(e) {
    if (!hasUnsavedWork()) return undefined;
    e.preventDefault();
    e.returnValue = '';
    return '';
  }

  function updateActionBar() {
    var bar = $('actionBar');
    updateStepStates(); // 空列表时底栏隐藏，但步骤状态仍要更新
    if (state.segments.length === 0) {
      if (!undoDelete) {
        bar.hidden = true;
        updateCoach();
        return;
      }
      // 删除最后一个片段后的短暂撤销窗口：保留底栏，让「撤销」可点
      bar.hidden = false;
      $('actionSummary').textContent = '0 段 · 列表为空';
      updateCoach();
      return;
    }
    bar.hidden = false;
    var decoding = decodingCount();
    var total = totalDuration();
    var text = state.segments.length + ' 段 · 合计 ' + fmtTime(total);
    if (decoding > 0) text = '正在读取 ' + decoding + ' 个…（' + text + '）';
    $('actionSummary').textContent = text;
    updateCoach();
  }

  /**
   * 三步状态：仅切换序号块配色（普通灰 / 当前蓝 / 完成绿）。
   * 纯视觉标记，不参与任何流程判断——步骤是否"完成"只由列表与结果推导。
   */
  function updateStepStates() {
    var steps = document.querySelectorAll('.step-card[data-step]');
    if (!steps.length) return;
    var hasSeg = state.segments.length > 0;
    var done = !$('resultBox').hidden && !!state.mergedBlob;
    for (var i = 0; i < steps.length; i++) {
      var n = steps[i].getAttribute('data-step');
      var isDone = (n === '1' && hasSeg) || (n === '2' && done) || (n === '3' && done);
      var isCurrent = (n === '1' && !hasSeg) || (n === '2' && hasSeg && !done);
      steps[i].classList.toggle('is-done', isDone);
      steps[i].classList.toggle('is-current', isCurrent && !isDone);
    }
  }

  /**
   * 底部那行"现在该点什么"。
   * 目标用户不会自己判断下一步，所以这里按状态直接给一句可执行的指令，
   * 并且**点名按钮上的字**（「重复 10 次」「合成一个文件」），让人一眼对上号。
   */
  /** 拒绝操作的统一出口：既写进状态栏，也闪现在底栏（那里一定看得见） */
  function refuse(msg) {
    setStatus(msg, true);
    flashCoach(msg, true);
  }

  function updateCoach() {
    var p = $('coach');
    if (!p || coachTimer) return; // 临时提示优先，计时结束后自动回落
    p.classList.remove('coach-error');

    if (state.busy) {
      p.textContent = '正在合成';   // 具体百分比由 setProgress 补上
      return;
    }
    if (!$('resultBox').hidden && state.mergedBlob) {
      p.textContent = '合成完成，可以试听或保存';
      return;
    }
    if (decodingCount() > 0) {
      p.textContent = '正在读取音频，请稍候';
      return;
    }
    if (state.segments.some(function (s) { return s.failed; })) {
      p.textContent = '有片段无法读取，请删除后再合成';
      p.classList.add('coach-error');
      return;
    }
    if (state.segments.length === 0) {
      p.textContent = '请先导入音频';
      return;
    }
    p.textContent = '点击「合成一个文件」开始处理';
  }

  /* ---------------- 「↓ 跳至底部」辅助导航 ---------------- */
  /** 列表里最后一个有效片段行（跳过末尾的读取失败行） */
  function findJumpTarget() {
    var ul = $('segmentList');
    if (!ul) return null;
    for (var i = ul.children.length - 1; i >= 0; i--) {
      var li = ul.children[i];
      if (li.classList && li.classList.contains('seg') && !li.classList.contains('failed')) return li;
    }
    return null;
  }

  /** 目标行是否完整位于视口内且没有被底部固定栏遮挡 */
  function isJumpTargetVisible() {
    if (!jumpTargetLi || !document.documentElement.contains(jumpTargetLi)) return false;
    var rect = jumpTargetLi.getBoundingClientRect();
    var vh = window.innerHeight || document.documentElement.clientHeight || 0;
    var bar = $('actionBar');
    var barTop = (bar && !bar.hidden) ? bar.getBoundingClientRect().top : vh;
    var limit = Math.min(barTop, vh) - 12; // 固定栏上方再留 12px，保证操作按钮也露出
    return rect.top >= 0 && rect.bottom <= limit;
  }

  /** 只在显隐状态改变时写 DOM；不重排、不重建列表、不改片段数据 */
  function updateJumpButtonVisibility() {
    var btn = $('btnJumpBottom');
    if (btn) {
      var hide = !jumpTargetLi || isJumpTargetVisible();
      if (btn.hidden !== hide) btn.hidden = hide;
    }
    var topBtn = $('btnBackTop');
    if (topBtn) {
      var foot = $('listFoot');
      var y = window.pageYOffset || document.documentElement.scrollTop || 0;
      var hideTop = !foot || foot.hidden || y <= BACK_TOP_EPS;
      if (topBtn.hidden !== hideTop) topBtn.hidden = hideTop;
    }
  }

  function cancelJumpCheck() {
    if (!jumpRafId) return;
    if (window.cancelAnimationFrame) window.cancelAnimationFrame(jumpRafId);
    else clearTimeout(jumpRafId);
    jumpRafId = 0;
  }

  /** 滚动/缩放高频事件合并到每帧最多一次几何读取 */
  function scheduleJumpCheck() {
    if (jumpRafId) return;
    var run = function () {
      jumpRafId = 0;
      updateJumpButtonVisibility();
    };
    jumpRafId = window.requestAnimationFrame ? window.requestAnimationFrame(run) : setTimeout(run, 16);
  }

  function setJumpListeners(on) {
    if (on === jumpListening) return;
    jumpListening = on;
    if (on) {
      window.addEventListener('scroll', scheduleJumpCheck, false);
      window.addEventListener('resize', scheduleJumpCheck, false);
    } else {
      window.removeEventListener('scroll', scheduleJumpCheck, false);
      window.removeEventListener('resize', scheduleJumpCheck, false);
      cancelJumpCheck();
    }
  }

  /**
   * 每次列表重建后同步目标与按钮状态（导入/复制/删除/重复/补够/排序/拖拽/清空都会走到）。
   * 「回到顶部」位于列表底部，只要列表非空就可能随整页滚动，因此监听按列表存在与否挂载；
   * 仅无有效跳转目标时只隐藏「跳至底部」，不提前解绑「回到顶部」需要的滚动检测。
   */
  function syncJumpButton() {
    jumpTargetLi = findJumpTarget();
    var btn = $('btnJumpBottom');
    if (!jumpTargetLi) {
      if (btn) btn.hidden = true;
    }
    if (state.segments.length === 0) {
      var topBtn = $('btnBackTop');
      if (topBtn) topBtn.hidden = true;
      setJumpListeners(false);
      return;
    }
    setJumpListeners(true);
    updateJumpButtonVisibility();
  }

  /** 回到页面顶部：普通模式平滑滚动，减弱动态或旧内核直接定位；不改数据/列表/页面结构 */
  function backToTop() {
    var y = window.pageYOffset || document.documentElement.scrollTop || 0;
    if (y <= BACK_TOP_EPS) {
      updateJumpButtonVisibility();
      return;
    }
    var reduce = false;
    try {
      reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { /* 老内核无 matchMedia：按即时定位处理 */ }
    var supportsSmooth = 'scrollBehavior' in document.documentElement.style;
    if (supportsSmooth) {
      window.scrollTo({ top: 0, left: 0, behavior: reduce ? 'auto' : 'smooth' });
    } else {
      window.scrollTo(0, 0);
    }
    scheduleJumpCheck(); // 即时定位（减弱动态）或平滑滚动期间都及时刷新显隐
  }

  function jumpToLastSegment() {
    var target = jumpTargetLi;
    if (!target || !document.documentElement.contains(target)) {
      target = findJumpTarget();
      jumpTargetLi = target;
    }
    if (!target) {
      updateJumpButtonVisibility();
      return;
    }
    if (isJumpTargetVisible()) {
      updateJumpButtonVisibility();
      return;
    }

    var reduce = false;
    try {
      reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { /* 老内核无 matchMedia：按即时定位处理 */ }
    var supportsSmooth = 'scrollBehavior' in document.documentElement.style;
    if (supportsSmooth && typeof target.scrollIntoView === 'function') {
      // 居中定位：无论目标行在列表末尾还是后面还有失败占位行，都完整露出且不贴底栏
      target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    } else {
      /* 老内核不认 scrollIntoView 选项：保持整页自然滚动，手动把目标行居中到固定栏上方 */
      var bar = $('actionBar');
      var barH = (bar && !bar.hidden) ? bar.getBoundingClientRect().height : 0;
      var vh = window.innerHeight || document.documentElement.clientHeight;
      var visibleH = Math.max(180, vh - barH);
      var rect = target.getBoundingClientRect();
      var y = (window.pageYOffset || document.documentElement.scrollTop || 0) +
        rect.top - Math.max(12, (visibleH - rect.height) / 2);
      y = Math.max(0, Math.min(y, Math.max(0, document.documentElement.scrollHeight - vh)));
      window.scrollTo(0, y);
    }
    scheduleJumpCheck(); // 即时定位（减弱动态）或平滑滚动期间都及时刷新显隐
  }

  /**
   * 渲染片段列表。
   * @param {boolean} [keepResult] 为 true 时不清理已生成的合并结果（试听场景用）
   */
  function renderList(keepResult) {
    // 拖拽把手按下后，DOM 里的 li 正在被 insertBefore 移动。此时若因解码完成等
    // 异步回调重建列表，segDrag.li 会指向游离节点，出现重复行或拖拽失效。
    // 推迟到 endDrag 之后补渲染；副作用（估算/按钮状态）仍然立即执行。
    if (segDrag) { pendingRender = true; return; }
    /* 本次同步重建已经包含了所有待渲染的改动，必须撤掉排队的延迟重建。
     * 否则它会晚 80ms 再执行一次 renderList()，而那时如果合成已经结束，
     * hideResult() 会把刚生成的成品整块清掉——表现为"按钮点了、状态写着合成完成，
     * 结果区却空白"，且每次「再次合成」必现（复解码后必有一次排队重建）。 */
    if (listRenderTimer) { clearTimeout(listRenderTimer); listRenderTimer = null; }
    listRenderDirty = false;
    clearCoachFlash();
    var hadResult = !keepResult && !!state.mergedBlob && !$('resultBox').hidden;
    if (!keepResult) hideResult();
    updateActionBar();
    updateSizeEstimate();
    updateFormatHint(); // 片段变化会改变目标声道数/低位率提示，需同步刷新
    updateMergeButton();
    pendingRender = false;

    var ul = $('segmentList');
    ul.textContent = '';
    /* 空列表时不显示"每行右边四个按钮…"和"清空列表"：没有行可操作，
       这两块只会让首屏更吵，也容易让人以为要先点"清空"。 */
    var noSeg = state.segments.length === 0;
    $('listHead').hidden = noSeg;
    $('listLegend').hidden = noSeg;
    $('listFoot').hidden = noSeg;
    var failedCount = 0;
    state.segments.forEach(function (s) { if (s.failed) failedCount++; });
    var cleanFailedBtn = $('btnRemoveFailed');
    if (cleanFailedBtn) {
      cleanFailedBtn.hidden = failedCount === 0;
      cleanFailedBtn.textContent = failedCount > 0 ? '移除 ' + failedCount + ' 个无法读取的片段' : '';
    }

    if (noSeg) {
      ul.appendChild(el('li', 'empty', '暂无音频片段，请先导入音频。'));
      $('listCount').textContent = '0 段';
      syncJumpButton();
      if (hadResult) announceResultCleared();
      return;
    }

    // 列表标题栏同时给出数量与总时长（与底部操作栏保持一致）
    $('listCount').textContent = state.segments.length + ' 段 · 合计 ' + fmtTime(totalDuration());

    state.segments.forEach(function (seg, i) {
      var cls = 'seg';
      if (seg.decoding) cls += ' decoding';
      if (seg.failed) cls += ' failed';
      var li = el('li', cls);
      li.dataset.id = seg.id;
      if (state.playingId === seg.id) li.classList.add('playing');

      // 拖动把手（pointer events 排序，兼容鼠标与触摸）
      var drag = el('span', 'seg-drag', '⠿');
      drag.title = '按住拖动，可以上下换位置';
      li.appendChild(drag);

      var info = el('div', 'seg-info');
      info.appendChild(el('div', 'seg-name', (i + 1) + '. ' + seg.name));
      info.appendChild(el('div', 'seg-meta', segMetaText(seg)));
      if (seg.warn) info.appendChild(el('div', 'seg-warn', '⚠ ' + seg.warn));
      if (seg.trimOpen && !seg.decoding && !seg.failed) info.appendChild(buildTrimPanel(seg));
      li.appendChild(info);

      /* 操作按钮一律带中文：图标单看认不出（尤其 ⧉ / ✂），
         而"试听 / 剪切 / 复制 / 删除"读一遍就知道按了会发生什么。 */
      var actions = el('div', 'seg-actions');
      var playing = state.playingId === seg.id;
      var play = el('button', 'seg-act play', playing ? '⏸ 停止' : '▶ 试听');
      play.type = 'button';
      play.title = '听一下这一段';
      play.dataset.act = 'play';
      if (seg.decoding || seg.failed) play.disabled = true;
      var trimBtn = el('button', 'seg-act', '✂ 剪切');
      trimBtn.type = 'button';
      trimBtn.title = '剪掉这一段的开头或结尾';
      trimBtn.dataset.act = 'trim';
      if (seg.decoding || seg.failed) trimBtn.disabled = true;
      var copyBtn = el('button', 'seg-act', '⧉ 复制');
      copyBtn.type = 'button';
      copyBtn.title = '再放一份相同的';
      copyBtn.dataset.act = 'copy';
      if (state.busy) copyBtn.disabled = true;
      var del = el('button', 'seg-act danger', '✕ 删除');
      del.type = 'button';
      del.title = '这一段不要了';
      del.dataset.act = 'del';
      actions.appendChild(play);
      actions.appendChild(trimBtn);
      actions.appendChild(copyBtn);
      actions.appendChild(del);
      li.appendChild(actions);

      ul.appendChild(li);
    });

    syncJumpButton();
    if (hadResult) {
      announceResultCleared();
    } else if (resultClearedUntil && Date.now() < resultClearedUntil) {
      // 复制已释放 PCM 的片段会立刻解码并触发另一次列表重绘：保住刚给出的清除提示
      setStatus(RESULT_CLEARED_MSG, true);
      flashCoach(RESULT_CLEARED_MSG, true);
    }
  }

  /** 片段元信息文本（含剪切范围提示） */
  function segMetaText(seg) {
    if (seg.decoding) return '正在读取…';
    if (seg.failed) return '无法读取：' + (seg.errorMsg || '格式不支持');
    var text = seg.source + (seg.usedFallback ? '（内置解码）' : '') + ' · ' +
      fmtTime(segEffectiveDuration(seg)) +
      ' · ' + Math.round(seg.sampleRate / 1000) + 'kHz · ' +
      (seg.channels === 1 ? '单声道' : seg.channels + ' 声道');
    if (typeof seg.trimStart === 'number' || typeof seg.trimEnd === 'number') {
      text += ' · 已剪切 ' + fmtSec(seg.trimStart || 0) + '–' +
        fmtSec(seg.trimEnd != null ? seg.trimEnd : seg.duration);
    }
    return text;
  }

  function fmtSec(sec) {
    var s = Math.max(0, sec || 0);
    var m = Math.floor(s / 60);
    var r = s - m * 60;
    // 「警告但保留」会放行 50ms 级片段，1 位小数会全部显示成 0.0
    var digits = (s > 0 && s < 1) ? 3 : 1;
    return m + ':' + (r < 10 ? '0' : '') + r.toFixed(digits);
  }

  /** 构建片段剪切面板（起止时间滑杆 + 数字输入） */
  function buildTrimPanel(seg) {
    var dur = seg.duration || 0;
    var start = typeof seg.trimStart === 'number' ? seg.trimStart : 0;
    var end = typeof seg.trimEnd === 'number' ? seg.trimEnd : dur;
    var panel = el('div', 'trim-panel');
    panel.dataset.role = 'trim';
    // 「警告但保留」放行 50ms 级片段：0.1s 步长会大于片段总长，滑杆与数字框都不可用
    var shortClip = dur > 0 && dur < 1;
    var step = shortClip ? String(Math.max(0.0001, dur / 100)) : '0.1';
    var digits = shortClip ? 3 : 1;

    function row(label, which, value, max) {
      var r = el('div', 'trim-row');
      r.appendChild(el('span', 'trim-label', label));
      var range = document.createElement('input');
      range.type = 'range';
      range.className = 'trim-range';
      range.min = '0';
      range.max = String(max);
      range.step = step;
      range.value = String(value);
      range.dataset.trim = which;
      r.appendChild(range);
      var num = document.createElement('input');
      num.type = 'number';
      num.className = 'trim-num';
      num.min = '0';
      num.max = String(max);
      num.step = step;
      num.value = value.toFixed(digits);
      num.dataset.trim = which;
      r.appendChild(num);
      return r;
    }

    panel.appendChild(row('起点', 'start', start, dur));
    panel.appendChild(row('终点', 'end', end, dur));

    var times = el('div', 'trim-times');
    times.dataset.role = 'trim-times';
    times.textContent = fmtSec(start) + ' → ' + fmtSec(end) +
      '（保留 ' + fmtSec(Math.max(0, end - start)) + '）';
    panel.appendChild(times);

    var ops = el('div', 'trim-ops');
    var reset = el('button', 'btn ghost tiny', '恢复整段');
    reset.type = 'button';
    reset.dataset.act = 'trim-reset';
    var done = el('button', 'btn ghost tiny', '完成');
    done.type = 'button';
    done.dataset.act = 'trim-done';
    ops.appendChild(reset);
    ops.appendChild(done);
    panel.appendChild(ops);
    return panel;
  }

  /** 就地更新某片段的元信息与剪切面板时间显示（不重渲列表，避免打断滑杆拖动） */
  function refreshSegRow(seg) {
    var li = $('segmentList').querySelector('.seg[data-id="' + seg.id + '"]');
    if (!li) return;
    var meta = li.querySelector('.seg-meta');
    if (meta) meta.textContent = segMetaText(seg);
    var start = typeof seg.trimStart === 'number' ? seg.trimStart : 0;
    var end = typeof seg.trimEnd === 'number' ? seg.trimEnd : seg.duration;
    /* 滑杆与数字框互为镜像：拖动滑杆时数字框同步更新，输入数字时滑杆同步移动。
       正在编辑的那个输入框不覆写，避免打断用户输入小数点或中间值。 */
    var panel = li.querySelector('.trim-panel');
    if (panel) {
      var shortClip = seg.duration > 0 && seg.duration < 1;
      var digits = shortClip ? 3 : 1;
      var inputs = panel.querySelectorAll('[data-trim]');
      for (var i = 0; i < inputs.length; i++) {
        var input = inputs[i];
        if (input === document.activeElement) continue;
        var v = input.dataset.trim === 'start' ? start : end;
        input.value = input.classList.contains('trim-num') ? v.toFixed(digits) : String(v);
      }
    }
    var times = li.querySelector('[data-role="trim-times"]');
    if (times) {
      times.textContent = fmtSec(start) + ' → ' + fmtSec(end) +
        '（保留 ' + fmtSec(Math.max(0, end - start)) + '）';
    }
    updateActionBar();
    updateSizeEstimate();
  }

  /** 从 DOM 事件目标解析出 trim 输入对应的片段与方向 */
  function trimTargetFrom(input) {
    var li = input.closest('.seg');
    if (!li) return null;
    var seg = state.segments.find(function (s) { return s.id === li.dataset.id; });
    if (!seg) return null;
    return { seg: seg, which: input.dataset.trim };
  }

  /* ---------------- 录音 ---------------- */
  /**
   * 录音容器候选顺序（按平台）。
   *
   * 为什么要分平台：Chromium 130 前后开始支持 `audio/mp4` 录制，于是"mp4 排第一"
   * 的旧顺序会让**安卓/桌面 Chromium 静默地改用 AAC 容器录音**，而这批设备过去
   * 一直录的是 webm/opus。AAC 录制链路较新、边缘情况多，出现"合并后杂音/段落缺失"
   * 的风险明显高于久经使用的 opus 路径。因此：
   *   - 非 iOS：webm/opus 优先（opus 也是本项目降级链与测试覆盖最好的路径）
   *   - iOS：只能 mp4（Safari 不支持 webm 录制），保持原顺序
   */
  function mimeCandidates() {
    /* M4A 输出时必须把 mp4 放首位：安卓的 isTypeSupported 往往 webm 与 mp4
     * 同时为真，若沿用 webm 优先，选了 M4A 实际录成 WebM，
     * 成品扩展名与用户选择不符。 */
    if (state.format === 'm4a') {
      return [
        'audio/mp4;codecs=mp4a.40.2',
        'audio/mp4',
        'audio/webm;codecs=opus',
        'audio/webm'
      ];
    }
    if (isIOSDevice()) {
      return [
        'audio/mp4;codecs=mp4a.40.2',
        'audio/mp4',
        'audio/webm;codecs=opus',
        'audio/webm'
      ];
    }
    return [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4;codecs=mp4a.40.2',
      'audio/mp4',
      'audio/ogg;codecs=opus'
    ];
  }

  function pickMimeType() {
    if (typeof MediaRecorder === 'undefined') return null;
    var candidates = mimeCandidates();
    for (var i = 0; i < candidates.length; i++) {
      if (MediaRecorder.isTypeSupported(candidates[i])) return candidates[i];
    }
    return '';
  }

  async function toggleRecord() {
    if (state.recordPending) return; // 权限弹窗等待期连点不再产生并发 MediaRecorder / 流
    if (state.mediaRecorder && state.mediaRecorder.state === 'recording') {
      state.mediaRecorder.stop();
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setStatus('当前浏览器不支持录音（需要 HTTPS 或 localhost 环境）', true);
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      setStatus('当前浏览器不支持 MediaRecorder', true);
      return;
    }
    // 权限弹窗前预热（弹窗在手机上要好几秒）
    warmAudioPipeline();
    state.recordPending = true;
    var stream = null;
    try {
      setStatus('正在请求麦克风权限…');
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // 权限等待期间用户可能已清空/离开：仍继续正常启动，但先把 pending 复位
      state.recordPending = false;
      var mimeType = pickMimeType();
      state.recordChunks = [];
      /* 显式指定码率：不同内核对 MediaRecorder 默认音频码率的处理差异很大，
       * 安卓上默认值可能低到 32–64kbps，opus/AAC 在低码率下会出现明显的
       * "沙沙/电流"类编码伪影。128kbps 语音足够且不增加多少体积；
       * 个别设备不接受该选项时退回不带参数构造，不影响可用性。 */
      try {
        state.mediaRecorder = new MediaRecorder(stream, {
          mimeType: mimeType || undefined,
          audioBitsPerSecond: 128000
        });
      } catch (e) {
        state.mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType: mimeType } : undefined);
      }
      state.mediaRecorder.ondataavailable = function (e) {
        if (e.data && e.data.size > 0) state.recordChunks.push(e.data);
      };
      state.mediaRecorder.onstop = onRecordStop;
      state.mediaRecorder.start(1000);
      state.recordStart = Date.now();
      $('btnRecord').textContent = '停止录音';
      $('btnRecord').classList.add('recording');
      $('recordDot').hidden = false;
      $('recordTime').textContent = '0:00';
      $('recIndicator').classList.add('is-recording');
      state.recordTimer = setInterval(function () {
        $('recordTime').textContent = fmtTime((Date.now() - state.recordStart) / 1000);
      }, 250);
      setStatus('录音中…（格式：' + (mimeType || '浏览器默认') + '）');
    } catch (err) {
      // 权限已授予但后续步骤失败时必须关掉麦克风，否则轨道一直占用（指示灯常亮）
      if (stream && stream.getTracks) {
        stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) { /* 忽略 */ } });
      }
      console.error(err);
      var msg = err && err.name === 'NotAllowedError'
        ? '麦克风权限被拒绝，请在浏览器设置中允许后重试'
        : '无法启动录音：' + (err && err.message ? err.message : err);
      setStatus(msg, true);
    } finally {
      state.recordPending = false;
    }
  }

  async function onRecordStop() {
    clearInterval(state.recordTimer);
    state.recordPending = false;
    $('btnRecord').textContent = '开始录音';
    $('btnRecord').classList.remove('recording');
    $('recordDot').hidden = true;
    $('recIndicator').classList.remove('is-recording');
    $('recordTime').textContent = '';
    var mr = state.mediaRecorder;
    state.mediaRecorder = null;
    if (mr && mr.stream) {
      mr.stream.getTracks().forEach(function (t) { t.stop(); });
    }
    if (!state.recordChunks.length) {
      setStatus('录音为空，已取消');
      return;
    }
    var blob = new Blob(state.recordChunks, { type: state.recordChunks[0].type || 'audio/webm' });
    // 录制实际时长（秒）：用于和"解码出来的时长"比对，识别坏容器/坏编码器产出的残文件
    var recordedSec = state.recordStart ? (Date.now() - state.recordStart) / 1000 : 0;
    state.recordStart = 0;
    setStatus('录音结束（' + fmtSize(blob.size) + '），已加入列表，正在读取…');
    enqueueFiles(
      [new File([blob], '录音 ' + nowStamp() + '.' + guessExt(blob.type), { type: blob.type })],
      [recordedSec]
    );
  }

  function guessExt(mime) {
    if (/mp4|m4a|aac/i.test(mime)) return 'm4a';
    if (/ogg/i.test(mime)) return 'ogg';
    if (/webm/i.test(mime)) return 'webm';
    return 'audio';
  }

  /* ---------------- 合并与导出 ---------------- */
  function canceledError() {
    var e = new Error('已取消');
    e.code = 'CANCELED';
    return e;
  }

  /* ---------------- 流式合并（V0.3.0） ----------------
   * 长音频合并的内存瓶颈是"整体物化"：旧流程先为每段建全量 conform 拷贝，
   * 再建全量输出 PCM，最后整体编码——两个 40 分钟立体声文件峰值可超 4GB
   * （用户实测），iOS 直接杀页面重载。新流程：
   *   1. 分块转换（AudioCore.createSegmentConverter，块边界无接缝）；
   *   2. 输出直接写文件——优先 OPFS（Origin Private File System）落盘，
   *      不可用时回落内存块拼接；
   *   3. 每段消费完立即释放其解码数据（保留 blob，重试时自动重新解码）；
   *   4. M4A 改用 AudioBuffer 顺序调度进 MediaRecorder，不再整体拷贝。
   * ----------------------------------------------------------- */

  var OPFS_PREFIX = 'audio-merge-';
  var MERGE_CHUNK_FRAMES = 32768; // 输出帧/块（48kHz 约 0.68s）

  /**
   * 打开 OPFS 写通道（流式输出的落盘位置）。
   * 优先 createSyncAccessHandle（Chrome/Edge 108+），回落 createWritable；
   * 均不可用（旧 Safari 等）返回 null，调用方回落内存拼接。
   */
  async function openMergeSink(ext) {
    if (NO_SINK) return null; // 诊断开关：强制走内存拼接，用于区分"落盘坏"与"解码坏"
    if (!navigator.storage || typeof navigator.storage.getDirectory !== 'function') return null;
    var name = OPFS_PREFIX + nowStamp() + '.' + ext;
    try {
      var dir = await navigator.storage.getDirectory();
      var handle = await dir.getFileHandle(name, { create: true });
      // 取消/失败时除了关闭写句柄，还必须删掉这个半成品文件：OPFS 没有 GC，
      // 旧实现只 close/abort，长音频取消一次就会在磁盘上永久留下几十至几百 MB。
      var removeFile = async function () {
        try { await dir.removeEntry(name); } catch (e) { /* 可能已被清理 */ }
      };
      if (typeof handle.createSyncAccessHandle === 'function') {
        var access = await handle.createSyncAccessHandle();
        access.truncate(0);
        var writePos = 0;
        return {
          opfs: true,
          kind: 'sync-handle',
          name: name,
          /**
           * 必须处理「部分写入」。
           * FileSystemSyncAccessHandle.write() 允许只写一部分并返回实际写入的字节数，
           * 旧实现直接丢弃返回值：一旦某次只写了几 KB，后续数据会整体前移，
           * WAV 的采样就此错位——听感是「严重杂音 + 段落静音/缺失」，而且文件长度
           * 还会小于头部声明。桌面端每次都能整块写完，所以这个缺陷只在存储更慢、
           * 实现有差异的安卓上暴露。现在按显式偏移循环写完，并把指针自己记牢。
           */
          write: function (bytes) {
            var off = 0;
            while (off < bytes.byteLength) {
              var chunk = off ? bytes.subarray(off) : bytes;
              var n = access.write(chunk, { at: writePos + off });
              if (!n || n <= 0) throw new Error('OPFS 写入被拒绝（返回 ' + n + '）');
              off += n;
            }
            writePos += bytes.byteLength;
            return Promise.resolve();
          },
          bytes: function () { return writePos; },
          finish: async function () {
            try { access.flush(); } catch (e) { /* 忽略 */ }
            access.close();
            return await handle.getFile(); // OPFS File：磁盘支撑的 Blob，不占内存
          },
          abort: async function () {
            try { access.close(); } catch (e) { /* 忽略 */ }
            await removeFile();
          }
        };
      }
      if (typeof handle.createWritable === 'function') {
        var writable = await handle.createWritable();
        var written2 = 0;
        return {
          opfs: true,
          kind: 'writable',
          name: name,
          write: async function (bytes) {
            await writable.write(bytes);
            written2 += bytes.byteLength;
          },
          bytes: function () { return written2; },
          finish: async function () {
            await writable.close();
            return await handle.getFile();
          },
          abort: async function () {
            try { await writable.abort(); } catch (e) { /* 忽略 */ }
            await removeFile();
          }
        };
      }
      await removeFile(); // 句柄能力都不可用：清掉刚创建的空文件
      return null;
    } catch (e) {
      return null;
    }
  }

  /** 清理历史合并留下的 OPFS 文件（保留当前结果文件，防止无限增长） */
  async function cleanOldOpfsFiles(keepName) {
    if (!navigator.storage || typeof navigator.storage.getDirectory !== 'function') return;
    try {
      var dir = await navigator.storage.getDirectory();
      if (typeof dir.entries !== 'function') return;
      // 手动迭代（不用 for-await）：把语法基线压在 ES2017，
      // 兼容 Chromium 55–62 一类旧内核的厂商浏览器
      var names = [];
      var it = dir.entries();
      var step = await it.next();
      while (!step.done) {
        var name = String(step.value[0]);
        if (name.indexOf(OPFS_PREFIX) === 0 && name !== keepName) names.push(name);
        step = await it.next();
      }
      for (var i = 0; i < names.length; i++) {
        try { await dir.removeEntry(names[i]); } catch (e) { /* 忽略 */ }
      }
    } catch (e) { /* 迭代不可用（旧浏览器）则跳过清理 */ }
  }

  /** 释放已消费片段的解码数据（保留 blob 与元数据；重试时自动重新解码） */
  function releaseSegmentPcm(seg) {
    seg.pcm = null;
    seg.audioBuffer = null;
    seg.released = true;
  }

  /** 合并前确保所有片段都有解码数据（被释放过的重新解码） */
  async function ensureAllDecoded(token) {
    var pending = state.segments.filter(function (s) { return s.released && !s.failed; });
    /* 同源去重：整体复制出来的副本与原件共用同一个 blob。若逐个解码，
     * ×10 之后会把同一文件解 10 遍——内存与耗时都成倍放大，移动端极易被系统杀掉。
     * 这里按 blob 记录已解出的 PCM，同源片段直接共享引用。 */
    var pcmByBlob = new Map();
    state.segments.forEach(function (s) {
      if (s.pcm && s.blob) pcmByBlob.set(s.blob, s.pcm);
    });
    for (var i = 0; i < pending.length; i++) {
      // 取消发生在重解码队列中时立即停止，不再把剩余片段全量解一遍（大文件尤其明显）
      if (token !== state.mergeToken) throw canceledError();
      var seg = pending[i];
      var shared = seg.blob ? pcmByBlob.get(seg.blob) : null;
      if (shared) {
        seg.pcm = shared;
        seg.released = false;
        seg.decoding = false;
        continue;
      }
      seg.released = false;
      seg.decoding = true;
      renderList(true);
      setStatus('正在准备合成：读取「' + seg.name + '」…');
      await decodeSegment(seg);
      if (seg.failed) break; // 失败即停：后续同源副本不必重复解码同一个坏文件
      if (token !== state.mergeToken) throw canceledError(); // 取消后立即停止后续解码
      if (seg.pcm && seg.blob) pcmByBlob.set(seg.blob, seg.pcm);
    }
    renderList(true);
  }

  /** 合并内存估算（字节）：输入解码数据 + 输出文件（输出与 planMerge 同口径，含间隔） */
  function estimateMergeBytes() {
    var inputs = 0;
    // 整体复制出的副本共享同一份 PCM / 同一个源文件，按对象与 blob 双重去重后
    // 只计一次；否则 ×10 会把输入内存估成实际值的 10 倍，误触内存告警。
    var countedPcm = new Set();
    var countedBlob = new Set();
    state.segments.forEach(function (s) {
      var eff = segEffectiveDuration(s);
      if (s.pcm) {
        if (countedPcm.has(s.pcm)) return;
        countedPcm.add(s.pcm);
        if (s.blob) countedBlob.add(s.blob);
        inputs += s.pcm.channels[0].length * s.pcm.channels.length * 4;
      } else if (s.blob && countedBlob.has(s.blob)) {
        return; // 同源片段合并前只解码一次，内存只占一份
      } else {
        if (s.blob) countedBlob.add(s.blob);
        inputs += eff * (s.sampleRate || 44100) * (s.channels || 1) * 4;
      }
    });
    var out = 0;
    var info = buildEstimatedPlan();
    if (info) out = estimateExportBytes(info).bytes;
    return { inputs: inputs, out: out, total: inputs + out };
  }

  /**
   * 流式合并（WAV/MP3）：逐段分块转换并写出。
   * @param {number} token 取消令牌
   * @param {Object|null} sink openMergeSink 的返回值（null = 内存拼接回落）
   */
  async function streamMerge(token, sink) {
    var segs = state.segments;
    var gapSec = parseFloat($('gapRange').value) || 0;
    var parts = []; // 回落模式的内存块
    function write(bytes) {
      if (sink) return sink.write(bytes);
      parts.push(bytes);
      // 每 32 块折叠成一个子 Blob：让浏览器把数据挪出 JS 堆（iOS 内存更友好），
      // 否则长 WAV 会在 JS 堆里堆到最后一次性成 Blob
      if (parts.length >= 32) parts = [new Blob(parts)];
      return Promise.resolve();
    }

    try {
      /* 所有依赖 seg.pcm 的初始化都必须在 try 内：任一片段在合并开始后被
       * 置空（删除/释放/异常），错误都要走 catch 里的 sink.abort() 清理。 */
      var targetRate = AudioCore.pickTargetRate(segs.map(function (s) { return s.pcm.sampleRate; }));
      // 剪切范围（秒 → 源帧）随片段传入：核心层按源区间零拷贝读取，不生成裁剪副本
      var plan = AudioCore.planMerge(
        segs.map(function (s) {
          var t = segTrimFrames(s);
          return { name: s.name, pcm: s.pcm, trimStart: t.start, trimEnd: t.end };
        }),
        { targetSampleRate: targetRate, targetChannels: mergeTargetChannels(), gapSec: gapSec, fadeMs: 8 }
      );

      /* 归一化：**逐段**算增益。
       * 旧实现取全列表峰值算一个增益，只保证整体不削波，
       * 一段 0.8、一段 0.1 时成品仍是 8 倍音量差——与「统一各片段音量」不符。 */
      var gainByIndex = {};
      if ($('normalizeChk').checked) {
        plan.parts.forEach(function (p) {
          gainByIndex[p.index] = AudioCore.segmentGain(AudioCore.segmentPeakAfterFade(
            segs[p.index].pcm, plan.targetSampleRate, plan.targetChannels, 8,
            p.trimStart, p.trimEnd
          ));
        });
      }

      // WAV：头部先行（总帧数已由 planMerge 算出，无需回头补写）
      if (state.format === 'wav') {
        await write(AudioCore.buildWavHeader(
          plan.totalFrames, plan.targetSampleRate, plan.targetChannels, 16
        ));
      }
      var enc = null;
      if (state.format === 'mp3') {
        enc = new window.lamejs.Mp3Encoder(plan.targetChannels, plan.targetSampleRate, state.bitrate);
      }

      // 复用缓冲：Int16 每声道一块；WAV 另有一块交织字节缓冲（仅作 scratch，不直接写出）
      var int16Chs = [];
      for (var c = 0; c < plan.targetChannels; c++) int16Chs.push(new Int16Array(MERGE_CHUNK_FRAMES));
      var wavScratch = null;
      if (state.format === 'wav') {
        wavScratch = new Uint8Array(MERGE_CHUNK_FRAMES * plan.targetChannels * 2);
      }

      function writeWindow(frames) {
        if (state.format === 'wav') {
          // 核心层负责交织并返回独立拷贝；直接 write(scratch.subarray()) 会让所有
          // 数据块指向同一块内存，最终整段音频反复重复同一小段
          return write(AudioCore.interleaveInt16WavChunk(
            int16Chs, plan.targetChannels, frames, wavScratch
          ));
        }
        var left = int16Chs[0].subarray(0, frames);
        var right = plan.targetChannels > 1 ? int16Chs[1].subarray(0, frames) : null;
        var buf = right ? enc.encodeBuffer(left, right) : enc.encodeBuffer(left);
        if (buf && buf.length > 0) {
          return write(new Uint8Array(buf.buffer, buf.byteOffset, buf.length));
        }
        return Promise.resolve();
      }

      function writeSilence(frames) {
        var done = 0;
        function step() {
          if (done >= frames) return Promise.resolve();
          var n = Math.min(MERGE_CHUNK_FRAMES, frames - done);
          if (state.format === 'wav') {
            var p = write(new Uint8Array(n * plan.targetChannels * 2));
            done += n;
            return p.then(step);
          }
          for (var c = 0; c < plan.targetChannels; c++) int16Chs[c].fill(0, 0, n);
          var q = writeWindow(n);
          done += n;
          return q.then(step);
        }
        return step();
      }

      var writtenFrames = 0;
      var yieldCount = 0;
      for (var pi = 0; pi < plan.parts.length; pi++) {
        var part = plan.parts[pi];
        var seg = segs[part.index];
        var conv = AudioCore.createSegmentConverter(seg.pcm, {
          targetRate: plan.targetSampleRate,
          targetChannels: plan.targetChannels,
          gain: gainByIndex[part.index] || 1,
          fadeMs: 8,
          srcStart: part.trimStart,
          srcEnd: part.trimEnd,
          int16: true
        });
        var done = 0;
        while (done < part.outFrames) {
          if (token !== state.mergeToken) throw canceledError();
          var end = Math.min(done + MERGE_CHUNK_FRAMES, part.outFrames);
          conv.convert(done, end, int16Chs);
          await writeWindow(end - done);
          writtenFrames += end - done;
          done = end;
          setProgress(writtenFrames / plan.totalFrames,
            '正在合成');
          // 每 8 块让出一次主线程（约 5 秒音频/次）：进度足够流畅，
          // 又不会为长文件积累出几十秒的纯等待
          if ((++yieldCount & 7) === 0) await nextFrame();
        }
        if (plan.gapFrames > 0 && pi < plan.parts.length - 1) {
          await writeSilence(plan.gapFrames);
          writtenFrames += plan.gapFrames;
        }
        // 该段已消费：释放解码数据（保留 blob；重试时 ensureAllDecoded 重建）
        releaseSegmentPcm(seg);
        setStatus('已处理 ' + (pi + 1) + '/' + plan.parts.length +
          ' 段（' + seg.name + '）');
      }

      if (state.format === 'mp3') {
        var flushBuf = enc.flush();
        if (flushBuf && flushBuf.length > 0) {
          await write(new Uint8Array(flushBuf.buffer, flushBuf.byteOffset, flushBuf.length));
        }
      }
      setProgress(1);

      var blob;
      if (sink) {
        blob = await sink.finish();
      } else {
        blob = new Blob(parts, { type: state.format === 'mp3' ? 'audio/mpeg' : 'audio/wav' });
      }
      if (DIAG) {
        var headerInfo = null;
        try {
          var headBytes = new Uint8Array(await blob.slice(0, 44).arrayBuffer());
          var dv = new DataView(headBytes.buffer);
          headerInfo = 'ch=' + dv.getUint16(22, true) +
            ' rate=' + dv.getUint32(24, true) +
            ' bits=' + dv.getUint16(34, true) +
            ' dataSize=' + dv.getUint32(40, true) +
            ' / 实际 data=' + (blob.size - 44);
        } catch (e) {
          headerInfo = '读取失败：' + (e && e.message ? e.message : e);
        }
        diagMerge({
          rate: plan.targetSampleRate,
          ch: plan.targetChannels,
          sink: sink ? (sink.kind || 'opfs') : 'memory',
          normalize: $('normalizeChk').checked,
          gain: gainSummary(gainByIndex),
          gap: gapSec,
          totalFrames: plan.totalFrames,
          writtenFrames: writtenFrames,
          sinkBytes: (sink && sink.bytes) ? sink.bytes() : null,
          blobSize: blob.size,
          header: headerInfo
        });
      }
      return {
        blob: blob,
        sampleRate: plan.targetSampleRate,
        durationSec: plan.totalFrames / plan.targetSampleRate
      };
    } catch (e) {
      if (sink) sink.abort();
      throw e;
    }
  }

  /**
   * M4A(AAC) 实时编码：把各段 AudioBuffer 顺序调度进 MediaRecorder，
   * 不生成合并后的整体 PCM（旧实现整体拷贝一遍，长音频内存翻倍）。
   * 归一化/淡变经 GainNode 自动化实现；采样率不一致时仅对该段做一次
   * 瞬时重采样拷贝（声道交由 WebAudio 上混规则处理）。
   */
  function encodeM4AScheduled(segs, targetRate, gapSec, gains, fadeSec, token, onProgress) {
    return new Promise(function (resolve, reject) {
      var ctx = state.audioCtx;
      var dest = ctx.createMediaStreamDestination();
      var mime = pickMimeType() || '';
      var rec;
      try {
        rec = new MediaRecorder(dest.stream, mime ? { mimeType: mime } : undefined);
      } catch (e) { reject(e); return; }
      state.m4aRecorder = rec;
      var chunks = [];
      rec.ondataavailable = function (e) {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };
      var sources = [];
      var t = ctx.currentTime + 0.2;
      var t0 = t;

      function segmentBuffer(seg) {
        // 剪切范围：优先用浏览器原生 slice（AudioBuffer 路径，零 WASM 依赖）
        var trim = segTrimFrames(seg);
        if (seg.audioBuffer && seg.audioBuffer.sampleRate === targetRate) {
          if (trim.start === 0 && trim.end === seg.audioBuffer.length) return seg.audioBuffer;
          return seg.audioBuffer.slice(
            trim.start / seg.audioBuffer.sampleRate,
            trim.end / seg.audioBuffer.sampleRate
          );
        }
        var src = seg.pcm;
        var conv = AudioCore.createSegmentConverter(src, {
          targetRate: targetRate,
          targetChannels: src.channels.length, // 声道不变，单声道由 WebAudio 上混
          fadeMs: 0,
          srcStart: trim.start,
          srcEnd: trim.end,
          int16: false
        });
        var buf = ctx.createBuffer(src.channels.length, conv.outFrames, targetRate);
        var views = [];
        for (var c = 0; c < src.channels.length; c++) views.push(buf.getChannelData(c));
        conv.convert(0, conv.outFrames, views);
        return buf;
      }

      segs.forEach(function (seg, segIndex) {
        if (!seg.pcm) return;
        var buf = segmentBuffer(seg);
        /* buf 已就绪：要么零拷贝复用 seg.audioBuffer，要么从 seg.pcm 转换出独立
         * AudioBuffer。此刻 src.buffer 一旦接住它，WebAudio 内部就持有这份数据，
         * 与 WAV/MP3 的 streamMerge 一致——该段调度完立即释放解码数据，
         * 不必等整场实时编码结束（多段长音频时这是主要内存峰值来源）。 */
        releaseSegmentPcm(seg);
        var dur = buf.duration;
        var src = ctx.createBufferSource();
        src.buffer = buf;
        var segGain = (gains && typeof gains[segIndex] === 'number') ? gains[segIndex] : 1;
        var g = ctx.createGain();
        if (dur > fadeSec * 2) {
          g.gain.setValueAtTime(0, t);
          g.gain.linearRampToValueAtTime(segGain, t + fadeSec);
          g.gain.setValueAtTime(segGain, t + dur - fadeSec);
          g.gain.linearRampToValueAtTime(0, t + dur);
        } else {
          g.gain.value = segGain;
        }
        src.connect(g);
        g.connect(dest);
        src.start(t);
        src.stop(t + dur);
        sources.push(src);
        // 只在段间插间隔：WAV/MP3 的 planMerge 也是 gapFrames*(parts-1)，
        // 旧实现对最后一段也加 gapSec，导致成品多录一段静音、显示时长少报。
        t += dur + (segIndex < segs.length - 1 ? gapSec : 0);
      });
      var endTime = t;

      var stopped = false;
      function stopNow() {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
        try { if (rec.state !== 'inactive') rec.stop(); } catch (e) { /* 忽略 */ }
      }
      rec.onerror = function (e) {
        stopNow();
        state.m4aRecorder = null;
        var err = (e && e.error && e.error.message) || '录制编码失败';
        reject(new Error('M4A ' + err + '，请改用 WAV 或 MP3'));
      };
      rec.start(1000);
      /* 进度双时钟：ctx.currentTime 在后台/锁屏挂起时会停走，若只靠它，
       * p 永远到不了 1、recorder 不停止，合并挂起只能手动取消。
       * 加一个 Date.now 墙钟兜底：音频时长 + 2 倍余量后强制收尾。 */
      var wallStart = Date.now();
      var wallLimit = Math.max(4000, (endTime - t0) * 1000 * 2 + 4000);
      var timer = setInterval(function () {
        // 实时编码与音频等长，取消必须立刻生效，不能等 endTime 到了才检查
        if (token !== state.mergeToken) { stopNow(); return; }
        var audioP = (ctx.currentTime - t0) / Math.max(0.001, endTime - t0);
        var wallP = (Date.now() - wallStart) / wallLimit;
        var p = Math.min(1, Math.max(0, Math.max(audioP, wallP)));
        onProgress(p);
        if (p >= 1) stopNow();
      }, 250);

      rec.onstop = function () {
        clearInterval(timer);
        state.m4aRecorder = null;
        sources.forEach(function (s) { try { s.stop(); } catch (e) { /* 忽略 */ } });
        if (token !== state.mergeToken) {
          reject(canceledError());
          return;
        }
        // 空 chunks 也必须判失败：旧实现会 resolve 一个 0 字节 Blob 并报「合并完成」
        if (!chunks.length) {
          reject(new Error('M4A 编码未产出数据（可能是媒体权限或编码器异常），请改用 WAV 或 MP3'));
          return;
        }
        var type = (chunks[0] && chunks[0].type) || mime || 'audio/mp4';
        resolve({
          blob: new Blob(chunks, { type: type }),
          ext: /webm|ogg/i.test(type) ? 'webm' : 'm4a',
          mime: type
        });
      };
    });
  }

  async function doMerge() {
    var segs = state.segments;
    if (!segs.length) {
      setStatus('请先导入或录制音频', true);
      return;
    }
    if (decodingCount() > 0 || segs.some(function (s) { return s.failed; })) {
      setStatus('请等待音频读取完成，或删除无法读取的片段', true);
      return;
    }
    if (state.format === 'mp3' && !(window.lamejs && window.lamejs.Mp3Encoder)) {
      setStatus('MP3 编码器未加载，请刷新页面重试', true);
      return;
    }
    if (state.format === 'm4a' && !state.m4aSupported) {
      setStatus('当前浏览器不支持 M4A 输出，请选择 WAV 或 MP3', true);
      return;
    }

    var token = ++state.mergeToken;
    hideResult(); // 旧结果与新合并无关，先清掉（同时释放其 blob URL）
    setBusy(true);
    setStatus('正在准备合成…');
    showProgress(0);

    try {
      // 被释放过的片段重新解码（流式合并会逐段释放输入控制内存峰值）
      if (segs.some(function (s) { return s.released; })) {
        await ensureAllDecoded(token);
        if (token !== state.mergeToken) throw canceledError();
        if (decodingCount() > 0 || segs.some(function (s) { return s.failed; })) {
          throw new Error('请等待音频读取完成，或删除无法读取的片段');
        }
      }

      if (state.format === 'm4a') {
        // M4A 不产生 OPFS 文件：顺手清掉上次 WAV/MP3 合并留下的孤儿（hideResult 已丢弃该结果）
        await cleanOldOpfsFiles(null);
        // M4A：AudioBuffer 顺序调度 + MediaRecorder 实时捕获
        setStatus('M4A 实时编码中：耗时与音频等长，请保持页面在前台…');
        await getCtx();
        if (token !== state.mergeToken) throw canceledError();
        await nextFrame();
        if (token !== state.mergeToken) throw canceledError();
        var mTarget = AudioCore.pickTargetRate(segs.map(function (s) { return s.pcm.sampleRate; }));
        var mGap = parseFloat($('gapRange').value) || 0;
        var mGains = [];
        if ($('normalizeChk').checked) {
          for (var mi = 0; mi < segs.length; mi++) {
            // 峰值扫描是同步长任务；每 4 段让出一次，让「取消」在准备阶段就能生效
            if (token !== state.mergeToken) throw canceledError();
            if (mi > 0 && mi % 4 === 0) await nextFrame();
            var ms = segs[mi];
            // 与 WAV/MP3 路径一致：只统计剪切后区间，且按段独立计算
            var t = segTrimFrames(ms);
            mGains[mi] = AudioCore.segmentGain(AudioCore.segmentPeakAfterFade(
              ms.pcm, mTarget, 2, 8, t.start, t.end
            ));
          }
        }
        var r = await encodeM4AScheduled(segs, mTarget, mGap, mGains, 0.008, token, function (p) {
          setProgress(p, '正在合成');
        });
        if (token !== state.mergeToken) throw canceledError();
        var mDur = segs.reduce(function (a, s) { return a + segEffectiveDuration(s); }, 0) +
          mGap * (segs.length - 1);
        finishResult(r.blob, r.ext, r.mime, {
          sampleRate: mTarget, durationSec: mDur, bitrate: 0
        });
        renderDiag();
        return;
      }

      // WAV/MP3：流式合并（分块转换 + 落盘/内存回落 + 逐段释放输入）
      var sink = await openMergeSink(state.format);
      if (sink) await cleanOldOpfsFiles(sink.name);
      var est = estimateMergeBytes();
      if (!sink && est.total > 1200 * 1024 * 1024) {
        // 无流式落盘且估算内存危险：明确警告，让用户选择，而不是 silent crash
        var proceed = window.confirm(
          '本次合成预计需要约 ' + fmtSize(est.total) + ' 内存，且当前浏览器不支持流式落盘（OPFS）。' +
          '继续可能因内存不足导致页面重载。\n\n建议：分段合成、改用 MP3 输出，或换用支持 OPFS 的浏览器（Chrome/Edge）。\n\n仍要继续吗？'
        );
        if (!proceed) {
          if (sink) await sink.abort(); // 同上：关闭写句柄，避免孤儿文件与句柄滞留
          setStatus('已取消合成（内存估算超限）');
          return;
        }
        if (token !== state.mergeToken) throw canceledError();
      } else if (sink && est.inputs > 2000 * 1024 * 1024) {
        setStatus('输入音频很大（约 ' + fmtSize(est.inputs) +
          '），结果将直接写入本地存储，内存压力已尽量降低…');
      }
      var result = await streamMerge(token, sink);
      if (token !== state.mergeToken) throw canceledError();
      finishResult(result.blob, state.format,
        state.format === 'mp3' ? 'audio/mpeg' : 'audio/wav', {
          sampleRate: result.sampleRate,
          durationSec: result.durationSec,
          bitrate: state.format === 'mp3' ? state.bitrate : 0
        });
      renderDiag();
    } catch (err) {
      if (err && err.code === 'CANCELED') {
        setStatus('已取消合成');
      } else {
        console.error(err);
        setStatus('合成失败：' + (err && err.message ? err.message : err), true);
      }
    } finally {
      hideProgress();
      setBusy(false);
    }
  }

  /** 是否 iOS / iPadOS（含桌面模式） */
  function isIOSDevice() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  /** 是否 Android（含平板与 Android WebView） */
  function isAndroidDevice() {
    return isAndroid();
  }

  /**
   * 结果的 object URL 按需创建（V0.3.4）。
   * iOS 上在"合并成功"瞬间创建大 Blob 的 URL 并让 audio 加载，会叠加内存峰值，
   * 触发 WKWebView 内存上限 → 页面被系统重载（表现为"自动刷新"、分享按钮不出现）。
   */
  function ensureResultUrl() {
    if (!state.mergedBlob) return null;
    if (!state.mergedUrl) state.mergedUrl = URL.createObjectURL(state.mergedBlob);
    return state.mergedUrl;
  }

  function playResult() {
    var player = $('resultAudio');
    var url = ensureResultUrl();
    if (!url) return;
    if (player.getAttribute('src') !== url) player.src = url;
    player.hidden = false;
    var p = player.play();
    if (p && typeof p.catch === 'function') {
      p.catch(function (err) {
        setStatus('播放失败：' + (err && err.message ? err.message : err), true);
      });
    }
  }

  function finishResult(blob, ext, mime, meta) {
    if (state.mergedUrl) URL.revokeObjectURL(state.mergedUrl);
    state.mergedBlob = blob;
    state.mergedUrl = null; // 延迟创建：只在用户点「试听」/「分享」时生成
    state.mergedExt = ext;
    state.resultSaved = false; // 新结果尚未保存/分享，离开页面前应提醒
    resultClearedUntil = 0;
    var player = $('resultAudio');
    try { player.pause(); } catch (e) { /* 忽略 */ }
    player.removeAttribute('src');
    player.hidden = true;
    // 重命名输入框：每次合并完成复位为当日日期（不带 merge 等字样）
    $('resultName').value = todayDate();
    $('resultNameExt').textContent = '.' + ext;
    $('nameHint').textContent = '默认使用当天日期命名，可自行修改。文件扩展名会自动添加。';
    $('resultBox').hidden = false;
    /* Android 上原生分享面板会把音频当「歌曲」弹出播放器，且无法把文件直接
     * 分享到微信；隐藏「分享」按钮，只保留「保存到设备」。iOS/桌面仍显示分享。 */
    $('btnShare').hidden = isAndroidDevice();
    $('downloadHint').hidden = isIOSDevice();  // iOS 走保存链接，文案由 saveHint 给出
    // 新结果生成后，上一轮的保存链接已失效（服务端文件仍是旧的，blob URL 指向旧结果）
    $('saveLink').hidden = true;
    $('saveHint').textContent = '';
    $('btnSaveFile').hidden = false;   // 复位：iOS 兜底时可能被临时隐藏过
    $('saveBox').hidden = !state.serverReady;
    var big = blob.size > 60 * 1024 * 1024;
    var wavLarge = ext === 'wav' && blob.size > WAV_LARGE_BYTES;
    $('resultMeta').textContent = '时长 ' + fmtTime(meta.durationSec) +
      ' · 大小 ' + fmtSize(blob.size) + ' · ' + ext.toUpperCase() +
      (wavLarge ? ' · 文件较大，发微信建议改用 MP3' : '');
    updateStepStates();
    $('coach').textContent = '合成完成，可以试听或保存';
    setStatus('合成完成，请试听并确认结果' +
      (big ? '（文件较大，点击「试听」时才开始加载，避免 iOS 因内存不足刷新页面）' : ''));
  }

  /**
   * 保存到「文件」App：借用服务端直链 + Content-Disposition（iOS 唯一稳定通道）。
   *
   * iOS 上的三条前端路径都不理想：
   *   - `a[download]` + blob URL：iOS 各版本行为反复，时好时坏；
   *   - `window.open(blobURL)`：交给系统播放器打开，而播放器没有保存入口；
   *   - `navigator.share({files})`：可用，但要把整包读进内存，大文件容易触发页面重载。
   * 所以在电脑上跑 `node tools/serve.js`（局域网）后，把结果 POST 上去换一个
   * 普通链接：用户点链接 → 浏览器下载管理器接管 → 存到「文件」App。
   *
   * 接口一律用相对路径（'api/...'），以适配子目录部署（如 GitHub Pages 的 /audio-merge-lab/）。
   */
  /**
   * 服务可用状态统一管理：探测失败、服务关闭、上传失败都要复位，
   * 否则「分享/下载」会被永久锁死在上传通道上，用户刷新才可能恢复（F2）。
   */
  function setServerReady(ok) {
    state.serverReady = !!ok;
    if ($('resultBox').hidden || !state.mergedBlob) {
      $('saveBox').hidden = true;
    } else {
      $('saveBox').hidden = !state.serverReady;
    }
  }

  /** 探测局域网下载服务，返回 Promise<boolean>；带 3 秒超时，老内核自动退化 */
  function probeDownloadServer() {
    if (typeof fetch !== 'function') { setServerReady(false); return Promise.resolve(false); }
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = null;
    var opts = { cache: 'no-store' };
    if (ctrl) {
      opts.signal = ctrl.signal;
      timer = setTimeout(function () { try { ctrl.abort(); } catch (e) { /* 忽略 */ } }, 3000);
    }
    return fetch('api/health', opts)
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (info) {
        // 线上静态托管没有该接口（404 或返回 HTML），解析失败即视为不可用
        setServerReady(!!(info && info.ok && info.upload));
        return state.serverReady;
      })
      .catch(function () { setServerReady(false); return false; })
      .then(function (ok) {
        if (timer) clearTimeout(timer);
        return ok;
      });
  }

  /**
   * 上传到局域网下载服务。返回 Promise<boolean>：false 表示应走本机降级通道。
   * 双入口（「分享/下载」与「生成保存链接」）共用一把锁，XHR 有超时与取消能力。
   */
  function uploadForDownload() {
    if (uploadState.busy) return Promise.resolve(false);
    var blob = state.mergedBlob; // 快照：await 期间结果被替换也不会展示旧链接
    if (!blob) { setStatus('还没有可保存的结果', true); return Promise.resolve(false); }
    var ext = state.mergedExt || 'wav';
    var mime = blob.type || 'audio/wav';
    var filename = resultFileName(ext);
    var btn = $('btnSaveFile');
    btn.disabled = true;
    uploadState.busy = true;
    showProgress(0, '上传');
    setStatus('正在生成保存链接…');

    return new Promise(function (resolve) {
      var settled = false;
      function finish(ok, msg) {
        if (settled) return;
        settled = true;
        if (uploadState.xhr) { try { uploadState.xhr.ontimeout = uploadState.xhr.onabort = null; } catch (e) { /* 忽略 */ } }
        uploadState.xhr = null;
        uploadState.busy = false;
        btn.disabled = false;
        hideProgress();
        if (msg && state.mergedBlob === blob) setStatus(msg, !ok);
        resolve(ok);
      }
      // 用 XHR 而非 fetch：只有 XHR 能拿到上传进度（大文件需要反馈）
      var xhr;
      try {
        xhr = new XMLHttpRequest();
        uploadState.xhr = xhr;
        xhr.open('POST', 'api/upload?name=' + encodeURIComponent(filename) + '&mime=' + encodeURIComponent(mime));
      } catch (eOpen) {
        // open 抛异常也必须释放上传锁，否则整个导出通道永久卡死
        setServerReady(false);
        finish(false, '无法发起上传：' + (eOpen && eOpen.message ? eOpen.message : eOpen));
        return;
      }
      // 大文件按体积放宽，但绝不允许无限等待（旧实现无 timeout，服务假死后永远卡住）
      xhr.timeout = Math.max(60000, Math.ceil(blob.size / (256 * 1024)) * 1000);
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable) setProgress(e.loaded / e.total, '上传');
      };
      xhr.onload = function () {
        var data = null;
        try { data = JSON.parse(xhr.responseText); } catch (e) { data = null; }
        if (xhr.status >= 200 && xhr.status < 300 && data && data.url) {
          if (state.mergedBlob === blob) {
            state.resultSaved = true; // 已生成可保存的直链，视为已完成导出交接
            showSaveLink(data.url, data.name || filename, data.size || blob.size);
          }
          finish(true);
        } else {
          setServerReady(false);
          finish(false, '生成保存链接失败：' + ((data && data.error) || ('HTTP ' + xhr.status)) +
            '。已切回本机保存，请再点一次「保存到设备」');
        }
      };
      function networkFail(msg) {
        setServerReady(false);
        finish(false, msg);
      }
      xhr.onerror = function () {
        networkFail('连不上下载服务：请确认电脑上运行着 node tools/serve.js，且手机与电脑在同一 Wi-Fi。' +
          '已切回本机保存，请再点一次「保存到设备」');
      };
      xhr.ontimeout = function () {
        networkFail('上传超时（下载服务无响应），已切回本机保存');
        try { xhr.abort(); } catch (e) { /* 忽略 */ }
      };
      xhr.onabort = function () { networkFail('上传已中断，已切回本机保存'); };
      try { xhr.send(blob); } catch (e) { networkFail('无法发起上传：' + (e && e.message ? e.message : e)); }
    });
  }

  function showSaveLink(url, name, size) {
    var link = $('saveLink');
    link.href = url;
    // 同源链接：非 iOS 平台由此拿到文件名；iOS 主要靠服务端的 Content-Disposition
    link.setAttribute('download', name);
    /* Android 上 target=_blank 会让浏览器新开标签页「打开」音频（跳到播放器），
     * 而不是按 download 保存。移除 target，强制在当前页按下载处理。 */
    if (isAndroidDevice()) link.removeAttribute('target');
    else link.setAttribute('target', '_blank');
    link.hidden = false;
    /* 没有本地下载服务时，这里的 url 是内存 blob URL（iOS 可靠长按「下载链接文件」，
     * 也可能被直接下载）。此时「生成保存链接」按钮无意义（点了必然失败），隐藏掉。 */
    $('btnSaveFile').hidden = !state.serverReady;
    $('saveBox').hidden = false;
    $('saveHint').textContent = '点击上方链接保存：' + name + '（' + fmtSize(size) + '）。' +
      'iOS 上保存完成后可在「文件」App 查看；若点击无反应，长按链接选择「下载链接文件」。';
    setStatus('保存链接已生成：' + name);
  }

  /** 用 <a download> 触发下载；返回值只代表"已挂接"，不保证浏览器真的下载 */
  function downloadViaAnchor(url, filename) {
    try {
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      /* 显式去掉 target：Android Chrome 遇到 target=_blank 的 blob/音频链接会
       * 新开标签页交给播放器，而不是按 download 保存。当前页点击才走下载管理器。 */
      a.removeAttribute('target');
      document.body.appendChild(a);
      a.click();
      a.remove();
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * 「保存到设备」专用通道：只走 <a download> / 浏览器下载管理器，
   * 绝不调用 navigator.share，也不 window.open(blobURL)。
   * 这样 Android 上会落到「下载」目录，用户可从文件管理器转发到微信，
   * 不会被系统分享面板当成音乐/歌曲打开某个播放器。
   */
  function downloadToDevice() {
    var src = state.mergedBlob;
    if (!src) { setStatus('还没有可保存的结果', true); return; }
    var url = ensureResultUrl();
    if (!url) return;
    var ext = state.mergedExt || 'wav';
    var filename = resultFileName(ext);
    var size = src.size || 0;
    var ok = downloadViaAnchor(url, filename);
    if (!ok) {
      setStatus('当前浏览器不支持保存，请改用系统浏览器（Chrome / Edge）打开本页', true);
      return;
    }
    state.resultSaved = true; // 已交给浏览器下载管理器，离开页面不再重复警告
    if (isIOSDevice()) {
      showSaveLink(url, filename, size);
      $('saveHint').textContent = 'iOS 上若未自动保存，长按上方链接 →「下载链接文件」，' +
        '完成后到「文件」App 的「下载」目录查看。';
    }
    setStatus('已开始保存：' + filename + '（' + fmtSize(size) + '）。');
  }

  async function shareOrDownload() {
    // 全程用快照：分享面板/上传可能挂起数秒，期间若结果被新合并覆盖或 hideResult()
    // 撤销了 object URL，旧实现会拿已失效的 URL 继续下载并报「成功」（F4）。
    var src = state.mergedBlob;
    if (!src) return;
    var url = ensureResultUrl();
    if (!url) return;
    var ext = state.mergedExt || 'wav';
    var mime = src.type || 'audio/wav';
    var filename = resultFileName(ext);
    var size = src.size || 0;
    var isIOS = isIOSDevice();

    // 1) 本地下载服务可用时优先：直链下载在 iOS 上最稳，且不必把整包读进内存。
    //    每次导出前重新探测（服务可能已关闭），失败则复位并继续走本机降级链。
    if (state.serverReady) {
      var alive = await probeDownloadServer();
      if (state.mergedBlob !== src) return;
      if (alive) {
        var uploaded = await uploadForDownload();
        if (state.mergedBlob !== src) return;
        if (uploaded) return;
        setStatus('保存链接服务不可用，已切换为本机保存方式…');
      }
    }

    /* 2) 系统分享：仅 iOS 使用。Android 上原生分享面板会把 audio/* 识别为
     *    「音乐/歌曲」，列出音乐播放器（用户反馈的"歌手"）而非文件保存目标；
     *    且部分 Android WebView 的 navigator.share 会退化成"用播放器打开"。
     *    因此 Android 直接走后面的 <a download>，把文件交给下载管理器，
     *    用户从「下载」目录手动转发到微信。
     *
     *    V0.4.1 及之前还有个"体积 > 80MB 就直接 window.open 交给播放器"的分支，
     *    同样会让 40 分钟 WAV 落到无保存入口的全屏播放器，已移除。
     *
     *    另外不要用 navigator.canShare 作为门槛：部分 Safari 版本对 audio/* 文件
     *    返回 false，但实际 share 可正常工作，用 try/catch 实测更准。
     */
    if (navigator.share && !isAndroidDevice()) {
      try {
        /* 始终用用户当前文件名重新包装：OPFS 落盘结果是 File，内部名是
         * audio-merge-<时间戳>；若直接复用该 File，重命名后的名称不会进入
         * 系统分享面板。用已有 Blob/File 作 part 构造新 File 仍是零拷贝引用，
         * 不经过 fetch(blobURL)，不会把整包再读进内存。 */
        var file = new File([src], filename, { type: mime });
        // 大文件时原生面板要先把数据交出去，可能等几秒；没有提示容易被当成卡死
        setStatus('正在打开系统分享面板…' + (size > 60 * 1024 * 1024 ? '（文件较大，需等待几秒）' : ''));
        await navigator.share({ files: [file], title: '合成音频', text: filename });
        if (state.mergedBlob !== src) return; // 分享期间结果已被替换：不覆盖新结果的状态
        state.resultSaved = true; // 系统分享面板已接手
        setStatus('已打开系统分享面板：选「存储到文件」即可保存到「文件」App');
        return;
      } catch (e) {
        if (state.mergedBlob !== src) return;
        if (e && e.name === 'AbortError') { setStatus('已取消分享'); return; }
        // 不支持 / 文件过大 / 权限被拒 → 继续降级，但不把错误直接抛给用户
      }
    }

    // 3) <a download>：iOS 13+ 对同源 blob URL 有效，失败时通常静默无反应
    if (state.mergedBlob !== src) return; // URL 可能已被 hideResult() revoke
    var anchorOk = downloadViaAnchor(url, filename);
    if (anchorOk && !isIOS) {
      state.resultSaved = true; // 浏览器已接手下载
      setStatus('已开始保存：' + filename);
      return;
    }

    // 4) iOS 兜底：给出可操作路径，不再自动跳播放器
    if (isIOS) {
      showSaveLink(url, filename, size);
      state.resultSaved = true; // 已列出可长按保存的链接与手动步骤，避免永久离页警告
      $('saveHint').textContent = 'iPhone 没能直接保存「' + filename + '」（' + fmtSize(size) + '）。' +
        '按顺序试：① 长按上面的链接 →「下载链接文件」；' +
        '② 回到上面点「分享」→ 在系统面板里选「存储到文件」；' +
        (size > 120 * 1024 * 1024
          ? '③ 文件偏大（' + fmtSize(size) + '），改选 MP3 后体积约为 1/10，更容易成功；'
          : '③ ') +
        '④ 或在电脑上运行 node tools/serve.js，改用「保存遇到问题？生成保存链接」。';
      setStatus('iOS 无法直接保存，已列出手动保存步骤，请看下方提示', true);
      return;
    }

    if (anchorOk) { setStatus('已开始保存：' + filename); return; }
    setStatus('当前浏览器不支持自动保存，请改用 Chrome / Edge，或右键播放器另存', true);
  }

  /* ---------------- 事件绑定 ---------------- */
  /**
   * 拖拽排序：用 Pointer Events 实现（一套代码同时兼容鼠标与触摸，
   * 不依赖 HTML5 drag&drop——后者在移动端浏览器支持不完整）。
   * 按下把手即进入拖拽，实时把行插到目标位置，松手后按 DOM 顺序
   * 重排 state.segments 并重渲。合并进行中禁用。
   */
  function bindSegDrag() {
    var ul = $('segmentList');

    ul.addEventListener('pointerdown', function (e) {
      if (state.busy) return;
      var handle = e.target.closest ? e.target.closest('.seg-drag') : null;
      if (!handle) return;
      var li = handle.closest('.seg');
      if (!li) return;
      segDrag = { id: li.dataset.id, li: li, pointerId: e.pointerId };
      li.classList.add('dragging');
      try { handle.setPointerCapture(e.pointerId); } catch (err) { /* 旧内核忽略 */ }
      e.preventDefault(); // 阻止触摸滚动与文本选择
    });

    document.addEventListener('pointermove', function (e) {
      if (!segDrag || e.pointerId !== segDrag.pointerId) return;
      var over = document.elementFromPoint(e.clientX, e.clientY);
      var target = over && over.closest ? over.closest('.seg') : null;
      var list = $('segmentList');
      if (!target || target === segDrag.li || target.parentNode !== list) return;
      var rect = target.getBoundingClientRect();
      var after = e.clientY > rect.top + rect.height / 2;
      list.insertBefore(segDrag.li, after ? target.nextSibling : target);
    });

    function endDrag(e) {
      if (!segDrag || (e && e.pointerId !== segDrag.pointerId)) return;
      var li = segDrag.li;
      li.classList.remove('dragging');
      segDrag = null;
      // 先取当前 DOM 顺序；与数据层一致说明没有实际拖动（仅误触把手），
      // 此时绝不能 renderList()——它会 hideResult() 清掉刚合并的结果。
      var ids = [];
      Array.prototype.forEach.call($('segmentList').children, function (node) {
        if (node.dataset && node.dataset.id) ids.push(node.dataset.id);
      });
      var unchanged = ids.length === state.segments.length &&
        state.segments.every(function (s, i) { return s.id === ids[i]; });
      if (unchanged) {
        // 期间若有被推迟的列表重建（解码完成等），这里补上；不误触 hideResult()
        if (pendingRender) renderList(true);
        return;
      }
      var order = {};
      ids.forEach(function (id, i) { order[id] = i; });
      state.segments.sort(function (a, b) { return order[a.id] - order[b.id]; });
      clearUndoDelete(); // 手动拖动后旧删除索引作废
      renderList();
      setStatus('顺序已调整');
    }
    document.addEventListener('pointerup', endDrag);
    document.addEventListener('pointercancel', endDrag);
  }

  /** 文件选择回调（主入口与兼容模式入口共用） */
  function handleFilePick(e) {
    var files = Array.prototype.slice.call(e.target.files || []);
    e.target.value = ''; // 允许重复选择同一文件
    enqueueFiles(files);
  }

  function bind() {
    // 导入按钮是 <label for="fileInput">：点击由浏览器原生激活 file input，
    // 不需要（也不能）用 JS 调 fileInput.click()——iOS WKWebView 会静默忽略
    // 对视觉隐藏 input 的程序化点击。这里只做管线预热。
    $('btnImport').addEventListener('click', function () {
      warmAudioPipeline(); // 文件选择器打开前预热（移动端选择器要数秒）
    });

    /* 键盘可达性：label[for] 本身不在 Tab 顺序里，而视觉隐藏的 input 获得焦点时
       看不见焦点框。让 label 可聚焦并在 Enter/Space 时触发同一个 input；
       触摸与鼠标仍走原生 label[for] 激活，不影响 iOS WKWebView 的文件选择。 */
    function bindFileKeyboard(labelId, inputId) {
      var label = $(labelId), input = $(inputId);
      if (!label || !input) return;
      label.addEventListener('keydown', function (e) {
        var key = e.key;
        if (key !== 'Enter' && key !== ' ' && key !== 'Spacebar' && e.keyCode !== 13 && e.keyCode !== 32) return;
        e.preventDefault();
        if (state.busy || input.disabled) return;
        if (labelId === 'btnImport') warmAudioPipeline();
        input.click();
      });
    }
    bindFileKeyboard('btnImport', 'fileInput');
    bindFileKeyboard('btnImportAny', 'fileInputAny');

    $('fileInput').addEventListener('change', handleFilePick);
    // 兼容模式入口：部分国产内核（X5/夸克/UC/厂商自带）对 accept 过滤有 bug，
    // 无 accept 的 input 仍能正常弹选择器；选中后同样走解码与格式校验
    $('fileInputAny').addEventListener('change', handleFilePick);

    $('btnRecord').addEventListener('click', toggleRecord);
    $('btnDownload').addEventListener('click', downloadToDevice);
    $('btnShare').addEventListener('click', shareOrDownload);
    $('btnSaveFile').addEventListener('click', uploadForDownload);
    $('btnPlayResult').addEventListener('click', playResult);
    $('btnCancel').addEventListener('click', cancelMerge);

    $('btnMerge').addEventListener('click', function () {
      if (state.busy) {
        cancelMerge();
        return;
      }
      doMerge();
    });

    // 整体重复 / 随机排序：与单段复制共用同一套零拷贝副本与既有合成管线
    // 外观：三态（自动 / 浅色 / 深色），写入 localStorage 后立即生效
    var themeBtns = document.querySelectorAll('#themeGroup .seg-btn');
    for (var t = 0; t < themeBtns.length; t++) {
      themeBtns[t].addEventListener('click', function () {
        var pref = this.getAttribute('data-theme-opt') || 'auto';
        try { localStorage.setItem('aml-theme', pref); } catch (e) { /* 隐私模式：仅本次生效 */ }
        if (window.__AML_THEME__) window.__AML_THEME__.apply(pref);
        syncThemeButtons(pref);
      });
    }

    $('btnDup5').addEventListener('click', function () { duplicateAll(5); });
    $('btnDup10').addEventListener('click', function () { duplicateAll(10); });
    $('btnShuffle').addEventListener('click', shuffleSegments);
    $('btnFill40').addEventListener('click', function () { fillToMinutes(40); });
    $('btnFill60').addEventListener('click', function () { fillToMinutes(60); });
    $('btnJumpBottom').addEventListener('click', jumpToLastSegment);
    $('btnBackTop').addEventListener('click', backToTop);
    $('btnUndoDelete').addEventListener('click', undoDeleteSegment);
    $('btnRemoveFailed').addEventListener('click', removeFailedSegments);

    $('btnClear').addEventListener('click', function () {
      if (state.busy) { // 合并中清空列表同样不影响进行中的合并，只会造成困惑
        setStatus('当前正在合成，请先取消合成后再清空列表', true);
        return;
      }
      if (!window.confirm('确定清空全部片段吗？清空后需要重新导入。')) return;
      stopSegPlayback();
      decodeQueue = [];
      state.segments.forEach(function (s) {
        if (s.url) URL.revokeObjectURL(s.url);
      });
      state.segments = [];
      clearUndoDelete();
      resultClearedUntil = 0;
      hideResult();
      renderList();
      setStatus('已清空片段列表');
    });

    $('segmentList').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-act]');
      if (!btn) return;
      var li = btn.closest('.seg');
      if (!li) return;
      var id = li.dataset.id;
      var act = btn.dataset.act;
      if (act === 'play') toggleSegPlayback(id);
      else if (act === 'del') removeSegment(id);
      else if (act === 'copy') copySegment(id);
      else if (act === 'trim') {
        var seg = state.segments.find(function (s) { return s.id === id; });
        if (seg && !state.busy) { seg.trimOpen = !seg.trimOpen; renderList(true); }
      } else if (act === 'trim-reset') {
        var seg2 = state.segments.find(function (s) { return s.id === id; });
        if (seg2) { resetTrim(seg2); renderList(true); setStatus('已恢复「' + seg2.name + '」为整段'); }
      } else if (act === 'trim-done') {
        var seg3 = state.segments.find(function (s) { return s.id === id; });
        if (seg3) {
          seg3.trimOpen = false;
          renderList(true);
          if (typeof seg3.trimStart === 'number' || typeof seg3.trimEnd === 'number') {
            setStatus('「' + seg3.name + '」将只合成 ' +
              fmtSec(seg3.trimStart || 0) + '–' +
              fmtSec(seg3.trimEnd != null ? seg3.trimEnd : seg3.duration) + ' 的部分');
          }
        }
      }
    });

    // 剪切范围输入（滑杆 / 数字框）：实时写回片段状态并就地刷新显示
    $('segmentList').addEventListener('input', function (e) {
      if (state.busy) return; // 合并中 plan 已快照，改动只会让估算与结果不一致
      var input = e.target;
      if (!input.classList) return;
      var isRange = input.classList.contains('trim-range');
      var isNum = input.classList.contains('trim-num');
      if (!isRange && !isNum) return;
      var t = trimTargetFrom(input);
      if (!t) return;
      var parsed = parseFloat(input.value);
      if (!isFinite(parsed) || parsed < 0) return;
      // 数字框的 max 不会阻止 input 事件取到超大值，必须显式 clamp 到片段时长
      var max = (typeof t.seg.duration === 'number' && t.seg.duration > 0) ? t.seg.duration : parsed;
      var v = Math.min(parsed, max);
      if (t.which === 'start') t.seg.trimStart = v;
      else t.seg.trimEnd = v;
      var shortClip = t.seg.duration > 0 && t.seg.duration < 1;
      if (isNum && v !== parsed) input.value = v.toFixed(shortClip ? 3 : 1);
      refreshSegRow(t.seg);
    });

    bindSegDrag();

    $('formatGroup').addEventListener('click', function (e) {
      if (state.busy) return; // 事件层兜底，防止禁用状态被绕过
      var btn = e.target.closest('.seg-btn');
      if (btn && !btn.disabled) setFormat(btn.dataset.fmt, true);
    });

    $('bitrateSel').addEventListener('change', function () {
      if (state.busy) { this.value = String(state.bitrate); return; }
      var br = parseInt(this.value, 10);
      state.bitrate = BITRATES.indexOf(br) >= 0 ? br : 128;
      writePref(PREF_KEYS.bitrate, String(state.bitrate));
      updateSizeEstimate();
      updateFormatHint(); // 低位率的「反而更慢」提示需随选择实时刷新
    });

    $('segPlayer').addEventListener('ended', function () {
      if (state.playingId) {
        stopSegPlayback();
        renderList(true);
      }
    });

    $('gapRange').addEventListener('input', function () {
      $('gapValue').textContent = parseFloat(this.value).toFixed(1) + ' 秒';
      updateSizeEstimate(); // 间隔会改变输出总帧数，体积估算实时跟随（复用 planMerge）
    });
    $('gapRange').addEventListener('change', function () {
      var gap = parseFloat(this.value);
      if (!isFinite(gap)) gap = 0;
      gap = Math.max(0, Math.min(3, Math.round(gap * 10) / 10));
      writePref(PREF_KEYS.gap, gap.toFixed(1));
    });
    $('normalizeChk').addEventListener('change', function () {
      writePref(PREF_KEYS.normalize, this.checked ? '1' : '0');
    });

    /* 结果改名后需重新保存，恢复「未保存」离页提醒保护 */
    $('resultName').addEventListener('input', function () {
      if (state.mergedBlob) state.resultSaved = false;
    });
    window.addEventListener('beforeunload', onBeforeUnload);
  }

  /** 诊断面板用：把逐段增益压成一行 */
  function gainSummary(map) {
    var vals = Object.keys(map).map(function (k) { return map[k]; });
    if (!vals.length) return '1（未启用）';
    var min = Math.min.apply(null, vals);
    var max = Math.max.apply(null, vals);
    return (min === max ? min.toFixed(3) : min.toFixed(3) + '–' + max.toFixed(3)) + '（逐段）';
  }

  /** 外观分段控件的选中态与实际生效主题保持一致 */
  function syncThemeButtons(pref) {
    var btns = document.querySelectorAll('#themeGroup .seg-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('active', btns[i].getAttribute('data-theme-opt') === pref);
    }
  }

  /* ---------------- 启动 ---------------- */
  document.addEventListener('DOMContentLoaded', function () {
    try {
      bind();
      detectFormats();
      loadOutputPrefs(); // 首次默认 WAV；有显式保存的偏好时沿用并校验合法性
      syncThemeButtons(window.__AML_THEME__ ? window.__AML_THEME__.readPref() : 'auto');
      renderList();
      setStatus('点击「＋ 选择音频文件」导入音频。');

      // 探测局域网下载服务（tools/serve.js）：可用才显示「生成保存链接」
      probeDownloadServer();

      // 页脚版本号：取核心层的单一权威值（作者与链接在模板中静态声明）
      $('appVersion').textContent = 'v' + AudioCore.APP_VERSION;

      // 通知启动守卫：应用已就绪（守卫会撤掉可能已显示的失败提示）
      if (typeof window.__AML_BOOTED === 'function') window.__AML_BOOTED();

      // 诊断模式：先把环境信息显示出来（确认开关生效），合并后再补充片段与合并数据
      renderDiag();

      // PWA 离线缓存：仅在真实 http(s) 部署时注册（跳过 localhost 与 Capacitor 壳，
      // 避免 Capacitor 本地资源服务器被缓存导致更新后拿到旧文件）
      var isLocal = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
      if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0 && !isLocal) {
        navigator.serviceWorker.register('sw.js').catch(function () {
          /* 注册失败不影响使用 */
        });
      }
    } catch (err) {
      // 初始化异常：交给启动守卫显示可读提示（否则用户只看到白屏）
      if (typeof window.__AML_FAIL === 'function') {
        window.__AML_FAIL('初始化异常：' + (err && err.message ? err.message : err));
      }
      throw err;
    }
  });
})();
