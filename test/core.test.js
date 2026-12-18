'use strict';
/**
 * core.test.js — audio-core.js 单元测试（Node 运行，无浏览器依赖）
 * 用法：node test/core.test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Core = require('../src/audio-core.js');

const OUT_DIR = path.join(__dirname, 'output');
fs.mkdirSync(OUT_DIR, { recursive: true });

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ok - ' + name);
}

console.log('[audio-core] 单元测试开始');

/* ---------- 重采样 ---------- */
test('resampleChannel: 8k→44.1k 输出长度按比例取整', () => {
  const out = Core.resampleChannel(new Float32Array(100), 8000, 44100);
  assert.strictEqual(out.length, Math.round(100 * 44100 / 8000));
});

test('resampleChannel: 同速率原样拷贝', () => {
  const src = new Float32Array([0, 0.5, 1, 0.5]);
  const out = Core.resampleChannel(src, 8000, 8000);
  assert.deepStrictEqual(Array.from(out), Array.from(src));
});

test('resampleChannel: 线性插值中间值正确', () => {
  const src = new Float32Array([0, 1]); // 2Hz→4Hz：应在中点补 0.5
  const out = Core.resampleChannel(src, 2, 4);
  assert.strictEqual(out.length, 4);
  assert.ok(Math.abs(out[0] - 0) < 1e-6);
  assert.ok(Math.abs(out[1] - 0.5) < 1e-6);
  assert.ok(Math.abs(out[2] - 1) < 1e-6);
  assert.ok(Math.abs(out[3] - 1) < 1e-6);
});

/* ---------- 声道/采样率归一 ---------- */
test('conformPcm: 单声道转立体声为复制', () => {
  const pcm = { sampleRate: 8000, channels: [new Float32Array([0.1, 0.2, 0.3])] };
  const out = Core.conformPcm(pcm, 44100, 2);
  assert.strictEqual(out.channels.length, 2);
  assert.strictEqual(out.sampleRate, 44100);
  for (let i = 0; i < out.channels[0].length; i++) {
    assert.strictEqual(out.channels[0][i], out.channels[1][i]);
  }
});

test('conformPcm: 立体声转单声道取平均', () => {
  const pcm = {
    sampleRate: 8000,
    channels: [new Float32Array([0.2, 0.4]), new Float32Array([0.6, 0.8])]
  };
  const out = Core.conformPcm(pcm, 8000, 1);
  assert.strictEqual(out.channels.length, 1);
  // Float32 累加存在 rounding，用误差范围比较
  assert.ok(Math.abs(out.channels[0][0] - 0.4) < 1e-6);
  assert.ok(Math.abs(out.channels[0][1] - 0.6) < 1e-6);
});

/* ---------- 拼接 ---------- */
test('concatSegments: 总长度 = 各段之和 + 间隔', () => {
  const a = { sampleRate: 8000, channels: [new Float32Array(8000).fill(0.1)] };
  const b = { sampleRate: 16000, channels: [new Float32Array(16000).fill(0.2)] };
  const out = Core.concatSegments(
    [{ name: 'a', pcm: a }, { name: 'b', pcm: b }],
    { targetSampleRate: 44100, targetChannels: 1, gapSec: 0.5, fadeMs: 0 }
  );
  const expect = Math.round(44100) + Math.round(44100) + Math.round(0.5 * 44100);
  assert.strictEqual(out.channels[0].length, expect);
  assert.strictEqual(out.channels.length, 1);
  assert.strictEqual(out.channels[0].length / out.sampleRate, 2.5);
});

test('concatSegments: 片段内容按顺序落位', () => {
  const a = { sampleRate: 44100, channels: [new Float32Array(100).fill(0.5)] };
  const b = { sampleRate: 44100, channels: [new Float32Array(100).fill(0.9)] };
  const out = Core.concatSegments([{ name: 'a', pcm: a }, { name: 'b', pcm: b }], { fadeMs: 0 });
  assert.strictEqual(out.channels.length, 2); // 默认目标立体声，单声道复制
  // Float32Array 中的 0.5/0.9 是 Float32 精度，与 JS 字面量有微小差异，用误差比较
  const f = (v) => new Float32Array([v])[0];
  assert.ok(Math.abs(out.channels[0][0] - f(0.5)) < 1e-6);
  assert.ok(Math.abs(out.channels[0][99] - f(0.5)) < 1e-6);
  assert.ok(Math.abs(out.channels[0][100] - f(0.9)) < 1e-6);
  assert.ok(Math.abs(out.channels[0][199] - f(0.9)) < 1e-6);
  assert.ok(Math.abs(out.channels[1][0] - f(0.5)) < 1e-6);
  assert.ok(Math.abs(out.channels[1][199] - f(0.9)) < 1e-6);
});

test('concatSegments: 首尾淡变生效（fadeMs）', () => {
  const a = { sampleRate: 1000, channels: [new Float32Array(1000).fill(0.5)] };
  const out = Core.concatSegments([{ name: 'a', pcm: a }],
    { targetSampleRate: 1000, targetChannels: 1, fadeMs: 100 });
  const ch = out.channels[0];
  assert.strictEqual(ch[0], 0);
  assert.ok(Math.abs(ch[500] - 0.5) < 1e-6);
  assert.strictEqual(ch[999], 0);
});

test('concatSegments: 跳过零长度片段且不产生多余间隔', () => {
  const a = { sampleRate: 44100, channels: [new Float32Array(44100).fill(0.3)] };
  const empty = { sampleRate: 44100, channels: [new Float32Array(0)] };
  const b = { sampleRate: 44100, channels: [new Float32Array(44100).fill(0.6)] };
  const out = Core.concatSegments(
    [{ name: 'a', pcm: a }, { name: 'e', pcm: empty }, { name: 'b', pcm: b }],
    { gapSec: 1, fadeMs: 0 }
  );
  assert.strictEqual(out.channels[0].length, 44100 * 3); // 1s + 1s 间隔 + 1s
  assert.strictEqual(out.channels[0][44100], 0);   // 间隔区
  assert.ok(Math.abs(out.channels[0][88200] - new Float32Array([0.6])[0]) < 1e-6); // B 段起点
});

test('concatSegments: 空列表抛错', () => {
  assert.throws(() => Core.concatSegments([]), /片段列表为空/);
});

test('concatSegments: 不修改输入 PCM', () => {
  const a = { sampleRate: 44100, channels: [new Float32Array(100).fill(0.5)] };
  Core.concatSegments([{ name: 'a', pcm: a }], { fadeMs: 50 });
  assert.strictEqual(a.channels[0][0], 0.5);
  assert.strictEqual(a.channels[0][99], 0.5);
});

/* ---------- 归一化 ---------- */
test('peakNormalize: 峰值拉到目标值', () => {
  // 峰值 0.45 → 目标 0.9，增益 2 倍（低于默认上限 8，不被截断）
  const pcm = { sampleRate: 44100, channels: [new Float32Array([0.2, -0.45, 0.1])] };
  const out = Core.peakNormalize(pcm, 0.9);
  assert.ok(Math.abs(out.channels[0][1] + 0.9) < 1e-6); // Float32 乘法有 rounding
  assert.ok(Math.abs(Core.pcmPeak(out) - 0.9) < 1e-6);
});

test('peakNormalize: 增益超过上限时被截断（默认 8 倍）', () => {
  // 峰值 0.05 → 理论增益 18 倍，超过默认上限 8，应按 8 倍处理
  const pcm = { sampleRate: 44100, channels: [new Float32Array([0.05, -0.02])] };
  const out = Core.peakNormalize(pcm, 0.9);
  assert.ok(Math.abs(Core.pcmPeak(out) - 0.4) < 1e-6); // 0.05 * 8 = 0.4
});

test('peakNormalize: 增益受上限保护', () => {
  const pcm = { sampleRate: 44100, channels: [new Float32Array([0.001])] };
  const out = Core.peakNormalize(pcm, 0.89, 8);
  assert.ok(Math.abs(Core.pcmPeak(out) - 0.008) < 1e-6);
});

/* 逐段归一化：界面「统一各片段音量」的实际依据（V0.8.1） */
test('segmentGain: 每段按自身峰值拉到同一目标', () => {
  // 0.8 与 0.1 两段，目标 0.89 → 增益分别约 1.11 与 8（受上限 8 截断）
  const gLoud = Core.segmentGain(0.8, 0.89, 8);
  const gQuiet = Core.segmentGain(0.1, 0.89, 8);
  assert.ok(Math.abs(0.8 * gLoud - 0.89) < 1e-6, '响段应被拉到 0.89');
  assert.ok(Math.abs(0.1 * gQuiet - 0.8) < 1e-6, '轻段受 8 倍上限保护，应为 0.8');
  assert.ok(gQuiet > gLoud * 5, '轻段增益必须显著大于响段，否则等于没统一');
});

test('segmentGain: 静音段不放大底噪', () => {
  assert.strictEqual(Core.segmentGain(0, 0.89, 8), 1);
  assert.strictEqual(Core.segmentGain(-0.2, 0.89, 8), 1);
  assert.strictEqual(Core.segmentGain(NaN, 0.89, 8), 1);
  assert.strictEqual(Core.segmentGain(Infinity, 0.89, 8), 1);
});

test('segmentGain: 已经很响的段会被压回目标', () => {
  const g = Core.segmentGain(1.0, 0.89, 8);
  assert.ok(Math.abs(1.0 * g - 0.89) < 1e-6);
  assert.ok(g < 1, '超过目标的段应衰减而不是放大');
});

test('peakNormalize: 全静音不产生 NaN', () => {
  const pcm = { sampleRate: 44100, channels: [new Float32Array(10)] };
  const out = Core.peakNormalize(pcm, 0.89);
  for (let i = 0; i < out.channels[0].length; i++) {
    assert.strictEqual(out.channels[0][i], 0);
  }
});

/* ---------- 目标采样率选择 ---------- */
test('pickTargetRate: 空输入回落 44100', () => {
  assert.strictEqual(Core.pickTargetRate([]), 44100);
});

test('pickTargetRate: 单一标准采样率直接沿用（免重采样）', () => {
  assert.strictEqual(Core.pickTargetRate([48000]), 48000);
  assert.strictEqual(Core.pickTargetRate([44100]), 44100);
  assert.strictEqual(Core.pickTargetRate([32000]), 32000);
  assert.strictEqual(Core.pickTargetRate([48000, 48000, 48000]), 48000);
});

test('pickTargetRate: 混合采样率回落 44100', () => {
  assert.strictEqual(Core.pickTargetRate([48000, 44100]), 44100);
  assert.strictEqual(Core.pickTargetRate([44100, 48000]), 44100);
});

test('pickTargetRate: 非标准采样率重采样到 44100', () => {
  assert.strictEqual(Core.pickTargetRate([22050]), 44100);
  assert.strictEqual(Core.pickTargetRate([8000, 8000]), 44100);
  assert.strictEqual(Core.pickTargetRate([96000]), 44100);
});

/* ---------- WAV 编码 ---------- */
test('encodeWav: RIFF/WAVE 头字段与采样值正确（16bit 立体声）', () => {
  const pcm = {
    sampleRate: 44100,
    channels: [
      new Float32Array([0, 0.5, -0.5, 0.25]),
      new Float32Array([0.1, 0.2, 0.3, 0.4])
    ]
  };
  const wav = Core.encodeWav(pcm, 16);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const str = (o, n) => {
    let s = '';
    for (let i = 0; i < n; i++) s += String.fromCharCode(view.getUint8(o + i));
    return s;
  };
  assert.strictEqual(str(0, 4), 'RIFF');
  assert.strictEqual(view.getUint32(4, true), 36 + 16);
  assert.strictEqual(str(8, 4), 'WAVE');
  assert.strictEqual(str(12, 4), 'fmt ');
  assert.strictEqual(view.getUint32(16, true), 16);
  assert.strictEqual(view.getUint16(20, true), 1);
  assert.strictEqual(view.getUint16(22, true), 2);
  assert.strictEqual(view.getUint32(24, true), 44100);
  assert.strictEqual(view.getUint32(28, true), 44100 * 4);
  assert.strictEqual(view.getUint16(32, true), 4);
  assert.strictEqual(view.getUint16(34, true), 16);
  assert.strictEqual(str(36, 4), 'data');
  assert.strictEqual(view.getUint32(40, true), 16);
  assert.strictEqual(wav.length, 44 + 16);
  // 交织顺序: frame0(ch0,ch1), frame1(ch0,ch1)...
  assert.strictEqual(view.getInt16(44, true), 0);       // 0
  assert.strictEqual(view.getInt16(46, true), 3276);    // 0.1 * 32767 截断
  assert.strictEqual(view.getInt16(48, true), 16383);   // 0.5 * 32767 截断
  assert.strictEqual(view.getInt16(50, true), 6553);    // 0.2 * 32767 截断
  assert.strictEqual(view.getInt16(52, true), -16384);  // -0.5 * 32768
  assert.strictEqual(view.getInt16(54, true), 9830);    // 0.3 * 32767 截断
});

test('encodeWav: 24bit 长度与块对齐正确', () => {
  const pcm = { sampleRate: 48000, channels: [new Float32Array(10), new Float32Array(10)] };
  const wav = Core.encodeWav(pcm, 24);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.strictEqual(wav.length, 44 + 10 * 2 * 3);
  assert.strictEqual(view.getUint32(28, true), 48000 * 6);
  assert.strictEqual(view.getUint16(32, true), 6);
  assert.strictEqual(view.getUint16(34, true), 24);
});

test('encodeWav: 不支持的位深抛错', () => {
  const pcm = { sampleRate: 44100, channels: [new Float32Array(1)] };
  assert.throws(() => Core.encodeWav(pcm, 12), /不支持的位深/);
});

/* ---------- 集成：产出文件供 Python 交叉校验 ---------- */
test('集成: 生成合并 WAV + 元数据（供 test/verify_wav.py 校验）', () => {
  const rate = 44100;
  function sine(freq, amp, sec) {
    const len = Math.round(rate * sec);
    const ch = new Float32Array(len);
    for (let i = 0; i < len; i++) ch[i] = amp * Math.sin(2 * Math.PI * freq * i / rate);
    return { sampleRate: rate, channels: [ch, ch.slice()] };
  }
  const a = sine(440, 0.5, 1.0);
  const b = sine(880, 0.2, 1.0);
  const out = Core.concatSegments(
    [{ name: 'a', pcm: a }, { name: 'b', pcm: b }],
    { targetSampleRate: rate, targetChannels: 2, gapSec: 0.5, fadeMs: 8, normalize: true }
  );
  const wav = Core.encodeWav(out, 16);
  const wavPath = path.join(OUT_DIR, 'merge-test.wav');
  fs.writeFileSync(wavPath, Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength));
  const meta = {
    frames: out.channels[0].length,
    sampleRate: rate,
    channels: 2,
    bitDepth: 16,
    durationSec: out.channels[0].length / rate,
    bytes: wav.length,
    peakExpected: 0.89,
    gapStartFrame: Math.round(rate * 1.0),
    gapEndFrame: Math.round(rate * 1.5),
    segmentBStartFrame: Math.round(rate * 1.5)
  };
  fs.writeFileSync(path.join(OUT_DIR, 'merge-test.json'), JSON.stringify(meta, null, 2));
  console.log('     写出 ' + wavPath + ' (' + (wav.length / 1024).toFixed(0) + ' KB)');
});

/* ---------- V0.3.0 流式合并基础件 ---------- */

function sine(rate, freq, amp, len) {
  const ch = new Float32Array(len);
  for (let i = 0; i < len; i++) ch[i] = amp * Math.sin(2 * Math.PI * freq * i / rate);
  return ch;
}

test('buildWavHeader: 与 encodeWav 头部逐字节一致', () => {
  const pcm = { sampleRate: 48000, channels: [new Float32Array(100), new Float32Array(100)] };
  const wav = Core.encodeWav(pcm, 16);
  const header = Core.buildWavHeader(100, 48000, 2, 16);
  assert.strictEqual(header.length, 44);
  assert.deepStrictEqual(Array.from(header), Array.from(wav.subarray(0, 44)));
  const view = new DataView(header.buffer);
  assert.strictEqual(view.getUint32(4, true), 36 + 400); // 文件大小 - 8
  assert.strictEqual(view.getUint32(24, true), 48000);
  assert.strictEqual(view.getUint32(28, true), 48000 * 4); // 字节率
  assert.strictEqual(view.getUint16(32, true), 4);        // 块对齐
});

test('buildWavHeader: 不支持的位深抛错', () => {
  assert.throws(() => Core.buildWavHeader(10, 44100, 2, 12));
});

test('buildWavHeader: 超过 RIFF 4GB 上限时明确拒绝（防静默截断）', () => {
  // 立体声 16bit：36+dataSize 比 dataSize 更早溢出，两个阈值都要拦住
  assert.throws(() => Core.buildWavHeader(1073741815, 44100, 2, 16), /RIFF/);
  assert.throws(() => Core.buildWavHeader(1073741824, 44100, 2, 16), /RIFF/);
  assert.throws(() => Core.buildWavHeader(1200000000, 44100, 2, 16), /RIFF/);
});

test('buildWavHeader: 上限内长度字段不被截断', () => {
  const frames = 100000000; // 400 MB，远低于上限
  const header = Core.buildWavHeader(frames, 44100, 2, 16);
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  assert.strictEqual(view.getUint32(40, true), frames * 4);
  assert.strictEqual(view.getUint32(4, true), 36 + frames * 4);
});

test('effectiveDurationSec: 正常剪切区间返回保留时长', () => {
  assert.strictEqual(Core.effectiveDurationSec(10, 2, 8), 6);
  assert.strictEqual(Core.effectiveDurationSec(10), 10);
  assert.strictEqual(Core.effectiveDurationSec(10, 0, 10), 10);
  assert.strictEqual(Core.effectiveDurationSec(0, 0, 10), 0);
});

test('effectiveDurationSec: 无效区间回退整段，不返回 0 或负值', () => {
  // 旧实现：end<=start 返回 0；start>dur 返回负值 —— 与 planMerge 实际输出相反
  [[5, 3], [5, 5], [0, 0], [99, 100]].forEach(([s, e]) => {
    assert.strictEqual(Core.effectiveDurationSec(10, s, e), 10, `start=${s} end=${e}`);
  });
  // 负起点 clamp 到 0、非数端点取默认整段——与 segTrimFrames 的 clamp 行为一致
  assert.strictEqual(Core.effectiveDurationSec(10, -1, 3), 3);
  assert.strictEqual(Core.effectiveDurationSec(10, 2, NaN), 8);
  assert.strictEqual(Core.effectiveDurationSec(10, NaN, 8), 8);
  assert.ok(Core.effectiveDurationSec(10, 99, 100) >= 0);
});

// 注意：app.js 的 segTrimFrames 是 DOM 模块私有函数，Node 侧无法直接调用；
// 本例验证的是「无效区间回退整段」这一契约与整段 planMerge 的输出一致。
test('effectiveDurationSec: 无效区间回退整段后与整段 planMerge 帧数一致', () => {
  const rate = 44100, len = rate * 10;
  const pcm = { sampleRate: rate, channels: [new Float32Array(len)] };
  const plan = Core.planMerge(
    [{ name: 'x', pcm: pcm, trimStart: 0, trimEnd: len }],
    { targetSampleRate: rate, targetChannels: 1, gapSec: 0, fadeMs: 8 }
  );
  // 无效区间 → 界面显示整段；segTrimFrames 回退 {0,len} → 实际输出整段
  assert.strictEqual(Core.effectiveDurationSec(10, 5, 3), plan.totalFrames / rate);
  assert.strictEqual(Core.effectiveDurationSec(10, 99, 100), plan.totalFrames / rate);
});

/* ---------- 短音频：警告但保留 ---------- */
test('assessShortAudio: 0 帧 / 非数 / 负时长判为无效', () => {
  [0, -1, NaN, Infinity, undefined].forEach((d) => {
    const r = Core.assessShortAudio(d, 0.05);
    assert.strictEqual(r.valid, false, 'duration=' + d);
    assert.strictEqual(r.warning, null);
  });
});

test('assessShortAudio: 极短但有效的结果保留并给出试听警示', () => {
  const r = Core.assessShortAudio(0.03, 0.05);
  assert.strictEqual(r.valid, true);
  assert.ok(r.warning && r.warning.indexOf('试听') !== -1, String(r.warning));
});

test('assessShortAudio: 达到阈值、正常时长、无效阈值均无警示', () => {
  assert.deepStrictEqual(Core.assessShortAudio(0.05, 0.05), { valid: true, warning: null });
  assert.deepStrictEqual(Core.assessShortAudio(10, 0.05), { valid: true, warning: null });
  assert.deepStrictEqual(Core.assessShortAudio(0.03, 0), { valid: true, warning: null });
});

/* ---------- 目标声道数与单/双声道写出正确性 ---------- */
test('pickTargetChannels: 全单声道→1，混合/立体声/空/异常→2', () => {
  const mono = { pcm: { channels: [new Float32Array(4)] } };
  const stereo = { pcm: { channels: [new Float32Array(4), new Float32Array(4)] } };
  assert.strictEqual(Core.pickTargetChannels([mono, mono]), 1);
  assert.strictEqual(Core.pickTargetChannels([mono, stereo]), 2);
  assert.strictEqual(Core.pickTargetChannels([stereo, stereo]), 2);
  assert.strictEqual(Core.pickTargetChannels([]), 2);
  assert.strictEqual(Core.pickTargetChannels(null), 2);
  assert.strictEqual(Core.pickTargetChannels([{ pcm: null }]), 2);
  assert.strictEqual(Core.pickTargetChannels([{ pcm: { channels: [] } }]), 2);
  // 流式合并会逐段释放 pcm；解码时保存的 channels 仍在，判定必须保持稳定
  assert.strictEqual(Core.pickTargetChannels([
    { pcm: null, channels: 1 }, { pcm: null, channels: 1 }
  ]), 1, 'PCM 释放后不应翻转成立体声');
  assert.strictEqual(Core.pickTargetChannels([{ pcm: null, channels: 2 }]), 2);
});

test('segmentPeakAfterFade: 只统计剪切区间，被剪掉的响段不拉低增益', () => {
  const rate = 44100, len = rate * 2;
  const ch = new Float32Array(len);
  for (let i = 0; i < rate; i++) ch[i] = 0.1 * Math.sin(2 * Math.PI * 440 * i / rate);
  for (let i = rate; i < len; i++) ch[i] = 1.0 * Math.sin(2 * Math.PI * 440 * i / rate);
  const pcm = { sampleRate: rate, channels: [ch] };
  const full = Core.segmentPeakAfterFade(pcm, rate, 1, 8);
  const trimmed = Core.segmentPeakAfterFade(pcm, rate, 1, 8, 0, rate);
  assert.ok(trimmed < 0.2, '剪切后峰值应约 0.1，实际 ' + trimmed);
  assert.ok(full > 0.8, '整段峰值应约 1.0，实际 ' + full);
  assert.ok(0.89 / trimmed > 0.89 / full, '漏传剪切区间会系统性压低归一化增益');
});

/** 复刻 streamMerge 的写出管线：planMerge → 转换 → 交织 → 头部，产出完整 WAV */
function buildStreamWav(pcmList, targetChannels) {
  const rate = 44100;
  const plan = Core.planMerge(
    pcmList.map((pcm, i) => ({ name: 's' + i, pcm: pcm })),
    { targetSampleRate: rate, targetChannels: targetChannels, gapSec: 0, fadeMs: 8 }
  );
  const parts = [Core.buildWavHeader(plan.totalFrames, rate, targetChannels, 16)];
  plan.parts.forEach((part) => {
    const conv = Core.createSegmentConverter(pcmList[part.index], {
      targetRate: rate, targetChannels: targetChannels, gain: 1, fadeMs: 8,
      srcStart: part.trimStart, srcEnd: part.trimEnd, int16: true
    });
    const chs = [];
    for (let c = 0; c < targetChannels; c++) chs.push(new Int16Array(part.outFrames));
    conv.convert(0, part.outFrames, chs);
    parts.push(Core.interleaveInt16WavChunk(chs, targetChannels, part.outFrames));
  });
  const wav = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let off = 0;
  parts.forEach((p) => { wav.set(p, off); off += p.length; });
  return { wav: wav, plan: plan };
}

function sineMono(freq, amp, frames, rate) {
  const ch = new Float32Array(frames);
  for (let i = 0; i < frames; i++) ch[i] = amp * Math.sin(2 * Math.PI * freq * i / rate);
  return { sampleRate: rate, channels: [ch] };
}

test('单声道流式 WAV: 头部各字段与实际数据长度完全一致且可回读', () => {
  const rate = 44100, frames = 1000;
  const pcm = sineMono(440, 0.5, frames, rate);
  const { wav, plan } = buildStreamWav([pcm], 1);
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.strictEqual(v.getUint16(22, true), 1);                 // numChannels
  assert.strictEqual(v.getUint32(24, true), rate);              // sampleRate
  assert.strictEqual(v.getUint32(28, true), rate * 2);          // byteRate
  assert.strictEqual(v.getUint16(32, true), 2);                 // blockAlign
  assert.strictEqual(v.getUint16(34, true), 16);                // bitDepth
  assert.strictEqual(v.getUint32(40, true), plan.totalFrames * 2);
  assert.strictEqual(v.getUint32(4, true), 36 + plan.totalFrames * 2);
  assert.strictEqual(wav.length, 44 + plan.totalFrames * 2);
  const back = Core.decodeWav(wav);
  assert.strictEqual(back.channels.length, 1);
  assert.strictEqual(back.sampleRate, rate);
  assert.strictEqual(back.channels[0].length, plan.totalFrames);
  // 中段不受淡变影响，样本值应与源一致（量化误差内）
  assert.ok(Math.abs(back.channels[0][500] -
    0.5 * Math.sin(2 * Math.PI * 440 * 500 / rate)) < 0.01);
});

test('混合声道输入统一上混立体声: 头部与数据一致，不会逐段变声道', () => {
  const rate = 44100, frames = 800;
  const mono = sineMono(440, 0.5, frames, rate);
  const stereo = sineMono(880, 0.25, frames, rate);
  stereo.channels.push(Float32Array.from(stereo.channels[0]));
  assert.strictEqual(Core.pickTargetChannels([{ pcm: mono }, { pcm: stereo }]), 2);
  const { wav, plan } = buildStreamWav([mono, stereo], 2);
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.strictEqual(v.getUint16(22, true), 2);
  assert.strictEqual(v.getUint32(28, true), rate * 4);
  assert.strictEqual(v.getUint16(32, true), 4);
  assert.strictEqual(v.getUint32(40, true), plan.totalFrames * 4);
  assert.strictEqual(wav.length, 44 + plan.totalFrames * 4);
  const back = Core.decodeWav(wav);
  assert.strictEqual(back.channels.length, 2);
  assert.strictEqual(back.channels[0].length, plan.totalFrames);
});

test('集成: 写出单声道 WAV 供 Python wave 模块交叉校验', () => {
  const rate = 44100, frames = 110250; // 2.5 秒
  const { wav, plan } = buildStreamWav([sineMono(440, 0.5, frames, rate)], 1);
  fs.writeFileSync(path.join(OUT_DIR, 'merge-mono-test.wav'),
    Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength));
  assert.strictEqual(wav.length, 44 + plan.totalFrames * 2);
});

test('conformedFrameCount: 与 conformPcm+resampleChannel 长度一致', () => {
  const cases = [[100, 8000, 44100], [44100, 44100, 44100], [48000, 48000, 44100], [1, 48000, 44100], [0, 44100, 44100]];
  for (const [len, from, to] of cases) {
    const pcm = { sampleRate: from, channels: [new Float32Array(len)] };
    const expected = Core.conformPcm(pcm, to, 1).channels[0].length;
    assert.strictEqual(Core.conformedFrameCount(pcm, to), expected, `len=${len} ${from}->${to}`);
  }
});

test('createSegmentConverter: 分块（非对齐边界）与一次性 concatSegments 一致', () => {
  const rate = 48000;
  const a = { sampleRate: rate, channels: [sine(rate, 440, 0.5, rate)] };                 // 1s 单声道
  const b = { sampleRate: rate, channels: [sine(rate, 880, 0.3, rate / 2), sine(rate, 220, 0.2, rate / 2)] }; // 0.5s 立体声
  const opts = { targetSampleRate: rate, targetChannels: 2, gapSec: 0.25, fadeMs: 8, normalize: true };
  const segs = [{ name: 'a', pcm: a }, { name: 'b', pcm: b }];
  const merged = Core.concatSegments(segs, opts);
  const plan = Core.planMerge(segs, opts);
  // 复算全局增益（与 concatSegments 同语义）
  let peak = 0;
  for (const p of plan.parts) {
    peak = Math.max(peak, Core.segmentPeakAfterFade(segs[p.index].pcm, rate, 2, 8));
  }
  const gain = Math.min(0.89 / peak, 8);
  let offset = 0;
  for (const p of plan.parts) {
    const conv = Core.createSegmentConverter(segs[p.index].pcm, {
      targetRate: rate, targetChannels: 2, gain: gain, fadeMs: 8, int16: false
    });
    assert.strictEqual(conv.outFrames, p.outFrames);
    const outChs = [new Float32Array(conv.outFrames), new Float32Array(conv.outFrames)];
    let done = 0;
    while (done < conv.outFrames) { // 997 帧非对齐块，验证块边界无接缝
      const end = Math.min(done + 997, conv.outFrames);
      conv.convert(done, end, [outChs[0].subarray(done, end), outChs[1].subarray(done, end)]);
      done = end;
    }
    for (let c = 0; c < 2; c++) {
      for (let i = 0; i < conv.outFrames; i++) {
        assert.ok(Math.abs(outChs[c][i] - merged.channels[c][offset + i]) <= 1e-6,
          `段${p.index} 声道${c} 帧${i}: ${outChs[c][i]} vs ${merged.channels[c][offset + i]}`);
      }
    }
    offset += p.outFrames + plan.gapFrames;
  }
});

test('createSegmentConverter: int16 模式与 floatToInt16 参考一致（±1 LSB）', () => {
  const rate = 48000;
  const pcm = { sampleRate: rate, channels: [sine(rate, 440, 0.6, rate)] };
  // 参考路径：conformPcm → 手动淡变（同 applyFadeInOut 公式）→ ×gain → floatToInt16
  const conf = Core.conformPcm(pcm, rate, 2);
  const fadeLen = Math.min(Math.floor(8 / 1000 * rate), Math.floor(rate / 2));
  for (const ch of conf.channels) {
    for (let i = 0; i < fadeLen; i++) {
      const g = i / fadeLen;
      ch[i] *= g;
      ch[ch.length - 1 - i] *= g;
    }
  }
  const gain = 0.7;
  const ref = conf.channels.map((ch) => {
    const d = new Float32Array(ch.length);
    for (let i = 0; i < ch.length; i++) d[i] = ch[i] * gain;
    return Core.floatToInt16(d);
  });
  const conv = Core.createSegmentConverter(pcm, {
    targetRate: rate, targetChannels: 2, gain: gain, fadeMs: 8, int16: true
  });
  const outChs = [new Int16Array(conv.outFrames), new Int16Array(conv.outFrames)];
  let done = 0;
  while (done < conv.outFrames) {
    const end = Math.min(done + 4099, conv.outFrames);
    conv.convert(done, end, [outChs[0].subarray(done, end), outChs[1].subarray(done, end)]);
    done = end;
  }
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < conv.outFrames; i++) {
      assert.ok(Math.abs(outChs[c][i] - ref[c][i]) <= 1, `声道${c} 帧${i}: ${outChs[c][i]} vs ${ref[c][i]}`);
    }
  }
});

test('createSegmentConverter: 重采样 48k→44.1k 与 resampleChannel 一致', () => {
  const pcm = { sampleRate: 48000, channels: [sine(48000, 440, 0.5, 48000)] };
  const conv = Core.createSegmentConverter(pcm, { targetRate: 44100, targetChannels: 2, fadeMs: 0, int16: false });
  assert.strictEqual(conv.outFrames, Math.round(48000 * 44100 / 48000));
  const ref = Core.resampleChannel(pcm.channels[0], 48000, 44100);
  const out = new Float32Array(conv.outFrames);
  conv.convert(0, conv.outFrames, [out, new Float32Array(conv.outFrames)]);
  for (let i = 0; i < conv.outFrames; i++) {
    assert.ok(Math.abs(out[i] - ref[i]) <= 1e-6, `帧${i}: ${out[i]} vs ${ref[i]}`);
  }
});

test('createSegmentConverter: 空片段 outFrames=0 且 convert 安全返回', () => {
  const pcm = { sampleRate: 44100, channels: [new Float32Array(0)] };
  const conv = Core.createSegmentConverter(pcm, { targetRate: 48000, targetChannels: 2, int16: false });
  assert.strictEqual(conv.outFrames, 0);
  assert.strictEqual(conv.convert(0, 0, [new Float32Array(0), new Float32Array(0)]), 0);
});

test('segmentPeakAfterFade: 等于转换器输出的峰值', () => {
  const rate = 48000;
  const pcm = { sampleRate: rate, channels: [sine(rate, 440, 0.6, rate)] };
  const conv = Core.createSegmentConverter(pcm, { targetRate: rate, targetChannels: 2, fadeMs: 8, int16: false });
  const out = new Float32Array(conv.outFrames);
  conv.convert(0, conv.outFrames, [out, new Float32Array(conv.outFrames)]);
  let peak = 0;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  const scanPeak = Core.segmentPeakAfterFade(pcm, rate, 2, 8);
  assert.ok(Math.abs(scanPeak - peak) <= 1e-6, `${scanPeak} vs ${peak}`);
});

test('segmentPeakAfterFade: 立体声→单声道目标取平均后的峰值', () => {
  const rate = 48000;
  const pcm = { sampleRate: rate, channels: [sine(rate, 440, 0.6, rate), sine(rate, 440, 0.2, rate)] };
  const conv = Core.createSegmentConverter(pcm, { targetRate: rate, targetChannels: 1, fadeMs: 0, int16: false });
  const out = new Float32Array(conv.outFrames);
  conv.convert(0, conv.outFrames, [out]);
  let peak = 0;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  const scanPeak = Core.segmentPeakAfterFade(pcm, rate, 1, 0);
  assert.ok(Math.abs(scanPeak - peak) <= 1e-6, `${scanPeak} vs ${peak}`);
  assert.ok(Math.abs(peak - 0.4) <= 1e-5); // 同相同幅值正弦平均 = 幅值和的一半
});

test('planMerge: 总帧数与 concatSegments 输出一致（含间隔与空片段）', () => {
  const rate = 48000;
  const segs = [
    { name: 'a', pcm: { sampleRate: rate, channels: [sine(rate, 440, 0.5, rate)] } },
    { name: 'e', pcm: { sampleRate: rate, channels: [new Float32Array(0)] } },
    { name: 'b', pcm: { sampleRate: rate, channels: [sine(rate, 880, 0.3, rate / 2)] } }
  ];
  const opts = { targetSampleRate: rate, targetChannels: 2, gapSec: 0.25, fadeMs: 8 };
  const plan = Core.planMerge(segs, opts);
  assert.strictEqual(plan.parts.length, 2); // 空片段被跳过
  assert.strictEqual(plan.gapFrames, Math.round(0.25 * rate));
  const merged = Core.concatSegments(segs, opts);
  assert.strictEqual(merged.channels[0].length, plan.totalFrames);
  // 间隔区绝对静音（零初始化）
  const gapStart = plan.parts[0].outFrames;
  for (let i = gapStart; i < gapStart + plan.gapFrames; i++) {
    assert.strictEqual(merged.channels[0][i], 0);
    assert.strictEqual(merged.channels[1][i], 0);
  }
});

test('planMerge: 全空片段抛错', () => {
  assert.throws(() => Core.planMerge(
    [{ name: 'e', pcm: { sampleRate: 44100, channels: [new Float32Array(0)] } }],
    {}
  ));
});

/* ---------- V0.3.2 格式嗅探与 WAV 兜底解析 ---------- */

function asciiBytes(s) {
  const a = [];
  for (let i = 0; i < s.length; i++) a.push(s.charCodeAt(i));
  return a;
}

test('sniffFormat: 识别常见容器/编码', () => {
  const wav = Core.encodeWav({ sampleRate: 8000, channels: [new Float32Array(10)] }, 16);
  assert.strictEqual(Core.sniffFormat(wav).container, 'wav');
  assert.strictEqual(Core.sniffFormat(new Uint8Array(asciiBytes('ID3').concat([4, 0, 0, 0, 0, 0, 0x10]))).container, 'mp3');
  assert.strictEqual(Core.sniffFormat(new Uint8Array([0xFF, 0xFB, 0x90, 0x00])).container, 'mp3');
  assert.strictEqual(Core.sniffFormat(new Uint8Array([0, 0, 0, 0x20].concat(asciiBytes('ftyp'), asciiBytes('M4A ')))).container, 'mp4');
  assert.strictEqual(Core.sniffFormat(new Uint8Array(asciiBytes('OggS'))).container, 'ogg');
  assert.strictEqual(Core.sniffFormat(new Uint8Array(asciiBytes('fLaC'))).container, 'flac');
  assert.strictEqual(Core.sniffFormat(new Uint8Array(asciiBytes('#!AMR'))).container, 'amr');
  assert.strictEqual(Core.sniffFormat(new Uint8Array([0x30, 0x26, 0xB2, 0x75, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])).container, 'asf');
  assert.strictEqual(Core.sniffFormat(new Uint8Array([0xFF, 0xF1, 0x50, 0x80])).container, 'aac-adts');
  // ADTS 变体：F0/F8 层位同为 00，也曾被漏判成"未知格式"
  assert.strictEqual(Core.sniffFormat(new Uint8Array([0xFF, 0xF8, 0x50, 0x80])).container, 'aac-adts');
  assert.strictEqual(Core.sniffFormat(new Uint8Array([0xFF, 0xF0, 0x50, 0x80])).container, 'aac-adts');
  // MPEG 帧不得被误判为 ADTS
  assert.strictEqual(Core.sniffFormat(new Uint8Array([0xFF, 0xFA, 0x90, 0x00])).container, 'mp3');
  assert.strictEqual(Core.sniffFormat(new Uint8Array([0xFF, 0xFB, 0x90, 0x00])).container, 'mp3');
  assert.strictEqual(Core.sniffFormat(new Uint8Array([0x1A, 0x45, 0xDF, 0xA3])).container, 'webm');
  // SILK：真实微信语音是 \x02#!SILK_V3，magic 起始偏移不固定（曾因只查偏移 0/1 而漏判）
  assert.strictEqual(Core.sniffFormat(new Uint8Array([0x02].concat(asciiBytes('#!SILK_V3')))).container, 'silk');
  assert.strictEqual(Core.sniffFormat(new Uint8Array(asciiBytes('#!SILK_V3'))).container, 'silk');
  assert.strictEqual(Core.sniffFormat(new Uint8Array(asciiBytes('caff'))).container, 'caf');
  assert.strictEqual(Core.sniffFormat(new Uint8Array(0)).container, 'empty');
  assert.strictEqual(Core.sniffFormat(new Uint8Array([1, 2, 3, 4])).container, 'unknown');
});

test('sniffFormat: 每种结果都带非空 label（错误提示依赖它）', () => {
  const samples = [
    Core.encodeWav({ sampleRate: 8000, channels: [new Float32Array(10)] }, 16),
    new Uint8Array(asciiBytes('ID3')),
    new Uint8Array([0xFF, 0xFB]),
    new Uint8Array([0, 0, 0, 0x20].concat(asciiBytes('ftyp'), asciiBytes('M4A '))),
    new Uint8Array(asciiBytes('#!AMR')),
    new Uint8Array(0),
    new Uint8Array([9, 9, 9])
  ];
  for (const b of samples) {
    const r = Core.sniffFormat(b);
    assert.ok(typeof r.label === 'string' && r.label.length > 0, JSON.stringify(r));
    assert.ok(typeof r.advice === 'string');
  }
});

test('decodeWav: 16bit 立体声与 encodeWav 互逆（量化误差内）', () => {
  const src = {
    sampleRate: 48000,
    channels: [
      new Float32Array([0, 0.5, -0.5, 1, -1]),
      new Float32Array([0.25, -0.25, 0.75, -0.75, 0])
    ]
  };
  const out = Core.decodeWav(Core.encodeWav(src, 16));
  assert.strictEqual(out.sampleRate, 48000);
  assert.strictEqual(out.channels.length, 2);
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < 5; i++) {
      assert.ok(Math.abs(out.channels[c][i] - src.channels[c][i]) <= 1 / 32768,
        `c${c} i${i}: ${out.channels[c][i]} vs ${src.channels[c][i]}`);
    }
  }
});

test('decodeWav: 8bit 与 24bit 在量化误差内', () => {
  const src = { sampleRate: 8000, channels: [new Float32Array([0, 0.5, -0.5, 0.25])] };
  const w8 = Core.decodeWav(Core.encodeWav(src, 8));
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(w8.channels[0][i] - src.channels[0][i]) <= 1 / 64);
  const w24 = Core.decodeWav(Core.encodeWav(src, 24));
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(w24.channels[0][i] - src.channels[0][i]) <= 1 / 8388608);
});

test('decodeWav: 32bit float WAV 精确解析', () => {
  const frames = 4, ch = 1, rate = 16000;
  const dataSize = frames * ch * 4;
  const buf = new ArrayBuffer(44 + dataSize);
  const dv = new DataView(buf);
  const wr = (off, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
  wr(0, 'RIFF'); dv.setUint32(4, 36 + dataSize, true); wr(8, 'WAVE'); wr(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 3, true); dv.setUint16(22, ch, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * ch * 4, true);
  dv.setUint16(32, ch * 4, true); dv.setUint16(34, 32, true); wr(36, 'data');
  dv.setUint32(40, dataSize, true);
  [0.5, -0.25, 1, 0].forEach((v, i) => dv.setFloat32(44 + i * 4, v, true));
  const out = Core.decodeWav(new Uint8Array(buf));
  assert.strictEqual(out.sampleRate, 16000);
  assert.deepStrictEqual(Array.from(out.channels[0]), [0.5, -0.25, 1, 0]);
});

test('decodeWav: 容忍未知块（LIST）与乱序块', () => {
  // 在 fmt 前插入一个 LIST 块，验证块遍历
  const base = Core.encodeWav({ sampleRate: 8000, channels: [new Float32Array([0.5, -0.5])] }, 16);
  const listSize = 6;
  const extra = 8 + listSize + (listSize & 1);
  const merged = new Uint8Array(base.length + extra);
  merged.set(base.subarray(0, 12), 0);
  // LIST 块
  const dv = new DataView(merged.buffer);
  merged.set(asciiBytes('LIST'), 12);
  dv.setUint32(16, listSize, true);
  for (let i = 0; i < listSize; i++) merged[20 + i] = 0x41;
  merged.set(base.subarray(12), 12 + extra);
  // 修正 RIFF 总长度
  dv.setUint32(4, merged.length - 8, true);
  const out = Core.decodeWav(merged);
  assert.strictEqual(out.channels[0].length, 2);
  assert.ok(Math.abs(out.channels[0][0] - 0.5) <= 1 / 32768);
});

test('decodeWav: 非 RIFF / 截断输入抛错', () => {
  assert.throws(() => Core.decodeWav(new Uint8Array([1, 2, 3])));
  assert.throws(() => Core.decodeWav(new Uint8Array(100)));
});

/* ---------- WAV 格式白名单（防止压缩格式被当 PCM 解析成噪声） ---------- */

/** 构造指定 WAVE 格式代码的 WAV（用于验证白名单拒绝行为） */
function makeWavWithFormat(audioFormat, opts) {
  opts = opts || {};
  const rate = opts.rate || 8000, ch = opts.ch || 1;
  const bits = opts.bits || 16, frames = opts.frames || 200;
  const fmtSize = opts.fmtSize || 16;
  const blockAlign = ch * (bits / 8);
  const dataSize = frames * blockAlign;
  const buf = new ArrayBuffer(44 + (fmtSize - 16) + dataSize);
  const dv = new DataView(buf);
  const wr = (off, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
  wr(0, 'RIFF'); dv.setUint32(4, buf.byteLength - 8, true); wr(8, 'WAVE');
  wr(12, 'fmt '); dv.setUint32(16, fmtSize, true); dv.setUint16(20, audioFormat, true);
  dv.setUint16(22, ch, true); dv.setUint32(24, rate, true);
  dv.setUint32(28, rate * blockAlign, true); dv.setUint16(32, blockAlign, true);
  dv.setUint16(34, bits, true);
  // WAVE_FORMAT_EXTENSIBLE：真实格式写在子格式 GUID 的前 2 字节（body+24）
  if (typeof opts.subFormat === 'number' && fmtSize >= 40) {
    dv.setUint16(20 + 24, opts.subFormat, true);
  }
  const dataOff = 20 + fmtSize;
  wr(dataOff, 'data'); dv.setUint32(dataOff + 4, dataSize, true);
  for (let i = 0; i < dataSize; i++) dv.setUint8(dataOff + 8 + i, (i * 13) & 0xFF);
  return new Uint8Array(buf);
}

test('decodeWav: 压缩格式必须报错，不得按 PCM 静默产出噪声', () => {
  const bad = [
    [6, 'A-law'], [7, 'μ-law'], [17, 'IMA ADPCM'], [2, 'ADPCM'],
    [49, 'GSM 6.10'], [85, 'MPEG Layer III'], [65534, 'WAVE_FORMAT_EXTENSIBLE 但不完整']
  ];
  for (const [code] of bad) {
    assert.throws(() => Core.decodeWav(makeWavWithFormat(code)), /不支持该压缩格式/,
      '格式代码 0x' + code.toString(16) + ' 应当被拒绝');
  }
  // 错误信息里要带可读格式名，方便用户判断该怎么转
  assert.throws(() => Core.decodeWav(makeWavWithFormat(6)), /A-law/);
  assert.throws(() => Core.decodeWav(makeWavWithFormat(85)), /MPEG Layer III/);
});

test('decodeWav: PCM(1) / IEEE float(3) / 可扩展格式的 PCM 子格式仍可解析', () => {
  const pcm = Core.decodeWav(makeWavWithFormat(1));
  assert.strictEqual(pcm.channels[0].length, 200);
  const flt = Core.decodeWav(makeWavWithFormat(3, { bits: 32 }));
  assert.strictEqual(flt.channels[0].length, 200);
  // WAVE_FORMAT_EXTENSIBLE：真实格式在子格式 GUID 前 2 字节，此处为 PCM(1)
  const ext = Core.decodeWav(makeWavWithFormat(65534, { fmtSize: 40, subFormat: 1 }));
  assert.strictEqual(ext.channels[0].length, 200);
  // EXTENSIBLE 但若子格式是 A-law(6)，同样要被拒绝
  assert.throws(() => Core.decodeWav(makeWavWithFormat(65534, { fmtSize: 40, subFormat: 6 })),
    /不支持该压缩格式/);
});

/* ---------- 片段剪切（源帧区间，零拷贝） ---------- */

function mkTrimPcm(frames, rate, chs) {
  const channels = [];
  for (let c = 0; c < chs; c++) {
    const a = new Float32Array(frames);
    for (let i = 0; i < frames; i++) a[i] = Math.sin((i + c * 100) / 25) * 0.6;
    channels.push(a);
  }
  return { sampleRate: rate, channels };
}

/** 手动切片参考实现：裁出子区间后按原路径转换 */
function slicePcmRef(pcm, start, end) {
  const channels = pcm.channels.map(ch => ch.slice(start, end));
  return { sampleRate: pcm.sampleRate, channels };
}

test('conformedFrameCount: 源帧区间裁剪（越界/倒置安全）', () => {
  const pcm = mkTrimPcm(10000, 44100, 2);
  assert.strictEqual(Core.conformedFrameCount(pcm, 44100, 1000, 4000), 3000);
  assert.strictEqual(Core.conformedFrameCount(pcm, 22050, 1000, 4000), 1500); // 比例一致
  assert.strictEqual(Core.conformedFrameCount(pcm, 44100, 0, 10000), 10000);  // 显式全量
  assert.strictEqual(Core.conformedFrameCount(pcm, 44100, 9000, 99999), 1000); // 越界裁剪
  assert.strictEqual(Core.conformedFrameCount(pcm, 44100, 4000, 1000), 0);    // 倒置 → 空
  assert.strictEqual(Core.conformedFrameCount(pcm, 44100, 20000, 30000), 0);  // 完全越界 → 空
});

test('createSegmentConverter: 剪切区间与"先切片再转换"逐位一致', () => {
  const pcm = mkTrimPcm(9973, 44100, 2); // 故意用非对齐长度
  const start = 1234, end = 8765;
  const convTrim = Core.createSegmentConverter(pcm, {
    targetRate: 44100, targetChannels: 2, fadeMs: 8, srcStart: start, srcEnd: end
  });
  const ref = Core.createSegmentConverter(slicePcmRef(pcm, start, end), {
    targetRate: 44100, targetChannels: 2, fadeMs: 8
  });
  assert.strictEqual(convTrim.outFrames, ref.outFrames);
  assert.strictEqual(convTrim.outFrames, end - start);

  const a = [], b = [];
  for (let c = 0; c < 2; c++) {
    a.push(new Float32Array(convTrim.outFrames));
    b.push(new Float32Array(ref.outFrames));
  }
  convTrim.convert(0, convTrim.outFrames, a);
  ref.convert(0, ref.outFrames, b);
  for (let c = 0; c < 2; c++) {
    for (let i = 0; i < a[c].length; i++) {
      assert.ok(Math.abs(a[c][i] - b[c][i]) < 1e-6, `c${c} i${i}: ${a[c][i]} vs ${b[c][i]}`);
    }
  }
});

test('createSegmentConverter: 剪切 + 重采样与先切片再重采样一致', () => {
  const pcm = mkTrimPcm(9973, 48000, 2);
  const start = 500, end = 9500;
  const conv = Core.createSegmentConverter(pcm, {
    targetRate: 44100, targetChannels: 2, fadeMs: 0, srcStart: start, srcEnd: end
  });
  const ref = Core.createSegmentConverter(slicePcmRef(pcm, start, end), {
    targetRate: 44100, targetChannels: 2, fadeMs: 0
  });
  assert.strictEqual(conv.outFrames, ref.outFrames);
  const a = new Float32Array(conv.outFrames), b = new Float32Array(ref.outFrames);
  conv.convert(0, conv.outFrames, [a, a.slice()]);
  ref.convert(0, ref.outFrames, [b, b.slice()]);
  for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) < 1e-6);
});

test('planMerge / concatSegments: trim 参数端到端一致', () => {
  const segA = { name: 'a', pcm: mkTrimPcm(8000, 44100, 2) };
  const segB = { name: 'b', pcm: mkTrimPcm(6000, 44100, 2) };
  const plan = Core.planMerge([
    Object.assign({ trimStart: 1000, trimEnd: 5000 }, segA),
    Object.assign({ trimStart: 0, trimEnd: 3000 }, segB)
  ], { targetSampleRate: 44100, targetChannels: 2, gapSec: 0.5, fadeMs: 0 });
  assert.strictEqual(plan.totalFrames, 4000 + 3000 + Math.round(0.5 * 44100));
  assert.deepStrictEqual(plan.parts.map(p => [p.trimStart, p.trimEnd]), [[1000, 5000], [0, 3000]]);

  // 与"手动切片后合并"完全一致
  const withTrim = Core.concatSegments([
    Object.assign({ trimStart: 1000, trimEnd: 5000 }, segA),
    Object.assign({ trimStart: 0, trimEnd: 3000 }, segB)
  ], { targetSampleRate: 44100, targetChannels: 2, gapSec: 0.5, fadeMs: 0 });
  const manual = Core.concatSegments([
    { name: 'a', pcm: slicePcmRef(segA.pcm, 1000, 5000) },
    { name: 'b', pcm: slicePcmRef(segB.pcm, 0, 3000) }
  ], { targetSampleRate: 44100, targetChannels: 2, gapSec: 0.5, fadeMs: 0 });
  assert.strictEqual(withTrim.channels[0].length, manual.channels[0].length);
  for (let i = 0; i < withTrim.channels[0].length; i++) {
    assert.ok(Math.abs(withTrim.channels[0][i] - manual.channels[0][i]) < 1e-6, 'i=' + i);
    assert.ok(Math.abs(withTrim.channels[1][i] - manual.channels[1][i]) < 1e-6, 'i=' + i);
  }
});

test('planMerge: 全空剪切区间抛错（与全空片段一致）', () => {
  const pcm = mkTrimPcm(4000, 44100, 2);
  assert.throws(() => Core.planMerge(
    [{ name: 'x', pcm, trimStart: 1000, trimEnd: 500 }], {}),
    /所有片段均为空/);
});

test('interleaveInt16WavChunk: 复用 scratch 时返回独立拷贝（防"整段重复"回归）', () => {
  const scratch = new Uint8Array(4 * 2 * 2); // 4 帧 × 2 声道 × 2 字节
  const chA = [new Int16Array([1, 2, 3, 4]), new Int16Array([-1, -2, -3, -4])];
  const first = Core.interleaveInt16WavChunk(chA, 2, 4, scratch);
  const chB = [new Int16Array([100, 200, 300, 400]), new Int16Array([-100, -200, -300, -400])];
  const second = Core.interleaveInt16WavChunk(chB, 2, 4, scratch);

  // 核心断言：第二次写入不得污染第一次的结果（这正是 V0.4.1 的 bug）
  assert.notStrictEqual(first.buffer, scratch.buffer, '返回值不能是 scratch 的视图');
  assert.notStrictEqual(first, second);
  const fv = new DataView(first.buffer, first.byteOffset, first.byteLength);
  const sv = new DataView(second.buffer, second.byteOffset, second.byteLength);
  assert.strictEqual(fv.getInt16(0, true), 1);
  assert.strictEqual(fv.getInt16(2, true), -1);
  assert.strictEqual(sv.getInt16(0, true), 100);
  assert.notDeepStrictEqual(Array.from(first), Array.from(second));
});

test('interleaveInt16WavChunk: 小端交织顺序与字节长度正确', () => {
  const ch = [new Int16Array([0x1234, 0, 0]), new Int16Array([0x5678, 0, 0])];
  const out = Core.interleaveInt16WavChunk(ch, 2, 3);
  assert.strictEqual(out.length, 3 * 2 * 2);
  // 第 0 帧：左 0x1234 → 34 12；右 0x5678 → 78 56（小端）
  assert.deepStrictEqual(Array.from(out.slice(0, 4)), [0x34, 0x12, 0x78, 0x56]);
  assert.deepStrictEqual(Array.from(out.slice(4, 8)), [0, 0, 0, 0]);
});

test('流式分块写出 == 一次性 encodeWav（WAV 内容逐字节一致）', () => {
  const rate = 44100;
  const frames = 1000;
  const L = new Float32Array(frames);
  const R = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    L[i] = Math.sin(i / 20) * 0.5;
    R[i] = Math.cos(i / 30) * 0.4;
  }
  const pcm = { sampleRate: rate, channels: [L, R] };
  const whole = Core.encodeWav(pcm, 16);

  // 模拟 app.js 的流式路径：复用同一块 scratch 逐块交织
  const chunkFrames = 128;
  const scratch = new Uint8Array(chunkFrames * 2 * 2);
  const chs = [new Int16Array(chunkFrames), new Int16Array(chunkFrames)];
  const parts = [Core.buildWavHeader(frames, rate, 2, 16)];
  for (let done = 0; done < frames; done += chunkFrames) {
    const n = Math.min(chunkFrames, frames - done);
    for (let c = 0; c < 2; c++) {
      for (let i = 0; i < n; i++) {
        // 与 encodeWav 相同的定点化：Int16Array 直接存浮点会被截断成 0
        const v = pcm.channels[c][done + i];
        chs[c][i] = v < 0 ? v * 0x8000 : v * 0x7fff;
      }
    }
    parts.push(Core.interleaveInt16WavChunk(chs, 2, n, scratch));
  }

  const total = parts.reduce((s, p) => s + p.length, 0);
  assert.strictEqual(total, whole.length, '流式总字节数应等于一次性编码');
  const merged = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { merged.set(p, off); off += p.length; }
  assert.deepStrictEqual(Array.from(merged), Array.from(whole), '流式内容应与一次性编码逐字节一致');
});

/* ---------- 公共 API 数值边界（第三轮后续修复回归） ---------- */
test('mergeOptions: 拒绝 NaN / 负值 / 无穷大 / 非法声道数', () => {
  assert.throws(() => Core.mergeOptions({ gapSec: NaN }), /gapSec/);
  assert.throws(() => Core.mergeOptions({ gapSec: -1 }), /gapSec/);
  assert.throws(() => Core.mergeOptions({ targetSampleRate: 0 }), /targetSampleRate/);
  assert.throws(() => Core.mergeOptions({ fadeMs: Infinity }), /fadeMs/);
  assert.throws(() => Core.mergeOptions({ targetChannels: 3 }), /targetChannels/);
  assert.throws(() => Core.mergeOptions({ normalizeTarget: 2 }), /normalizeTarget/);
  const ok = Core.mergeOptions({ targetChannels: 1, gapSec: 0.5 });
  assert.strictEqual(ok.targetChannels, 1);
  assert.strictEqual(ok.fadeMs, Core.DEFAULTS.fadeMs);
});

test('createSegmentConverter: 拒绝 >2 目标声道，源声道不足时补最后一声道', () => {
  const src = { sampleRate: 44100, channels: [new Float32Array([0.5, 0.5, 0.5])] };
  assert.throws(() => Core.createSegmentConverter(src, { targetRate: 44100, targetChannels: 3 }),
    /只支持 1 或 2/);
  assert.throws(() => Core.createSegmentConverter({ sampleRate: 44100, channels: [] },
    { targetRate: 44100, targetChannels: 2 }), /源 PCM 为空/);
  const conv = Core.createSegmentConverter(src, { targetRate: 44100, targetChannels: 2 });
  const l = new Float32Array(3), r = new Float32Array(3);
  assert.strictEqual(conv.convert(0, 3, [l, r]), 3);
  assert.ok(Math.abs(l[0] - 0.5) < 1e-6 && Math.abs(r[0] - 0.5) < 1e-6,
    '单声道上混立体声时右声道不能是 NaN/0');
});

test('decodeWav: IEEE float 头配 16bit 必须报错，不得静默产出全静音', () => {
  assert.throws(() => Core.decodeWav(makeWavWithFormat(3, { bits: 16 })), /IEEE float WAV 位深不支持/);
  assert.strictEqual(Core.decodeWav(makeWavWithFormat(3, { bits: 64 })).channels[0].length, 200);
});

test('decodeWav: 8bit 无符号满幅对称映射到 ±1', () => {
  // 手工构造 1 声道 / 8bit / 4 帧：0, 127, 128, 255
  const buf = new Uint8Array(44 + 4);
  const dv = new DataView(buf.buffer);
  const wr = (off, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
  wr(0, 'RIFF'); dv.setUint32(4, 36 + 4, true); wr(8, 'WAVE');
  wr(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true); dv.setUint32(24, 8000, true);
  dv.setUint32(28, 8000, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true);
  wr(36, 'data'); dv.setUint32(40, 4, true);
  buf[44] = 0; buf[45] = 127; buf[46] = 128; buf[47] = 255;
  const out = Core.decodeWav(buf).channels[0];
  assert.ok(Math.abs(out[0] + 1) < 1e-6, '0 应映射到 -1，实际 ' + out[0]);
  assert.ok(Math.abs(out[3] - 1) < 1e-6, '255 应映射到 +1，实际 ' + out[3]);
  assert.ok(Math.abs(out[1] - out[2]) < 0.02, '中点两侧应基本对称');
});

test('createSegmentConverter: 解码器吐出 NaN / Infinity 时不得污染成品', () => {
  // 安卓平台解码器（MediaCodec 一族）在部分 AAC/MP3 上会返回 NaN 且不报错。
  // Int16 写入时 NaN 会被静默变成 0，听感是波形突跳的「电流声/噼啪」。
  // 约定：NaN 归零，±Infinity 被钳位到满幅，输出中不允许出现非有限值。
  const n = 64;
  const ch = new Float32Array(n);
  ch[10] = NaN;
  ch[20] = Infinity;
  ch[30] = -Infinity;
  for (let i = 0; i < n; i++) if (i !== 10 && i !== 20 && i !== 30) ch[i] = 0.5;
  const pcm = { sampleRate: 48000, channels: [ch] };

  const conv = Core.createSegmentConverter(pcm, {
    targetRate: 48000, targetChannels: 1, gain: 1, fadeMs: 0,
    srcStart: 0, srcEnd: n, int16: true
  });
  const out = new Int16Array(n);
  conv.convert(0, n, [out]);

  for (let i = 0; i < n; i++) {
    assert.ok(Number.isFinite(out[i]), '第 ' + i + ' 个样本非有限值：' + out[i]);
  }
  assert.strictEqual(out[10], 0, 'NaN 必须归零');
  assert.strictEqual(out[20], 0x7fff, '+Infinity 应钳位到满幅');
  assert.strictEqual(out[30], -0x8000, '-Infinity 应钳位到负满幅');
  assert.ok(Math.abs(out[0] - 0.5 * 0x7fff) <= 1, '正常样本不得被改动');
});

/* ---------- 容器内 MPEG 音频切片提取（V0.5.3） ---------- */

// 构造一个合法的 MPEG1 Layer III 帧头（128kbps / 44.1kHz / 立体声 → 帧长 417 或 418）
function mpegFrame(fill, size) {
  const b = new Uint8Array(size);
  b[0] = 0xFF; b[1] = 0xFB;  // sync + MPEG1 + Layer III
  b[2] = 0x90;               // bitrate 128k、采样率 44.1k、无填充
  b[3] = 0x64;               // 立体声
  for (let i = 4; i < size; i++) b[i] = fill & 0xff;
  return b;
}
function mpegSequence(n, fill) {
  const parts = [];
  for (let i = 0; i < n; i++) parts.push(mpegFrame(fill + i, 417));
  const out = new Uint8Array(parts.length * 417);
  let p = 0;
  for (const x of parts) { out.set(x, p); p += x.length; }
  return out;
}

test('mp3ExtractStream: 前导非音频数据可跳过，取到完整帧序列', () => {
  const junk = new Uint8Array(1000);
  for (let i = 0; i < junk.length; i++) junk[i] = i & 0xff;
  const frames = mpegSequence(10, 0x10);
  const buf = new Uint8Array(junk.length + frames.length);
  buf.set(junk, 0); buf.set(frames, junk.length);

  const ex = Core.mp3ExtractStream(buf);
  assert.ok(ex, '应提取到帧');
  assert.strictEqual(ex.frames, 10);
  assert.strictEqual(ex.startOffset, 1000);
  assert.strictEqual(ex.sampleRate, 44100);
  assert.deepStrictEqual(Array.from(ex.data), Array.from(frames), '提取结果必须逐字节一致');
});

test('mp3ExtractStream: 多段交错时按原序拼接，不丢帧', () => {
  const a = mpegSequence(5, 0x20);
  const b = mpegSequence(4, 0x30);
  const gap = new Uint8Array(2048).fill(0x5a); // 模拟容器里的视频/元数据
  const buf = new Uint8Array(a.length * 2 + b.length + gap.length * 2);
  let p = 0;
  buf.set(a, p); p += a.length;
  buf.set(gap, p); p += gap.length;
  buf.set(b, p); p += b.length;
  buf.set(gap, p);

  const ex = Core.mp3ExtractStream(buf);
  assert.ok(ex);
  assert.strictEqual(ex.frames, 9);
  assert.strictEqual(ex.segments, 2);
  const expect = new Uint8Array(a.length + b.length);
  expect.set(a, 0); expect.set(b, a.length);
  assert.deepStrictEqual(Array.from(ex.data), Array.from(expect), '两段必须按原序拼接');
});

test('mp3ExtractStream: 拒绝 ADTS AAC 同步字（layer=0），不误判为 MP3', () => {
  const adts = new Uint8Array(4096);
  for (let i = 0; i < adts.length; i += 400) { adts[i] = 0xFF; adts[i + 1] = 0xF1; }
  assert.strictEqual(Core.mp3ExtractStream(adts), null);
});

test('mp3ExtractStream: 少于 3 帧的孤立同步字不成段', () => {
  const few = mpegSequence(2, 0x40);
  const buf = new Uint8Array(2000 + few.length);
  buf.set(new Uint8Array(2000).fill(0x00), 0);
  buf.set(few, 2000);
  assert.strictEqual(Core.mp3ExtractStream(buf), null, '2 帧不足以确认，应判为未找到');
});

test('mp3ExtractStream: 全零/过短数据返回 null 而非抛错', () => {
  assert.strictEqual(Core.mp3ExtractStream(new Uint8Array(1 << 16)), null);
  assert.strictEqual(Core.mp3ExtractStream(new Uint8Array(10)), null);
  assert.strictEqual(Core.mp3ExtractStream(null), null);
});

/* ---------- MOV / MP4 音频轨时长（V0.5.3） ---------- */
test('mp4AudioTrackDuration: 取音频轨 mdhd，不受视频轨时长影响', () => {
  const B = (type, ...parts) => {
    const body = Buffer.concat(parts);
    const b = Buffer.alloc(8 + body.length);
    b.writeUInt32BE(8 + body.length, 0);
    b.write(type, 4, 'latin1');
    body.copy(b, 8);
    return b;
  };
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0, 0); return b; };
  const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v & 0xffff, 0); return b; };
  const mdhd = (ts, dur) => B('mdhd', Buffer.alloc(4), u32(0), u32(0), u32(ts), u32(dur), u16(0x55c4), u16(0));
  const hdlr = (kind) => B('hdlr', Buffer.alloc(4), u32(0), Buffer.from(kind, 'latin1'), Buffer.alloc(12));
  const trak = (kind, md) => B('trak', B('mdia', md, hdlr(kind)));

  // 视频轨 87 秒、音频轨 54 秒：必须返回音频轨的 54
  const moov = B('moov',
    trak('vide', mdhd(600, 87 * 600)),
    trak('soun', mdhd(48000, 54 * 48000)));
  const bytes = new Uint8Array(moov);
  assert.strictEqual(Core.mp4AudioTrackDuration(bytes), 54, '必须取音频轨时长，不能被视频轨带偏');

  // 只有视频轨 → null（不能拿视频时长冒充音频）
  const videoOnly = new Uint8Array(B('moov', trak('vide', mdhd(600, 8700))));
  assert.strictEqual(Core.mp4AudioTrackDuration(videoOnly), null);
  assert.strictEqual(Core.mp4AudioTrackDuration(new Uint8Array(10)), null);
});

test('sniffFormat: QuickTime brand 标注为 MOV', () => {
  const bytes = new Uint8Array(32);
  const put = (s, o) => { for (let i = 0; i < s.length; i++) bytes[o + i] = s.charCodeAt(i); };
  bytes[3] = 24;
  put('ftyp', 4);
  put('qt  ', 8);
  const info = Core.sniffFormat(bytes);
  assert.strictEqual(info.container, 'mp4', 'MOV 与 MP4 共用解封装路径');
  assert.ok(/MOV/.test(info.label), 'MOV 应显式出现在格式标签里');
});

/* ---------- MP4 解封装的真实世界变体（V0.5.3 实测补充） ---------- */
test('mp4ExtractAac: 多字节描述符长度（80 80 80 XX）+ 多条目 stsc', () => {
  const B = (type, ...parts) => {
    const body = Buffer.concat(parts);
    const b = Buffer.alloc(8 + body.length);
    b.writeUInt32BE(8 + body.length, 0);
    b.write(type, 4, 'latin1');
    body.copy(b, 8);
    return b;
  };
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0, 0); return b; };
  const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v & 0xffff, 0); return b; };
  // Apple 工具常用的"最长编码"：长度恒占 4 字节，前 3 字节高位为 1
  const desc4 = (tag, body) => Buffer.concat([
    Buffer.from([tag, 0x80, 0x80, 0x80, body.length & 0x7f]), body
  ]);

  const asc = Buffer.from([0x12, 0x10]);                      // AAC-LC / 44.1k / 立体声
  const dsi = desc4(0x05, asc);
  const dcd = desc4(0x04, Buffer.concat([
    Buffer.from([0x40, 0x15]), Buffer.from([0, 0, 0]),
    u32(128000), u32(128000), dsi
  ]));
  const esds = B('esds', Buffer.alloc(4), desc4(0x03, Buffer.concat([u16(1), Buffer.from([0]), dcd])));

  // 5 帧，每帧 20 字节，内容首字节 = 帧号，便于校验映射
  const FRAME = 20;
  const frames = [];
  for (let i = 0; i < 5; i++) {
    const f = Buffer.alloc(FRAME);
    f[0] = i; f[1] = 0xAA; f[2] = i;
    frames.push(f);
  }
  // stsc 两个条目：chunk1-2 各 2 帧，chunk3 起各 1 帧 → 5 帧落在 3 个 chunk
  const chunkFrames = [[frames[0], frames[1]], [frames[2], frames[3]], [frames[4]]];
  const mdatPayload = Buffer.concat(chunkFrames.flat());

  const mp4aBody = Buffer.concat([
    Buffer.alloc(6), u16(1), Buffer.alloc(8),
    u16(2), u16(16), u16(0), u16(0),
    u32(44100 << 16), esds
  ]);
  const mp4a = Buffer.concat([
    (() => { const b = Buffer.alloc(8); b.writeUInt32BE(8 + mp4aBody.length, 0); b.write('mp4a', 4, 'latin1'); return b; })(),
    mp4aBody
  ]);
  const stsd = B('stsd', Buffer.alloc(4), u32(1), mp4a);
  const stts = B('stts', Buffer.alloc(4), u32(1), u32(5), u32(1024));
  const stsc = B('stsc', Buffer.alloc(4), u32(2),
    u32(1), u32(2), u32(1),
    u32(3), u32(1), u32(1));
  const stsz = B('stsz', Buffer.alloc(4), u32(FRAME), u32(5));
  const stco0 = B('stco', Buffer.alloc(4), u32(3), u32(0), u32(0), u32(0));
  const stbl = B('stbl', stsd, stts, stsc, stsz, stco0);
  const minf = B('minf', B('smhd', Buffer.alloc(4), u16(0), u16(0)), stbl);
  const hdlr = B('hdlr', Buffer.alloc(4), u32(0), Buffer.from('soun', 'latin1'), Buffer.alloc(12));
  const mdhd = B('mdhd', Buffer.alloc(4), u32(0), u32(0), u32(44100), u32(44100 * 5 * 1024 / 44100), u16(0), u16(0));
  const trak = B('trak', B('mdia', mdhd, hdlr, minf));

  // 先按 stco=0 组装，拿到 mdat payload 起点后回填
  const build = (offsets) => {
    const stco = B('stco', Buffer.alloc(4), u32(3),
      ...offsets.map((o) => u32(o)));
    const stbl2 = B('stbl', stsd, stts, stsc, stsz, stco);
    const minf2 = B('minf', B('smhd', Buffer.alloc(4), u16(0), u16(0)), stbl2);
    const trak2 = B('trak', B('mdia', mdhd, hdlr, minf2));
    const moov = B('moov', trak2);
    const ftyp = B('ftyp', Buffer.from('mp42', 'latin1'), u32(0));
    const mdat = B('mdat', mdatPayload);
    return Buffer.concat([ftyp, mdat, moov]);
  };
  const probe = build([0, 0, 0]);
  const payloadBase = probe.length - (probe.length - (probe.indexOf(Buffer.from('mdat', 'latin1')) - 4 + 8));
  // payload 起点 = ftyp 长度 + 8
  const ftypLen = 8 + 4 + 4;
  const base = ftypLen + 8;
  const offs = [base, base + FRAME * 2, base + FRAME * 4];
  const file = build(offs);

  const ex = Core.mp4ExtractAac(new Uint8Array(file));
  assert.ok(ex, '应能解析：' + (Core.mp4ExtractAac.lastReason || ''));
  assert.strictEqual(ex.frames.length, 5, '帧数应为 5');
  assert.strictEqual(ex.sampleRate, 44100);
  assert.strictEqual(ex.channels, 2);
  assert.deepStrictEqual(Array.from(ex.asc), [0x12, 0x10], 'ASC 必须从 4 字节长度的描述符中取出');
  // 多条目 stsc 下每帧必须落在正确位置
  for (let i = 0; i < 5; i++) {
    assert.strictEqual(ex.frames[i][0], i, '第 ' + i + ' 帧内容错位');
  }
});

/* ---------- wavDurationSec：导入时省掉 <audio> 元数据探测（V0.8.3） ---------- */
function sineWav(sec, rate) {
  rate = rate || 44100;
  const n = Math.floor(sec * rate);
  const ch = new Float32Array(n);
  for (let i = 0; i < n; i++) ch[i] = Math.sin(2 * Math.PI * 440 * i / rate) * 0.25;
  return Core.encodeWav({ sampleRate: rate, channels: [ch] }, 16);
}

test('wavDurationSec: 16bit 单声道时长精确', () => {
  const wav = sineWav(2);
  const d = Core.wavDurationSec(wav, wav.length);
  assert.ok(Math.abs(d - 2) < 0.001, '应约为 2 秒，实际 ' + d);
});

test('wavDurationSec: 文件被截断时按实际体积收敛', () => {
  const wav = sineWav(2);
  const cut = wav.length - Math.floor(wav.length / 2);
  const d = Core.wavDurationSec(wav, cut);
  assert.ok(d > 0.9 && d < 1.1, '应约为 1 秒，实际 ' + d);
});

test('wavDurationSec: 流式写入的 0xFFFFFFFF 长度按文件体积算', () => {
  const wav = sineWav(1);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  view.setUint32(40, 0xFFFFFFFF, true);
  const d = Core.wavDurationSec(wav, wav.length);
  assert.ok(Math.abs(d - 1) < 0.01, '应约为 1 秒，实际 ' + d);
});

test('wavDurationSec: 压缩 WAV / 非 WAV 返回 0（交给原路径判断）', () => {
  const wav = sineWav(1);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  view.setUint16(20, 0x0055, true); // MPEG-in-WAV
  assert.strictEqual(Core.wavDurationSec(wav, wav.length), 0);
  assert.strictEqual(Core.wavDurationSec(new Uint8Array(64), 64), 0);
  assert.strictEqual(Core.wavDurationSec(null, 0), 0);
});

test('wavDurationSec: 只有 44 字节头也能算出时长', () => {
  const wav = sineWav(3);
  const head = wav.slice(0, 44);
  const d = Core.wavDurationSec(head, wav.length);
  assert.ok(Math.abs(d - 3) < 0.01, '应约为 3 秒，实际 ' + d);
});

test('wavDurationSec: byteRate 与声道/位深/采样率矛盾时返回 0（交回媒体探测）', () => {
  /* 换过声道数、重采样后忘记更新 byteRate 的文件并不罕见。此时头里两个值互相
   * 矛盾，按 byteRate 算出的"基准时长"会把完好文件判成解码丢帧，进而触发
   * 采样率校正（整段变调）。因此必须拒绝下结论。 */
  const wav = sineWav(2); // 44.1k 单声道 16bit：byteRate 应为 88200
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.strictEqual(view.getUint32(28, true), 88200, '前置条件：基准文件的 byteRate');
  view.setUint32(28, 176400, true); // 谎报成双声道
  assert.strictEqual(Core.wavDurationSec(wav, wav.length), 0, '矛盾的头不得给出时长');

  view.setUint32(28, 0, true);
  assert.strictEqual(Core.wavDurationSec(wav, wav.length), 0, 'byteRate 为 0 同样不得采信');
});

test('wavDurationSec: 立体声 48k 24bit 的一致头仍能正常计算', () => {
  const n = 4800;
  const pcm = { sampleRate: 48000, channels: [new Float32Array(n), new Float32Array(n)] };
  const wav = Core.encodeWav(pcm, 24);
  const d = Core.wavDurationSec(wav, wav.length);
  assert.ok(Math.abs(d - 0.1) < 0.002, '应约为 0.1 秒，实际 ' + d);
});


/* ---------- V1.2.0：MP4/AAC 解析异常保护 / 时长校正 / 导出字节估算 ---------- */

/** 构造可调参数的 MP4(AAC) 样本，覆盖 fixedSize、样本表、stsc、stco/co64 等变体 */
function makeAacMp4(opts) {
  opts = opts || {};
  const B = (type, ...parts) => {
    const body = Buffer.concat(parts);
    const b = Buffer.alloc(8 + body.length);
    b.writeUInt32BE(8 + body.length, 0);
    b.write(type, 4, 'latin1');
    body.copy(b, 8);
    return b;
  };
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0, 0); return b; };
  const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v & 0xffff, 0); return b; };
  const u64 = (v) => {
    const hi = Math.floor(v / 4294967296);
    const lo = v - hi * 4294967296;
    const b = Buffer.alloc(8);
    b.writeUInt32BE(hi >>> 0, 0); b.writeUInt32BE(lo >>> 0, 4);
    return b;
  };
  const channels = opts.channels != null ? opts.channels : 2;
  const sampleRate = opts.sampleRate != null ? opts.sampleRate : 44100;

  // esds：ES_Descriptor(3) → DecoderConfigDescriptor(4) → DecSpecificInfo(5)
  const asc = Buffer.from([0x12, 0x10]);
  const dsi = Buffer.concat([Buffer.from([0x05, 0x02]), asc]);
  const dcdPayload = Buffer.concat([
    Buffer.from([0x40, 0x15, 0, 0, 0]), u32(128000), u32(128000), dsi
  ]);
  const dcd = Buffer.concat([Buffer.from([0x04, dcdPayload.length]), dcdPayload]);
  const esBody = Buffer.concat([u16(1), Buffer.from([0]), dcd]);
  const esds = B('esds', Buffer.alloc(4), Buffer.concat([Buffer.from([0x03, esBody.length]), esBody]));
  const mp4aBody = Buffer.concat([
    Buffer.alloc(6), u16(1), Buffer.alloc(8),
    u16(channels), u16(16), u16(0), u16(0),
    u32(sampleRate * 65536), esds
  ]);
  const mp4a = B('mp4a', mp4aBody);
  const stsd = B('stsd', Buffer.alloc(4), u32(1), mp4a);

  const frameSizes = opts.frameSizes || [8, 8, 8];
  const frameBufs = frameSizes.map((sz, i) => {
    const b = Buffer.alloc(sz);
    for (let k = 0; k < sz; k++) b[k] = (i + 1) & 0xff;
    return b;
  });
  const chunks = opts.chunks || [frameSizes.map((_, i) => i)];
  const chunksBuf = chunks.map((idxList) => Buffer.concat(idxList.map((i) => frameBufs[i])));
  const payload = Buffer.concat(chunksBuf);

  const declared = opts.declaredFrames != null ? opts.declaredFrames : frameSizes.length;
  const fixedSize = opts.fixedSize || 0;
  let stsz;
  if (fixedSize > 0) {
    stsz = B('stsz', Buffer.alloc(4), u32(fixedSize), u32(declared));
  } else {
    const entries = opts.tableEntries != null ? opts.tableEntries : frameSizes.length;
    const sizes = [];
    for (let i = 0; i < entries; i++) sizes.push(u32(frameSizes[i] != null ? frameSizes[i] : 8));
    stsz = B('stsz', Buffer.alloc(4), u32(0), u32(declared), ...sizes);
  }

  let stscRows = opts.stscRows;
  if (!stscRows) {
    stscRows = [];
    for (let ci = 0; ci < chunks.length; ci++) {
      const cnt = chunks[ci].length;
      if (ci === 0 || cnt !== chunks[ci - 1].length) stscRows.push([ci + 1, cnt]);
    }
  }
  const stsc = B('stsc', Buffer.alloc(4), u32(stscRows.length),
    ...stscRows.map((row) => Buffer.concat([u32(row[0]), u32(row[1]), u32(1)])));
  const stts = B('stts', Buffer.alloc(4), u32(1), u32(declared), u32(1024));
  const hdlr = B('hdlr', Buffer.alloc(4), u32(0), Buffer.from('soun', 'latin1'), Buffer.alloc(12));
  const mdhd = B('mdhd', Buffer.alloc(4), u32(0), u32(0), u32(sampleRate),
    u32(Math.max(1, Math.round(declared * 1024 / 44100))), u16(0), u16(0));

  const base = 16 + 8; // ftyp(16) + mdat 头(8)
  const autoOffsets = [];
  let cursor = base;
  chunksBuf.forEach((buf) => { autoOffsets.push(cursor); cursor += buf.length; });
  const stcoOffsets = opts.chunkOffsets || autoOffsets;
  const useCo64 = !!opts.useCo64;
  const build = () => {
    const co = useCo64
      ? B('co64', Buffer.alloc(4), u32(stcoOffsets.length), ...stcoOffsets.map(u64))
      : B('stco', Buffer.alloc(4), u32(stcoOffsets.length), ...stcoOffsets.map(u32));
    const stbl = B('stbl', stsd, stts, stsc, stsz, co);
    const minf = B('minf', B('smhd', Buffer.alloc(4), u16(0), u16(0)), stbl);
    const trak = B('trak', B('mdia', mdhd, hdlr, minf));
    const moov = B('moov', trak);
    const ftyp = B('ftyp', Buffer.from('mp42', 'latin1'), u32(0));
    const mdat = B('mdat', payload);
    return Buffer.concat([ftyp, mdat, moov]);
  };
  return build();
}

test('mp4ExtractAac: fixedSize>0 与 co64 正常文件仍可解析（兼容性）', () => {
  const f1 = new Uint8Array(makeAacMp4({ fixedSize: 8, frameSizes: [8, 8, 8] }));
  const ex1 = Core.mp4ExtractAac(f1);
  assert.ok(ex1, '固定样本长度应能解析：' + (Core.mp4ExtractAac.lastReason || ''));
  assert.strictEqual(ex1.frames.length, 3);
  assert.strictEqual(ex1.frames[0][0], 1);
  assert.strictEqual(ex1.frames[2][0], 3);

  const f2 = new Uint8Array(makeAacMp4({ useCo64: true, frameSizes: [8, 8] }));
  const ex2 = Core.mp4ExtractAac(f2);
  assert.ok(ex2, 'co64 应能解析：' + (Core.mp4ExtractAac.lastReason || ''));
  assert.strictEqual(ex2.frames.length, 2);
  assert.strictEqual(ex2.frames[1][0], 2);
});

test('mp4ExtractAac: 零长度样本被拒绝（包括样本表表项为 0）', () => {
  const f = new Uint8Array(makeAacMp4({ frameSizes: [8, 0, 8] }));
  assert.strictEqual(Core.mp4ExtractAac(f), null);
  assert.ok(/帧长度无效/.test(Core.mp4ExtractAac.lastReason || ''), Core.mp4ExtractAac.lastReason);
});

test('mp4ExtractAac: stsz 样本大小表越界（表项不足）被拒绝', () => {
  const f = new Uint8Array(makeAacMp4({ frameSizes: [8, 8, 8], declaredFrames: 3, tableEntries: 1 }));
  assert.strictEqual(Core.mp4ExtractAac(f), null);
  assert.ok(/样本大小表超出 box 范围/.test(Core.mp4ExtractAac.lastReason || ''), Core.mp4ExtractAac.lastReason);
});

test('mp4ExtractAac: 帧数超过安全上限或文件可容纳范围被拒绝', () => {
  const huge = new Uint8Array(makeAacMp4({ fixedSize: 8, frameSizes: [8], chunks: [[0]], declaredFrames: 1000001 }));
  assert.strictEqual(Core.mp4ExtractAac(huge), null);
  assert.ok(/超过安全上限/.test(Core.mp4ExtractAac.lastReason || ''), Core.mp4ExtractAac.lastReason);

  const beyond = new Uint8Array(makeAacMp4({ frameSizes: [8, 8, 8], declaredFrames: 5000 }));
  assert.strictEqual(Core.mp4ExtractAac(beyond), null);
  assert.ok(/超出文件可容纳范围/.test(Core.mp4ExtractAac.lastReason || ''), Core.mp4ExtractAac.lastReason);
});

test('mp4ExtractAac: 样本块偏移越界与样本数据越界被拒绝', () => {
  const beyond = new Uint8Array(makeAacMp4({ fixedSize: 8, frameSizes: [8], chunks: [[0]], chunkOffsets: [999999] }));
  assert.strictEqual(Core.mp4ExtractAac(beyond), null);
  assert.ok(/块偏移越界/.test(Core.mp4ExtractAac.lastReason || ''), Core.mp4ExtractAac.lastReason);

  const probe = makeAacMp4({ fixedSize: 8, frameSizes: [8], chunks: [[0]] });
  const tail = new Uint8Array(makeAacMp4({ fixedSize: 8, frameSizes: [8], chunks: [[0]], chunkOffsets: [probe.length - 4] }));
  assert.strictEqual(Core.mp4ExtractAac(tail), null);
  assert.ok(/样本数据超出文件范围/.test(Core.mp4ExtractAac.lastReason || ''), Core.mp4ExtractAac.lastReason);
});

test('mp4ExtractAac: 非法 stsc（首块非 1 / 每块 0 帧 / 引用块数超出 stco）被拒绝', () => {
  const f1 = new Uint8Array(makeAacMp4({ frameSizes: [8, 8, 8], stscRows: [[2, 3]] }));
  assert.strictEqual(Core.mp4ExtractAac(f1), null);
  assert.ok(/first_chunk 无效/.test(Core.mp4ExtractAac.lastReason || ''), Core.mp4ExtractAac.lastReason);

  const f2 = new Uint8Array(makeAacMp4({ frameSizes: [8, 8, 8], stscRows: [[1, 0]] }));
  assert.strictEqual(Core.mp4ExtractAac(f2), null);
  assert.ok(/每块帧数为 0/.test(Core.mp4ExtractAac.lastReason || ''), Core.mp4ExtractAac.lastReason);

  const f3 = new Uint8Array(makeAacMp4({ frameSizes: [8, 8], chunks: [[0], [1]], chunkOffsets: [24] }));
  assert.strictEqual(Core.mp4ExtractAac(f3), null);
  assert.ok(/引用的块数超出/.test(Core.mp4ExtractAac.lastReason || ''), Core.mp4ExtractAac.lastReason);
});

test('mp4ExtractAac: co64 偏移超出安全整数被拒绝', () => {
  const f = new Uint8Array(makeAacMp4({ useCo64: true, fixedSize: 8, frameSizes: [8], chunks: [[0]],
    chunkOffsets: [Math.pow(2, 53)] }));
  assert.strictEqual(Core.mp4ExtractAac(f), null);
  assert.ok(/块偏移为空或计数越界/.test(Core.mp4ExtractAac.lastReason || ''), Core.mp4ExtractAac.lastReason);
});

test('mp4ExtractAac: mp4a 声道数/采样率非法被拒绝', () => {
  const f1 = new Uint8Array(makeAacMp4({ channels: 0 }));
  assert.strictEqual(Core.mp4ExtractAac(f1), null);
  assert.ok(/声道数无效/.test(Core.mp4ExtractAac.lastReason || ''), Core.mp4ExtractAac.lastReason);

  const f2 = new Uint8Array(makeAacMp4({ sampleRate: 1000 }));
  assert.strictEqual(Core.mp4ExtractAac(f2), null);
  assert.ok(/采样率无效/.test(Core.mp4ExtractAac.lastReason || ''), Core.mp4ExtractAac.lastReason);
});

test('mp4AudioTrackDuration: 异常 mdhd（timescale=0 / 超一周 / 未知版本）返回 null', () => {
  const B = (type, ...parts) => {
    const body = Buffer.concat(parts);
    const b = Buffer.alloc(8 + body.length);
    b.writeUInt32BE(8 + body.length, 0); b.write(type, 4, 'latin1'); body.copy(b, 8);
    return b;
  };
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0, 0); return b; };
  const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v & 0xffff, 0); return b; };
  const hdlr = B('hdlr', Buffer.alloc(4), u32(0), Buffer.from('soun', 'latin1'), Buffer.alloc(12));
  const make = (ver, ts, dur) => new Uint8Array(B('moov', B('trak', B('mdia',
    B('mdhd', Buffer.from([ver, 0, 0, 0]), u32(0), u32(0), u32(ts), u32(dur), u16(0), u16(0)),
    hdlr))));
  assert.strictEqual(Core.mp4AudioTrackDuration(make(0, 0, 44100)), null, 'timescale=0 必须拒绝');
  assert.strictEqual(Core.mp4AudioTrackDuration(make(0, 1, 7 * 24 * 3600 + 1)), null, '超过一周必须拒绝');
  assert.strictEqual(Core.mp4AudioTrackDuration(make(2, 44100, 44100)), null, '未知版本必须拒绝');
  assert.strictEqual(Core.mp4AudioTrackDuration(make(0, 44100, 44100)), 1, '正常声明仍应返回 1 秒');
});

test('safeRateCorrection: 正常丢帧校正、3% 阈值、倍率与采样率范围边界', () => {
  const ok = Core.safeRateCorrection(44100, 50, 54);
  assert.ok(ok, '50/54 应校正');
  assert.strictEqual(ok.rate, Math.round(44100 * 50 / 54));
  assert.ok(ok.ratio > 0.92 && ok.ratio < 0.93);
  assert.strictEqual(Core.safeRateCorrection(44100, 43.5, 44), null, '偏差 ≤3% 不校正');
  assert.strictEqual(Core.safeRateCorrection(44100, 5, 54), null, '倍率 <0.25 拒绝');
  assert.strictEqual(Core.safeRateCorrection(44100, 25, 100).rate, 11025, '倍率 0.25 边界可校正');
  assert.strictEqual(Core.safeRateCorrection(44100, 400, 100).rate, 176400, '倍率 4 边界可校正');
  assert.strictEqual(Core.safeRateCorrection(44100, 401, 100), null, '倍率 >4 拒绝');
  assert.strictEqual(Core.safeRateCorrection(380000, 54, 50), null, '校正后采样率 >384000 拒绝');
  assert.strictEqual(Core.safeRateCorrection(4200, 50, 54), null, '校正后采样率 <4000 拒绝');
  [NaN, 0, -1, Infinity].forEach((bad) => {
    assert.strictEqual(Core.safeRateCorrection(bad, 50, 54), null);
    assert.strictEqual(Core.safeRateCorrection(44100, bad, 54), null);
    assert.strictEqual(Core.safeRateCorrection(44100, 50, bad), null);
  });
});

test('wavByteLength: 与 encodeWav 实际输出一致（8/16/24/32 位、单/立体声）', () => {
  const mono = { sampleRate: 44100, channels: [new Float32Array(101)] };
  const stereo = { sampleRate: 48000, channels: [new Float32Array(77), new Float32Array(77)] };
  [8, 16, 24, 32].forEach((bits) => {
    [mono, stereo].forEach((pcm) => {
      const wav = Core.encodeWav(pcm, bits);
      assert.strictEqual(Core.wavByteLength(pcm.channels[0].length, pcm.channels.length, bits),
        wav.length, bits + 'bit/' + pcm.channels.length + 'ch 不一致');
    });
  });
  assert.throws(() => Core.wavByteLength(10, 2, 12), /不支持的位深/);
  assert.throws(() => Core.wavByteLength(0xffffffff, 2, 16), /RIFF/);
});


test('planMerge + wavByteLength: 剪切/重复/排序/间隔/声道混合场景与实际输出一致', () => {
  const mk = (rate, chs, sec, freq) => {
    const n = Math.round(rate * sec), arr = [];
    for (let c = 0; c < chs; c++) {
      const a = new Float32Array(n);
      for (let i = 0; i < n; i++) a[i] = 0.25 * Math.sin(2 * Math.PI * freq * i / rate + c * 0.4);
      arr.push(a);
    }
    return { sampleRate: rate, channels: arr };
  };
  const A = mk(48000, 2, 1.0, 440), B = mk(44100, 1, 0.75, 660), C = mk(96000, 1, 0.5, 880);
  const S = (pcm, ts, te) => ({ name: 's', pcm: pcm, trimStart: ts || 0, trimEnd: te == null ? pcm.channels[0].length : te });
  const cases = [
    { segs: [S(A)], gapSec: 0 },
    { segs: [S(A), S(B), S(C)], gapSec: 0 },
    { segs: [S(A), S(A), S(C), S(C)], gapSec: 0 },                                   // 重复
    { segs: [S(A, 4800, 28800), S(B, 4410, 26460)], gapSec: 0 },                      // 剪切（源帧）
    { segs: [S(A), S(B), S(C), S(A)], gapSec: 0.5 },                                  // 自动间隔
    { segs: [S(C), S(B), S(A)], gapSec: 0.2 },                                         // 排序
  ];
  cases.forEach((c) => {
    const targetRate = Core.pickTargetRate(c.segs.map((x) => x.pcm.sampleRate));
    const targetChannels = Core.pickTargetChannels(c.segs);
    const opts = { targetSampleRate: targetRate, targetChannels: targetChannels, gapSec: c.gapSec, fadeMs: 8 };
    const plan = Core.planMerge(c.segs, opts);
    const merged = Core.concatSegments(c.segs, opts);
    assert.strictEqual(plan.totalFrames, merged.channels[0].length, '计划帧数必须等于实际合并帧数');
    const sumParts = plan.parts.reduce((a, p) => a + p.outFrames, 0);
    assert.strictEqual(plan.totalFrames, sumParts + Math.round(c.gapSec * targetRate) * (plan.parts.length - 1),
      '总帧数必须含段间间隔');
    const wav = Core.encodeWav(merged, 16);
    const estBytes = Core.wavByteLength(plan.totalFrames, plan.targetChannels, 16);
    assert.strictEqual(estBytes, wav.length, 'WAV 预估字节必须与实际编码长度一致');
  });
});

console.log('[audio-core] 全部通过：' + passed + ' 项测试');
