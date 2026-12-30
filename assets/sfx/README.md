# 音效素材

`build.js` 会把这里的音频以 base64 data URI 的形式内联进 `index.html`（模块 `app/sfxdata.js`），所以发布物仍是单文件、可 file:// 打开。

| 文件 | 用途 | 来源 | 许可 |
| --- | --- | --- | --- |
| `scream_a.mp3` | 人形棋子被杀的惨叫（take A） | Mixkit — “Male falling scream”（#392），https://mixkit.co/free-sound-effects/scream/ | Mixkit Free Sound Effects License：可免费用于商用项目，无需署名 |
| `scream_b.mp3` | 同上（take B） | Mixkit — “Falling male scream”（#391），同上 | 同上 |
| `ack.mp3` | 帅被选中时的应喏「末将在」 | 早期录制素材（见 git 历史） | 项目内部使用 |
| `order.mp3` | 将帅发令「出战」 | 同上 | 项目内部使用 |
| `ack_rook.mp3` | 车应喏「弓箭手在」 | 语音合成（豆包文生音频）后经 ffmpeg 裁剪、归一化 | 项目内部使用 |
| `ack_knight.mp3` | 马「骑兵在」 | 同上 | 同上 |
| `ack_cannon.mp3` | 炮「炮兵在」 | 同上 | 同上 |
| `ack_pawn.mp3` | 兵「步兵在」 | 同上 | 同上 |
| `ack_guard.mp3` | 士「保卫主帅」 | 同上 | 同上 |
| `ack_elephant.mp3` | 象「相爷在」 | 同上 | 同上 |
| `horn_a.mp3` | 吃子/交战号角（短，一拍越过鼓声） | Mixkit — “Horns of vengeance” (#973)，https://mixkit.co/free-sound-effects/horn/ | Mixkit Free Sound Effects License：可免费商用，无需署名 |
| `horn_b.mp3` | 远处长号（环境零星吹响） | Mixkit — “Cinematic trailer apocalypse horn” (#722)，同上 | 同上 |
| `drum_call.mp3` | 战鼓三通（吃子起手 / 环境） | Mixkit — “Drums of war call” (#351)，https://mixkit.co/free-sound-effects/war/ | 同上 |
| `drum_roll.mp3` | 鼓点滚奏（环境，也用于佯攻前奏） | Mixkit — “Drum Roll” (#549)，https://mixkit.co/free-sound-effects/drum/ | 同上 |
| `drum_hit.mp3` | 单记重鼓（兵刃命中那一下） | Mixkit — “Drums of war” (#2786)，https://mixkit.co/free-sound-effects/war/ | 同上 |

六条“应喏”是分开录制的独立素材（每条约 0.6–0.9 s，单声道 22.05 kHz / 64 kbps，已做首尾静音裁剪、响度归一化到 -14 LUFS 并加 10 ms 淡入），由 `Sfx.ackFor(type)` 按棋子类型选择，想换词或换音色只需替换同名文件后重新 `node build.js`。若某条听起来不像“军汉喝应”，直接重生成即可，不影响其他条。

两份都是原素材的前 1.9 s，已用 ffmpeg 做单声道、32 kHz、72 kbps、淡入淡出与响度归一化（约 -15 dBFS 均值，峰值 -4.6 dBFS）。运行时随机取其中一份并做 ±7% 变速，避免同一个死亡音重复得太刺耳。

合成音（马嘶、象鸣、金属碰撞、箭矢、脚步等）仍在 `src/audio.js` 里程序化生成，不占用素材文件；`wardrum` 保留为录制鼓解码完成前的兜底。

## 号角与战鼓（2026-12-30 新增）

背景音乐已去掉（60 秒一循环，听两遍就单调）。现在只有“零星事件”：每隔 7–19 秒随机来一记远处号角 / 战鼓三通 / 鼓点滚奏（`Sfx.startAmbience()`），每次吃子自带号角 + 三通鼓，命中瞬间再补一记重鼓。

五条素材全部来自 Mixkit 的免费音效库（Mixkit Free Sound Effects License：可商用、免署名）。原始 mp3 为 128 kbps 立体声，用 `tools/cut-mp3.js` 按 MP3 帧边界截取所需片段（不重编码、不掉音质）：

```bat
node tools/cut-mp3.js 原文件.mp3 输出.mp3 起点 终点
```

- `horn_a`：原 2.01 s 取 0.06–1.75 s
- `horn_b`：原 3.21 s 取 0.05–2.30 s
- `drum_call`：原 10.27 s 取 0–3.40 s
- `drum_roll`：原 4.57 s 取 0.42–2.35 s
- `drum_hit`：原 5.09 s 取 0–1.60 s

合计约 325 KB，base64 内联后 `index.html` 约 2.06 MB。想换素材只需替换同名文件再 `node build.js`。

### 山谷回声（同日追加）

号角和战鼓现在都过一条“山谷回声”母线（`Sfx._space()`）：四路带反馈的延迟 `0.115 / 0.21 / 0.36 / 0.62 s`，反馈 `0.5 / 0.46 / 0.4 / 0.34`，每路逐级低通 `2400 / 1500 / 1000 / 700 Hz`，混入比例 `1 / 0.8 / 0.6 / 0.4`。听感上是先贴着脸一下近墙反射，随后一层层变暗、越来越远，到 2.8 s 左右彻底消失（实测 RMS：0.108 → 0.041 → 0.009 → 0.0015 → 0.0002）。

送多湿由调用处决定：吃子号角 `0.6`、战鼓三通 `0.45`、重鼓与滚奏 `0.4`、环境里的远处长号 `0.85`（最空）。金属碰撞、箭矢、脚步这些**合成**音故意不送回声，否则整局都像在洞里打。想调“山谷多大”就改 `_space()` 里那张四行参数表，`fb` 不要超过 0.55，否则会自激啸叫。
