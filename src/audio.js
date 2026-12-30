// 程序化音效 (procedural WebAudio): 战鼓、投石机、马蹄、金属碰撞、碎石、铜锣
// 录制音效 (recorded clips, base64 inlined by build.js): 惨叫 — procedural synthesis could not fake a human cry
import { CLIPS } from './sfxdata.js';
export class Sfx {
  constructor() { this.ctx = null; this.muted = localStorage.getItem('xqbf-mute') === '1'; this.master = null; this.clips = {}; }
  ensure() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); this._loadClips(); return this.ctx; }
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null;
    this.ctx = new AC(); this.master = this.ctx.createGain(); this.master.gain.value = this.muted ? 0 : 0.7;
    const comp = this.ctx.createDynamicsCompressor(); this.master.connect(comp); comp.connect(this.ctx.destination);
    this.noiseBuf = this.ctx.createBuffer(1, this.ctx.sampleRate * 1.5, this.ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this._loadClips();
    return this.ctx;
  }
  // decode the inlined mp3s once, in the background: the first few kills may still fall back to the synth
  _loadClips() {
    if (this._clips) return; this._clips = true;
    const ctx = this.ctx; if (!ctx) return;
    for (const [name, urls] of Object.entries(CLIPS)) {
      this.clips[name] = urls.map(() => null);
      urls.forEach((u, i) => fetch(u).then((r) => r.arrayBuffer())
        .then((b) => new Promise((res, rej) => ctx.decodeAudioData(b, res, rej)))
        .then((buf) => { this.clips[name][i] = buf; }).catch(() => {}));
    }
  }
  // 山谷回声: 三路带反馈的延迟（0.115 / 0.19 / 0.34 s，各自低通 2200 / 1400 / 900 Hz 逐层变暗），模拟两侧山壁
  // 依次返回的“咚—咚——”。所有回音汇到一条 wet 母线，再接 master，所以静音时一起静音。
  // 延迟必须放在反馈环里，否则增益乘起来会自激；反馈系数都取 0.42 以下，衰减干净。
  _space(ctx = this.ctx, dest = this.master) {
    if (this.spaceIn && ctx === this.ctx) return this.spaceIn;
    const wet = ctx.createGain(); wet.gain.value = 0.9; wet.connect(dest);
    const bus = ctx.createGain(); bus.gain.value = 1;
    if (ctx === this.ctx) this.spaceIn = bus;
    for (const [t, fb, hz, lvl] of [[0.115, 0.5, 2400, 1], [0.21, 0.46, 1500, 0.8], [0.36, 0.4, 1000, 0.6], [0.62, 0.34, 700, 0.4]]) {
      const d = ctx.createDelay(2), lp = ctx.createBiquadFilter(), g = ctx.createGain(), mix = ctx.createGain();
      d.delayTime.value = t; lp.type = 'lowpass'; lp.frequency.value = hz; g.gain.value = fb; mix.gain.value = lvl;
      bus.connect(d); d.connect(lp); lp.connect(g); g.connect(d);  // the loop itself (delayed, so it cannot run away)
      lp.connect(mix); mix.connect(wet);
    }
    return bus;
  }
  // route a finished voice into the valley: `amt` is the send level (0 = dry, 1 = as wet as the bus allows)
  _send(node, amt) { if (!amt) return; const s = this.ctx.createGain(); s.gain.value = amt; node.connect(s); s.connect(this._space()); }
  playSample(name, gain = 0.55, rate = 1, send = 0) {
    const list = this.clips && this.clips[name]; if (!list) return false;
    const bufs = list.filter(Boolean); if (!bufs.length) return false;
    const src = this.ctx.createBufferSource(), g = this.ctx.createGain();
    src.buffer = bufs[(Math.random() * bufs.length) | 0]; src.playbackRate.value = rate; g.gain.value = gain;
    src.connect(g); g.connect(this.master); this._send(g, send); src.start();
    return true;
  }
  // 应喏 per arm: each piece type answers with its own line, so you can tell what you just picked by ear
  // (车 弓箭手在 / 马 骑兵在 / 炮 炮兵在 / 兵 步兵在 / 士 保卫主帅 / 象 相爷在). Falls back to the generic 末将在.
  ackFor(type) {
    if (this.muted || !this.ensure()) return;
    const n = { 2: 'guard', 3: 'elephant', 4: 'knight', 5: 'rook', 6: 'cannon', 7: 'pawn' }[type];
    if (n && this.playSample('ack_' + n, 0.66, 0.97 + Math.random() * 0.06)) return;
    this.play('ack');
  }
  // 战场底噪: 不再有背景音乐，改用零星的号角与战鼓从远处传来。每隔 7-19 秒随机来一记，音量压低，
  // 像是战场四周的营地与山坡上有人在呼应，而不是背景乐在循环。
  startAmbience() {
    if (this.amb) return; const ctx = this.ensure(); if (!ctx) return;
    this.amb = { timer: 0 };
    const tick = () => {
      const r = Math.random();
      if (r < 0.45) this.playSample('horn_b', 0.2, 0.95 + Math.random() * 0.1, 0.85);    // 远处一声长号，湿声最多
      else if (r < 0.8) this.playSample('drum_call', 0.17, 0.97 + Math.random() * 0.06, 0.5); // 战鼓三通
      else this.playSample('drum_roll', 0.15, 1, 0.4);                                   // 鼓点滚奏
      this.amb.timer = setTimeout(tick, 7000 + Math.random() * 12000);
    };
    this.amb.timer = setTimeout(tick, 3000 + Math.random() * 5000);
  }
  stopAmbience() { if (!this.amb) return; clearTimeout(this.amb.timer); this.amb = null; }
  setMuted(m) { this.muted = m; localStorage.setItem('xqbf-mute', m ? '1' : '0'); if (this.master) this.master.gain.value = m ? 0 : 0.7; }
  _env(node, t, a, peak, dec) { const g = this.ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + a + dec); node.connect(g); g.connect(this.master); return g; }
  _osc(type, f0, f1, t, dur, peak) { const o = this.ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f0, t); if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur); this._env(o, t, 0.005, peak, dur); o.start(t); o.stop(t + dur + 0.05); return o; }
  _noise(t, dur, peak, type = 'lowpass', freq = 800, q = 0.7) { const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf; const f = this.ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q; s.connect(f); this._env(f, t, 0.004, peak, dur); s.start(t, Math.random()); s.stop(t + dur + 0.05); return s; }
  play(name, delay = 0) {
    if (this.muted || !this.ensure()) return; const t = this.ctx.currentTime + delay;
    switch (name) {
      case 'drum': this._osc('sine', 120, 48, t, 0.45, 0.9); this._noise(t, 0.12, 0.35, 'lowpass', 400); break;
      case 'select': this._osc('triangle', 660, 520, t, 0.08, 0.15); break;
      case 'step': this._noise(t, 0.06, 0.12, 'lowpass', 500); break;
      case 'hoof': for (let i = 0; i < 6; i++) { const tt = t + i * 0.11 + (i % 2) * 0.03; this._noise(tt, 0.05, 0.3, 'bandpass', 900 + Math.random() * 300, 3); this._osc('sine', 180, 90, tt, 0.05, 0.25); } break;
      case 'roll': this._noise(t, 0.7, 0.25, 'lowpass', 220); for (let i = 0; i < 5; i++) this._noise(t + i * 0.13, 0.04, 0.15, 'bandpass', 700, 4); break;
      case 'stomp': this._osc('sine', 70, 30, t, 0.6, 1.0); this._noise(t, 0.4, 0.5, 'lowpass', 250); break;
      case 'thunk': this._osc('sine', 90, 40, t, 0.3, 0.9); this._noise(t, 0.2, 0.6, 'lowpass', 600); this._osc('square', 300, 120, t, 0.08, 0.12); break;
      case 'whoosh': { const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf; const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 2; f.frequency.setValueAtTime(400, t); f.frequency.exponentialRampToValueAtTime(1800, t + 0.45); f.frequency.exponentialRampToValueAtTime(500, t + 0.9); s.connect(f); this._env(f, t, 0.15, 0.25, 0.8); s.start(t); s.stop(t + 1.1); break; }
      case 'crash': this._noise(t, 0.6, 0.9, 'lowpass', 1500); this._osc('sine', 80, 30, t, 0.5, 0.9); for (let i = 0; i < 6; i++) this._noise(t + 0.05 + Math.random() * 0.4, 0.05, 0.25, 'bandpass', 1500 + Math.random() * 2000, 5); break;
      case 'clash': for (const f of [1210, 1730, 2480, 3170]) this._osc('triangle', f, f * 0.98, t, 0.35, 0.12); this._noise(t, 0.08, 0.4, 'highpass', 3000); break;
      case 'thrust': this._noise(t, 0.12, 0.3, 'bandpass', 2400, 2); this._osc('triangle', 1600, 1500, t + 0.08, 0.2, 0.1); break;
      case 'twang': { const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf; const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 6; f.frequency.setValueAtTime(1100, t); f.frequency.exponentialRampToValueAtTime(320, t + 0.16); s.connect(f); this._env(f, t, 0.04, 0.16, 0.55); s.start(t); s.stop(t + 0.22); this._osc('square', 420, 260, t, 0.09, 0.13); } break;
      case 'fall': this._noise(t, 0.35, 0.4, 'lowpass', 500); this._osc('sine', 110, 50, t + 0.1, 0.3, 0.4); break;
      // 战鼓: two deep hits on the strike, the second answered a beat later
      case 'wardrum': this._osc('sine', 96, 40, t, 0.5, 0.95); this._noise(t, 0.18, 0.4, 'lowpass', 320);
        this._osc('sine', 88, 36, t + 0.13, 0.42, 0.68); this._noise(t + 0.13, 0.14, 0.3, 'lowpass', 280);
        this._osc('sine', 76, 34, t + 0.30, 0.55, 0.5); break;
      // 录制的战鼓/号角 (Mixkit, see assets/sfx/README.md): the heavy drum under a strike, the drum call and the roll
      case 'drumhit': if (this.playSample('drum_hit', 0.55, 0.95 + Math.random() * 0.1, 0.3)) break;
        this.play('wardrum'); break;
      case 'drumcall': if (this.playSample('drum_call', 0.4, 0.96 + Math.random() * 0.08, 0.45)) break;
        this.play('wardrum'); break;
      case 'drumroll': if (this.playSample('drum_roll', 0.38, 1, 0.4)) break;
        this.play('wardrum'); break;
      // 号角: recorded brass first (two takes, slight random rate), the synthesised horn only until they decode
      case 'horn': if (this.playSample('horn', 0.5, 0.94 + Math.random() * 0.12, 0.6)) break; {
        const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1350; lp.Q.value = 1.1;
        const g = this.ctx.createGain();
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.26, t + 0.13);
        g.gain.exponentialRampToValueAtTime(0.2, t + 0.75); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.25);
        lp.connect(g); g.connect(this.master); this._send(g, 0.5);
        const base = 98 * (0.97 + Math.random() * 0.06);
        for (const [mul, lvl, det] of [[1, 1, 0], [1.006, 0.8, 0], [1.5, 0.6, 4], [2, 0.4, -5]]) {
          const o = this.ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = base * mul; o.detune.value = det;
          const og = this.ctx.createGain(); og.gain.value = lvl; o.connect(og); og.connect(lp); o.start(t); o.stop(t + 1.3);
        }
        this._osc('sine', 62, 44, t, 0.55, 0.34);
        break;
      }
      // 惨叫: the recorded male death cry (two takes, slight random rate) — falls back to the old synth until it decodes
      case 'scream': if (this.playSample('scream', 0.5, 0.93 + Math.random() * 0.14)) break;
        { const f0 = 560, f1 = 205, seg = 0.075, n = 6;
        for (let i = 0; i < n; i++) { const a = i / n, b = (i + 1) / n, vib = i % 2 ? 34 : -34;
          this._osc('sawtooth', f0 + (f1 - f0) * a + vib, f0 + (f1 - f0) * b + vib * 0.4, t + i * seg, seg * 1.25, 0.16); }
        this._noise(t, 0.42, 0.22, 'bandpass', 1500, 2.2); this._osc('triangle', 640, 250, t, 0.4, 0.1); break; }
      // 末将在：the recorded acknowledgement when you pick up one of your own pieces
      case 'ack': if (this.playSample('ack', 0.62, 0.97 + Math.random() * 0.06)) break;
        this._osc('triangle', 320, 250, t, 0.16, 0.1); break;
      // 出战！：the general's order voice before a piece steps out
      case 'order': if (this.playSample('order', 0.66, 0.96 + Math.random() * 0.08)) break;
        this._osc('sine', 180, 120, t, 0.2, 0.25); this.play('wardrum', 0.02); break;
      // 战马悲嘶
      case 'neigh': for (let i = 0; i < 4; i++) this._osc('sawtooth', 700 + i * 45, 315 - i * 28, t + i * 0.1, 0.16, 0.13);
        this._noise(t, 0.36, 0.2, 'bandpass', 1900, 3); break;
      // 象鸣
      case 'trumpet': this._osc('sawtooth', 215, 128, t, 0.7, 0.3); this._osc('square', 322, 198, t + 0.05, 0.6, 0.1);
        this._noise(t, 0.4, 0.18, 'bandpass', 900, 1.4); break;
      case 'check': this._osc('sawtooth', 220, 220, t, 0.25, 0.12); this._osc('sawtooth', 330, 330, t + 0.18, 0.35, 0.12); this.play('drum'); this.play('drum', 0.18); break;
      // 嗖——箭矢离弦：一段快速下滑的带通噪声（空气被劈开），加一点高频风声尾巴；连发时调用处错开时间
      case 'arrow': {
        const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf;
        const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.4;
        f.frequency.setValueAtTime(2600 + Math.random() * 300, t);
        f.frequency.exponentialRampToValueAtTime(780, t + 0.3);
        s.connect(f); this._env(f, t, 0.015, 0.5, 0.3); s.start(t, Math.random()); s.stop(t + 0.34);
        const w = this.ctx.createBufferSource(); w.buffer = this.noiseBuf;
        const hf = this.ctx.createBiquadFilter(); hf.type = 'highpass'; hf.frequency.value = 3200;
        w.connect(hf); this._env(hf, t + 0.02, 0.03, 0.12, 0.34); w.start(t + 0.02, Math.random()); w.stop(t + 0.4);
        this._osc('sine', 1750, 520, t, 0.09, 0.05);
        break;
      }
      case 'gong': for (const f of [110, 166, 223, 331, 447]) this._osc('sine', f * 1.02, f, t, 3.2, 0.18); this._noise(t, 0.3, 0.2, 'bandpass', 600, 1); break;
      case 'error': this._osc('square', 200, 160, t, 0.12, 0.08); break;
      case 'notify': this._osc('sine', 880, 880, t, 0.12, 0.15); this._osc('sine', 1320, 1320, t + 0.1, 0.18, 0.12); break;
    }
  }
}
