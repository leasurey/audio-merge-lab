# Audio Merge Lab 项目交接文档

> 生成时间：2026-11-28　｜　版本权威值：`src/audio-core.js` 的 `APP_VERSION`
> 用途：让接手者在陌生会话里能直接接着干，不必重新摸索上下文。

---

## 一、当前状态快照（最重要）

| 项目 | 状态 |
| --- | --- |
| 工作区/分支 | `D://workbuddyhuacunwenjianjjia//音频合成（新）`，分支 `main`（工作区干净） |
| 已提交 HEAD | `a09cb72` = V1.2.0 可靠性与音频处理专项，已推送 `origin/main`（前序：`8f8c41a` V1.1.0 调整发布记录、`8cba23f` 移除两项功能、`e879838` V1.1.0 主发布） |
| 线上 Pages | `bf7d2ad`（gh-pages 分支），V1.2.0（raw gh-pages 与 Pages 线上均已核验 `APP_VERSION=1.2.0`、`CACHE=audio-merge-lab-v1.2.0`） |
| 线上 WorkBuddy | https://audio-merge-lab.app.workbuddy.host/?sharecode=D4YMBOSNDJ ，V1.2.0，首页与 `sw.js` 已核验 |
| GitHub Pages | https://leasurey.github.io/audio-merge-lab/ ，V1.2.0（Pages 构建 `built`，commit `bf7d2ad`，线上已核验） |
| **工作区改动** | 无（`*.miora` 工具产物已加入 `.gitignore`） |
| 本地版本 | `APP_VERSION = 1.2.0`、`package.json version = 1.2.0` |
| 测试基线 | `npm run verify` 全过：核心 99 / MP3 13 / 服务回归 / UI 82 / Python WAV 校验 |

**一句话结论**：V1.1.0 正式版（UI 全面优化 + 跳至底部/回到顶部 + 审查修复）之上，完成 V1.2.0 可靠性与音频处理专项（MP4/AAC 解析加固、安全时长校正、体积预估复用 planMerge、大文件生命周期、文件名跨平台清洗、OPFS 隐私文案；重采样评估后保留线性插值）；main `a09cb72`、gh-pages `bf7d2ad`、WorkBuddy 与 GitHub Pages 均已上线并核验为 v1.2.0。

**线上版本核验方法**：网页抓取/`fetch` 请求 `sw.js` 可能命中缓存；追加随机参数（如 `?v=20261219b`）绕过缓存；WorkBuddy 的 `sw.js` 需带 `sharecode=D4YMBOSNDJ` 才返回 200（否则可能 403）。Pages 推送后以 raw 分支内容 + 构建状态 + 带参线上抓取做三重确认。

### V1.2.0 发布记录（2026-12-19）

- 范围：① MP4/AAC 解析异常保护（零长度样本、帧数上限、stsz/stsc/stco/co64 越界、mp4a 声道/采样率、mdhd 校验，失败不返回半截帧表）；② 解码时长校正改走 `AudioCore.safeRateCorrection`（偏差 >3%、倍率 0.25–4、采样率 4000–384000 Hz，否则放弃校正并警示）；③ 导出体积预估复用 `planMerge`（含剪切/重复/声道/间隔），WAV 用 `wavByteLength` 精确、MP3 按帧估算、M4A 近似，间隔滑杆实时刷新；④ 解码生命周期：读取中禁止复制、失败清空 pcm/audioBuffer 并归零 duration/sampleRate/channels、取消/失败立即停止后续解码；⑤ 文件名跨平台清洗（非法字符/尾点空格/Windows 保留名/重复扩展名/UTF-8 255 字节）与 OPFS 隐私文案更正；⑥ 重采样评估：保留线性插值，未更换算法（FIR 原型 25–94× 耗时）；⑦ 最终排查：超 4GB 预估改为展示说明+RIFF 上限提示（不再抛错中断 renderList），失败片段不参与目标声道/采样率预估。
- 提交：main `a09cb72`（11 文件 +815/−86，含 README / CHANGELOG / guide / 使用说明 / HANDOFF 同步）；gh-pages `bf7d2ad`；WorkBuddy 重新部署，sharecode 不变。
- 验证：`npm run verify` 全过（99/13/服务/82/WAV）；V1.2.0 Edge 专项 19/19（含超 4GB 渲染/报错与失败片段预估）；既有回归 UI 231/231、跳至底部 63/63、回到顶部 41/41、审查修复 46/46；600MB+ 实际完整合成完成（450 段 / 60:00 / 659.18 MB / 40.6s，与预估一致，无弹窗错误）；线上 WorkBuddy 与 GitHub Pages 首页、`sw.js` 均为 V1.2.0。
- 备份/回滚：`D://workbuddyhuacunwenjianjjia//_backup_aml_v111_pre_v120_20261219`（34 文件 + `SHA256SUMS.txt`，修改前 V1.1.0 源码与文档）与 `D://workbuddyhuacunwenjianjjia//_backup_aml_v120_prereview_20261219`（最终排查前）。回滚：`git revert a09cb72` 或按清单恢复。
- 未验证：真机 iOS/Android 与真机 600MB+ 合成；96k/m4a 重度混导端到端；M4A 预估为近似值（6s 样本偏差约 -1.6%）。

### V1.1.0 发布记录（2026-12-19）

- 功能与修复：① UI/UX 全面优化（iOS 分组层级、第二步三行分组、片段列表成为视觉中心、高级设置分「音频输出 / 界面外观」、底栏 127.6→108.5px）；② 列表标题栏「↓ 跳至底部」与卡片底部「↑ 回到顶部」（平滑滚动 + `prefers-reduced-motion`，监听复用/清理）；③ 审查修复：40 分钟目标提示、WAV 超 100MB 建议 MP3、`beforeunload` 离页提醒、结果丢弃提示、删除撤销、失败片段批量清理、输出偏好记忆；④ V1.1.0 UI 审计修复：剪切滑杆/数字框同步、失败片段禁合成、分享采用重命名、键盘可达性。
- 文档入库：`docs/audit-log-2026-12-18.md`、`docs/feature-review-log-2026-12-18.md`、`docs/palette/v110/` 23 张截图；README / CHANGELOG / guide / 使用说明同步。
- 提交：main `e879838`（36 文件 +1885/−421）、gh-pages `e9e4e15`；WorkBuddy 重新部署，sharecode 不变。
- 验证：`npm run verify` 全过（87/12/服务/78/WAV）；Edge headless 审计：既有 UI 回归 231/231、跳至底部 63/63、回到顶部 41/41、审查修复 46/46；对比度明暗各 45 组全部达标；线上 WorkBuddy 与 GitHub Pages 首页、`sw.js` 均为 V1.1.0。
- 明细见 `CHANGELOG.md` 的 V1.1.0 条目。

### V1.1.0 调整发布记录（2026-12-19）

- 按要求移除「40 分钟目标提示」（`GOAL_MINUTES` / `goalProgressText`，底栏摘要恢复为「N 段 · 合计 m:ss」）与「iOS 内存保护」（iOS 上 WAV 格式提示的风险说明、合并前 >200 MB 的 `confirm` 劝阻）。
- 保留：「补够 40/60 分钟」、WAV 超 100 MB 建议 MP3、非 OPFS 且估算 >1.2 GB 的通用内存告警、OPFS 流式落盘、结果延迟 object URL 等。
- 提交：main `8cba23f`（5 文件 +33/−49，含 README / CHANGELOG 同步）、gh-pages `d0d91ff`（仅 index.html 变更）；WorkBuddy 重新部署，sharecode 不变。
- 验证：`npm run verify` 全过（核心 87 / MP3 12 / 服务回归 / UI 78 / WAV）；Edge headless 审计：审查修复专项 46/46、跳至底部 63/63、回到顶部 41/41、既有 UI 回归 231/231；iOS UA 运行时检查底栏为「3 段 · 合计 0:22」、WAV 提示无 iOS 文案、脚本错误 0。
- 线上核验：WorkBuddy 首页移除项残留 0 处、保留控件齐全、`sw.js` 为 `audio-merge-lab-v1.1.0`（导航为 network-first，同版本构建可直接生效）；GitHub Pages 构建 `built`（commit `d0d91ff`），线上核验移除项残留 0 处、保留控件 6/6、脚本错误 0。

### V1.0.0 发布记录（2026-12-19）

- 功能：①「补够 40 / 60 分钟」：按当前顺序循环追加零拷贝副本至目标时长，**最后追加的副本清空剪切范围、使用完整原文件收尾**；先演算后改动，超 500 段整体拒绝，已达标不改列表。②「统一各片段音量」默认勾选（仍可手动关闭）。
- 提交：main `371b5f5`（代码/测试/文档/`docs/palette/v100` 4 张截图）、gh-pages `de4eeb0`；WorkBuddy 重新部署，sharecode 不变。
- 验证：`npm test`（87/12/59）；Edge 端到端 18/18（默认勾选、40/60 补够、收尾完整文件、超限拒绝、默认归一化峰值比 1.11×、无脚本错误）；360/390/900px 明暗截图无溢出。
- 明细见 `CHANGELOG.md` 的 V1.0.0 条目。

### V0.8.3 提交内容（`ae1f70d`，8 文件 +656/−61）

| 文件 | 改动 |
| --- | --- |
| `src/app.js` | 两路并发解码、WAV 头时长、渲染合并、WASM 锁、MP4 时长下限保护；复审修补（渲染队列撤销、AAC 按 ASC 分键、校正时长公式、释放后采样率、复制上限） |
| `src/audio-core.js` | 新增 `wavDurationSec()` 并导出；复审加头自洽检查 |
| `test/core.test.js` | 7 项 `wavDurationSec` 测试（含 2 项头自洽） |
| `test/ui.test.js` | 并发/渲染契约 + 复审契约 |
| `CHANGELOG.md` | V0.8.3 条目含「复审修补」小节 |
| `README.md` | 版本行、导入与复审后的行为说明 |
| `package.json` | 版本 0.8.3 |
| `docs/HANDOFF.md` | 本文件首次入库 |

---

## 二、全面代码审查（已完成，2026-11-28）

原任务：「全面审查项目代码，查找是否存在潜在 bug 并尝试修复」。本轮已完成三分支审查
（导入/解码、合并/导出、UI 状态机），发现并修复 5 处 + 2 项收尾，全部记录在
`CHANGELOG.md` 的 V0.8.3「复审修补」小节。

### 结论：必须修的一条

**再次合成时成品被清掉**（`scheduleListRender` 的 80ms 延迟重建在合成结束后才执行，
走 `renderList() → hideResult()`）。首次合成不触发，**第二次起 5/5 必现**；
真实 Edge 实测修补前第 2–6 次全部丢失，修补后连续 6 次结果都在。这是 V0.8.3 提速引入的回归，
不能随版本发布。修法：`renderList()` 进入时撤销已排队的延迟重建。

### 其余四条

- AAC 解码器缓存忽略 ASC（faad2 实例的 ASC 构造时固定，跨配置复用会解错或解不出）。
  已改为按 ASC 分键、上限 4、淘汰时 `free()`。
- 采样率校正后时长公式写反（`× 新率 ÷ 原率` 应为 `× 原率 ÷ 新率`）。
- WAV 头 `byteRate` 与「声道 × 位深/8 × 采样率」矛盾时仍被采信 → 完好文件被判"解码丢帧"
  并改写采样率（对照实测：显示 96kHz + 校正警示）。现在直接返回 0，回退媒体探测。
- `pcm` 释放后采样率丢失，合成后"合计/体积/采样率"与实际产物不符。

### 已查证为正常（不必再查）

- `wavDurationSec` ↔ `decodeWav` 时长一致（8/16/24/32bit、float、extensible、
  data 在 fmt 前、LIST 前置、奇数长度块，8 组偏差均 0）。
- 分块转换与一次性转换逐位一致（6 组合：44.1↔48k、8k→48k、44.1→16k、单↔双声道，maxDiff=0）。
- `segmentPeakAfterFade` 与转换后实测峰值一致（误差 ≤3e-8），逐段归一化增益可信。
- `app.js` 引用的 49 个 DOM id 在 `index.template.html` 中全部存在。
- `sw.js` 缓存名由构建按 `APP_VERSION` 注入，`dist/sw.js` 已是 `audio-merge-lab-v0.8.3`（无需手改）。
- 对象 URL 生命周期（片段试听缓存、结果 URL 延迟创建、清空/删除时回收）无泄漏。
- busy 守卫：`enqueueFiles`/`removeSegment`/`copySegment`/`duplicateAll`/`shuffleSegments`/
  `setFormat`/位率/剪切/拖拽/清空 均有 `state.busy` 检查。

### 仍未验证（下一轮再动）

- 多 ASC 的 m4a 混导（缺非分片 m4a 素材；本次只用机制与库行为证明，未端到端复现）。
- 真实 Edge 的 fMP4 时长基准下限（`minPlausible`）在低码率素材上的取值合理性。
- 真机 iOS / 安卓仍未测（与 V0.8.2 遗留相同）。

### 审查纪律（用户长期偏好，务必遵守）

- 先证据 → 复现 → 再修；不做猜测式改动。
- 严格区分"实际测试 / 静态检查 / 推测 / 未验证"，不伪造测试通过记录。
- 修改尽量局部化；改完跑 `npm test`，并用真实 Edge 端到端验证关键路径。
- 重要写入、删除、外部提交、不可逆操作先报告；**未获明确指令不要 commit / push / 部署**。
- 改动前备份：本轮快照在 `D:\workbuddyhuacunwenjianjjia\_backup_aml_v083_20261128\`
  （`v083-working.patch` = 复审前的未提交改动，可用于回退）。

---

## 三、版本演进（历史脉络）

| 版本 | 内容 |
| --- | --- |
| V0.5.4 | 安卓下载修复、全面审查修补、自定义重命名、SHA-256 备份验证 |
| V0.6.0 | 整体复制 ×5/×10 + 打乱顺序（后改名"重复/随机排序"），副本共享 PCM、同源去重 |
| V0.7.0 | 界面按"零基础用户"重做为三步式；中文按钮、高级设置折叠、底栏引导；文案方案定稿 |
| V0.8.0 | iOS 双主题体系 + 三态主题（自动/浅色/深色），`data-theme` + `theme-init.js` |
| V0.8.1 | 修复"统一各片段音量"：全局单增益改为逐段峰值增益（`segmentGain`），三条编码链路同步 |
| V0.8.2 | Android 微信/QQ 内置浏览器遮罩式强提示，删除旧横幅弱提示；发布上 GitHub + WorkBuddy |
| V0.8.3 | 导入提速：WAV 头时长、两路并发解码、渲染合并、WASM 锁、fMP4 时长下限保护；复审修补 5 处（结果丢失、AAC 按 ASC 分键、校正时长公式、WAV 头自洽、释放后采样率） |
| V1.0.0 | 补够 40 / 60 分钟（最后追加副本使用完整原文件收尾）、「统一各片段音量」默认开启、默认格式 WAV；WorkBuddy 重新部署 |
| V1.1.0 | UI/UX 全面优化（iOS 分组层级、列表成为视觉中心）；「↓ 跳至底部」「↑ 回到顶部」；审查修复 + UI 审计修复 4 项；两份审查日志与 v110 截图入库；后续移除 40 分钟目标提示与 iOS 内存保护并已发布 |
| V1.2.0（本地待发布） | MP4/AAC 异常保护、安全采样率校正、体积预估复用 planMerge、大文件解码生命周期、文件名跨平台清洗、OPFS 隐私文案；重采样评估后保留线性插值 |

---

## 四、架构与关键文件

```
index.template.html      页面结构（三步卡片、coach 底栏、高级设置、强提示占位）
src/app.js               全部 UI 逻辑、导入/解码队列、合并调度、保存/分享、主题按钮
src/audio-core.js        音频内核：解码、PCM、编码（WAV/MP3/M4A）、流式合并、归一化
src/styles.css           iOS 语义色 + 组件样式（浅色 :root / 深色 :root[data-theme=dark]）
src/theme-init.js        样式表前执行，写 <html data-theme> 与 theme-color，防首屏闪色
src/browser-hint.js      Android 微信/QQ 强提示（ES5，构建内联到四个页面）
src/boot-guard.js        旧内核白屏兜底（ES5）
src/doc.css              guide/convert/compat 三个子页面样式（与主页同语义色）
tools/build.js           构建：内联 JS/CSS、内嵌图标、生成 dist/（四页面 + sw + icon）
tools/serve.js           本地静态服务（127.0.0.1，端口见文件）
tools/github-push.js     API 推送白名单（含 docs/palette 截图清单）
```

**三条编码路径**（改音频逻辑时务必同步）：
- WAV/MP3：`streamMerge` → `createSegmentConverter({ gain })`，逐段增益 `gainByIndex`
- M4A：`encodeM4AScheduled(segs, ..., gains, ...)`，每段一个 GainNode
- 内置解码器（faad2/mpg123）是单实例，必须经 `withWasmLock` 串行

---

## 五、必须记住的坑（踩过，别再踩）

1. **主题机制**：早已从 `@media (prefers-color-scheme)` 改为 `<html data-theme>` + `theme-init.js`。新增深色规则必须走 `:root[data-theme="dark"]`，否则强制浅色会被系统深色覆盖。
2. **QQ 内置识别**：QQ 内置 UA 含 `MQQBrowser`，只排除 `(^|[^A-Za-z])QQBrowser/`，不能排除 `MQQBrowser`，否则误杀 QQ 内置。
3. **并发解码**：内置 WASM 解码器单实例，必须 `withWasmLock`；`probeMediaDuration` 每次新建 `<audio>`，共用会串台。
4. **MP4 时长**：分片 MP4 的 `mdhd` 只有单分片时长（实测 3s 读到 0.045s），低于体积下限就不采信。
5. **音量归一化**：`peakNormalize` 是全局增益（只防削波），"统一各片段音量"必须用逐段 `segmentGain`；上限 8 倍防底噪放大。
6. **换行符**：源文件多为 CRLF；用 Python 修改时先读原样、按 `\n` 处理再写回，避免整库 diff。远端 main 是 CRLF。
7. **步骤状态**：`updateActionBar()` 必须在空列表提前 return **之前**调用 `updateStepStates()`，否则首屏第 1 步不高亮。
8. **截图目录**：`docs/palette/v080`（双主题七类页面）、`docs/palette/v082`（强提示明暗+360）、`docs/palette/v100`（补够 40 分钟与默认归一化）、`docs/palette/v110`（UI 优化、辅助导航、撤销/失败清理）；旧 `docs/palette/ios` 已改名，避免 gitignore 误伤。`*.miora` 工具产物已加入 `.gitignore`，不入库。
9. **根目录临时截图** `screenshot-*.png` 已加入 `.gitignore`，不要入库。

---

## 六、验证与发布流程

> **📌 V0.8.3 发布记录（2026-11-28）**
> 已执行：`git commit` → `git push origin main`（`ae1f70d`）→ gh-pages 用临时 worktree 同步
> `dist/`（保留 `.nojekyll`）→ `971324e` → 推送。已核验 `raw.githubusercontent.com` 的
> `APP_VERSION = '0.8.3'` 与 Pages 的 `CACHE = 'audio-merge-lab-v0.8.3'`。
> WorkBuddy 补发于 2026-11-28 04:19 完成：用户明确要求「单独上传一次 WorkBuddy 链接」，
> 执行 `workbuddy_sites_deploy`（dist，audio-merge-lab，userAskedToPublish=true）。部署返回成功，
> 绕过缓存抓取线上 `sw.js` 确认 `CACHE = 'audio-merge-lab-v0.8.3'`；URL 与 sharecode 未变。
> 用户此前一度要求「不上传 GitHub」，随后明确改为发布，已按后者执行；今后仍遵循「外部发布需当次明确指令」。

### 测试
```bash
npm test          # build + core(87) + mp3(12) + serve + ui(56)，全过才算 OK
npm run verify    # 再加 python test/verify_wav.py 校验 WAV 输出
```
### 端到端（真实 Edge，`playwright-core` 已在 node_modules）
每次临时写脚本到 `.workbuddy/tmp-xxx/`，起 127.0.0.1 静态服务加载 `dist/`，验证后删除临时目录。
已覆盖过的场景：重复×10→30 段、随机排序、剪切/复制/删除、合成 WAV、主题三态与刷新保持、UA 矩阵、复制链接成功/失败降级、解码中删除、损坏 MP3、m4a 并发、连续 6 次合成结果保留。
**注意**：以上均为 UA 模拟，非真机；真机测试仍未做。

### 发布（需用户当次明确指令）
1. 提交 + push `main`（`git add -A && git commit && git push origin main`）
2. gh-pages：`git worktree add --detach <临时目录> origin/gh-pages` → 除 `.git` 与 `.nojekyll` 外清空 → `cp -r dist/* .` → commit → `git push origin HEAD:gh-pages` → `git worktree remove` → `git branch -f gh-pages origin/gh-pages`
3. WorkBuddy：在含部署通道的环境执行 `workbuddy_sites_deploy`，directory=`dist`，action=deploy，domainPrefix=`audio-merge-lab`，`userAskedToPublish=true`（sharecode 不变）
4. 核验：`raw.githubusercontent.com/<owner>/<repo>/main/src/audio-core.js` 的 `APP_VERSION`、Pages 的 `sw.js` 缓存名；Pages 构建有数十秒延迟，带 `?t=<时间戳>` 复查

---

## 七、待办清单

- [x] **全面代码审查**：三分支审完，修 5 处（详见第二节与 CHANGELOG）。
- [x] V0.8.3 提交、push main、同步 gh-pages（`ae1f70d` / `971324e`）。
- [x] V1.0.0 提交、push main（`371b5f5`）、同步 gh-pages（`de4eeb0`）、WorkBuddy 部署（2026-12-19，sharecode 不变）。
- [x] V1.1.0 提交、push main（`e879838`）、同步 gh-pages（`e9e4e15`）、WorkBuddy 部署；两份审查日志与 v110 截图入库（2026-12-19）。
- [x] **WorkBuddy 重新部署**（2026-11-28 04:19 完成，sharecode 不变，线上 `sw.js` 已核验 v0.8.3）。
- [ ] 复审契约补齐：多 ASC 的 m4a 混导端到端（需非分片 m4a 素材）与 `.aac` 裸流导入。
- [ ] 真机测试：Android 微信/QQ 实际 WebView 的剪贴板权限、菜单文案、遮罩滚动、键盘弹出、刘海安全区；iOS/低端安卓的导入速度与内存峰值。
- [ ] 单个长 AAC（如 40 分钟 m4a）解码仍在主线程，若要提速需搬进 Worker（结构性改动，未做）。
- [x] `docs/HANDOFF.md` 已入库（`a1403aa` 起，本版同步到 V1.1.0）；`tools/github-push.js` 回退清单已登记 v100 截图。
- [ ] 根目录 `screenshot-20261120-182221.png` 已被 `.gitignore` 覆盖，可留可删。

## 八、用户协作偏好（来自长期记忆）

直接有用、少客套；可独立判断但重大操作先报告；优先自主读文件/查上下文/搜索证据再提问；保护隐私，不擅自外部操作；不发半成品；严格区分事实与推测；遇到证据不足/环境不一致/风险超预期时暂停并报告。
