# Audio Merge Lab 项目交接文档

> 生成时间：2026-11-28　｜　版本权威值：`src/audio-core.js` 的 `APP_VERSION`
> 用途：让接手者在陌生会话里能直接接着干，不必重新摸索上下文。

---

## 一、当前状态快照（最重要）

| 项目 | 状态 |
| --- | --- |
| 工作区/分支 | `D:\workbuddyhuacunwenjianjjia\音频合成（新）`，分支 `main` |
| 已提交 HEAD | `b31b1ea` = V0.8.2，已推送 `origin/main` |
| 线上 Pages | `057c445`（gh-pages 分支），V0.8.2 |
| 线上 WorkBuddy | https://audio-merge-lab.app.workbuddy.host/?sharecode=D4YMBOSNDJ ，V0.8.2 |
| GitHub Pages | https://leasurey.github.io/audio-merge-lab/ ，V0.8.2 |
| **工作区改动** | **V0.8.3「导入提速」+ 复审修补**，7 个文件，+440/−61，未提交、未部署 |
| 本地版本 | `APP_VERSION = 0.8.3`、`package.json version = 0.8.3`（已改，随未提交改动） |
| 测试基线 | `npm test` 全过：核心 87 / MP3 12 / UI 56（含 test/serve.test.js） |

**一句话结论**：代码已到 V0.8.3 且测试通过、复审完成并修补 5 处缺陷，但只有 V0.8.2 在 GitHub 与两个线上入口；V0.8.3 尚未提交、未推送、未部署。

### 未提交改动清单

| 文件 | 改动 |
| --- | --- |
| `src/app.js` | +199/−46：两路并发解码、WAV 头时长、渲染合并、WASM 锁、MP4 时长下限保护；复审修补（渲染队列撤销、AAC 按 ASC 分键、校正时长公式、释放后采样率、复制上限） |
| `src/audio-core.js` | +66/−1：新增 `wavDurationSec()` 并导出；复审加头自洽检查 |
| `test/core.test.js` | +68：7 项 `wavDurationSec` 测试（含 2 项头自洽） |
| `test/ui.test.js` | +55：1 项并发/渲染契约 + 1 项复审契约 |
| `CHANGELOG.md` | +78：V0.8.3 条目含「复审修补」小节 |
| `README.md` | +3/−1：版本号与导入说明 |
| `package.json` | +1/−1：版本 0.8.3 |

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
| V0.8.3 | 导入提速（**当前未提交**）：WAV 头时长、两路并发解码、渲染合并、WASM 锁、fMP4 时长下限保护；复审修补 5 处（结果丢失、AAC 按 ASC 分键、校正时长公式、WAV 头自洽、释放后采样率） |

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
8. **截图目录**：`docs/palette/v080`（双主题七类页面）、`docs/palette/v082`（强提示明暗+360）；旧 `docs/palette/ios` 已改名，避免 gitignore 误伤。
9. **根目录临时截图** `screenshot-*.png` 已加入 `.gitignore`，不要入库。

---

## 六、验证与发布流程

> **⛔ 发布禁令（用户 2026-11-28 明确指令）：不得上传 GitHub。**
> 包含但不限于：`git push`（main / gh-pages）、`tools/github-push.js`、创建或更新仓库与 Release。
> 代码改动只留在本地工作区；下一次会话接手时同样生效，除非用户再次明确撤销。
> 下方「发布」流程仅作历史记录保留，**执行前必须先获得用户当次的明确许可**。

### 测试
```bash
npm test          # build + core(87) + mp3(12) + serve + ui(56)，全过才算 OK
npm run verify    # 再加 python test/verify_wav.py 校验 WAV 输出
```
### 端到端（真实 Edge，`playwright-core` 已在 node_modules）
每次临时写脚本到 `.workbuddy/tmp-xxx/`，起 127.0.0.1 静态服务加载 `dist/`，验证后删除临时目录。
已覆盖过的场景：重复×10→30 段、随机排序、剪切/复制/删除、合成 WAV、主题三态与刷新保持、UA 矩阵、复制链接成功/失败降级、解码中删除、损坏 MP3、m4a 并发、连续 6 次合成结果保留。
**注意**：以上均为 UA 模拟，非真机；真机测试仍未做。

### 发布（已冻结，见上方禁令；原文仅作记录）
1. 提交 + push `main`（`git add -A && git commit && git push origin main`）
2. gh-pages：`git worktree add --detach /tmp/aml-ghp origin/gh-pages` → 清空旧产物 → `cp -r dist/.` → commit → push → 删除 worktree
3. WorkBuddy：`workbuddy_sites_deploy`，directory=`dist`，action=deploy，domainPrefix=`audio-merge-lab`，`userAskedToPublish=true`（sharecode 不变）
4. 用 WebFetch 核对两处 `sw.js` 的 `CACHE_NAME` 是否含新版本号

---

## 七、待办清单

- [x] **全面代码审查**：三分支审完，修 5 处（详见第二节与 CHANGELOG）。
- [ ] ~~V0.8.3 提交、push main、同步 gh-pages~~ → **禁止上传 GitHub**（用户指令）；本地是否提交待定。
- [ ] 复审契约补齐：多 ASC 的 m4a 混导端到端（需非分片 m4a 素材）与 `.aac` 裸流导入。
- [ ] 真机测试：Android 微信/QQ 实际 WebView 的剪贴板权限、菜单文案、遮罩滚动、键盘弹出、刘海安全区；iOS/低端安卓的导入速度与内存峰值。
- [ ] 单个长 AAC（如 40 分钟 m4a）解码仍在主线程，若要提速需搬进 Worker（结构性改动，未做）。
- [ ] `docs/HANDOFF.md` 仍未进 `tools/github-push.js` 白名单；若提交需决定入库或删除。
- [ ] 根目录 `screenshot-20261120-182221.png` 已被 `.gitignore` 覆盖，可留可删。

## 八、用户协作偏好（来自长期记忆）

直接有用、少客套；可独立判断但重大操作先报告；优先自主读文件/查上下文/搜索证据再提问；保护隐私，不擅自外部操作；不发半成品；严格区分事实与推测；遇到证据不足/环境不一致/风险超预期时暂停并报告。
