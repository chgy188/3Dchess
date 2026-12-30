// Cut an MP3 by time without re-encoding: walk MPEG frame headers and keep whole frames inside [t0, t1).
// Usage: node tools/cut-mp3.js <in.mp3> <out.mp3> <t0> <t1>
const fs = require('fs');

const BITRATES = {  // kbps, by MPEG version + layer index (1 = Layer III)
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

function frames(buf) {
  const out = [];
  let p = 0;
  if (buf.toString('latin1', 0, 3) === 'ID3') {           // skip ID3v2 (syncsafe size + 10 byte header)
    p = 10 + ((buf[6] << 21) | (buf[7] << 14) | (buf[8] << 7) | buf[9]);
  }
  while (p + 4 <= buf.length) {
    if (buf[p] !== 0xff || (buf[p + 1] & 0xe0) !== 0xe0) { p++; continue; }  // resync on the 11 bit frame sync
    const verBits = (buf[p + 1] >> 3) & 3;                 // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
    const layer = (buf[p + 1] >> 1) & 3;                   // 1 = Layer III
    const bri = (buf[p + 2] >> 4) & 15, sri = (buf[p + 2] >> 2) & 3, pad = (buf[p + 2] >> 1) & 1;
    if (layer !== 1 || bri === 0 || bri === 15 || sri === 3) { p++; continue; }
    const table = verBits === 3 ? BITRATES[1] : BITRATES[2];
    const kbps = table[bri];
    const sr = RATES[verBits][sri];
    const samples = verBits === 3 ? 1152 : 576;
    const size = Math.floor((samples / 8) * kbps * 1000 / sr) + pad;
    if (size <= 4 || p + size > buf.length) break;
    out.push({ start: p, end: p + size, dur: samples / sr });
    p += size;
  }
  return out;
}

const [inp, outp, a0, a1] = process.argv.slice(2);
if (!inp || !outp) { console.error('usage: node tools/cut-mp3.js in.mp3 out.mp3 t0 t1'); process.exit(1); }
const buf = fs.readFileSync(inp);
const fs0 = frames(buf);
const t0 = +(a0 || 0), t1 = a1 ? +a1 : Infinity;
const picked = [];
let t = 0;
for (const f of fs0) {
  const mid = t + f.dur / 2;
  if (mid >= t0 && mid < t1) picked.push(f);
  t += f.dur;
}
if (!picked.length) { console.error('no frames in window'); process.exit(2); }
fs.writeFileSync(outp, Buffer.concat(picked.map((f) => buf.subarray(f.start, f.end))));
const kept = picked.reduce((a, f) => a + f.dur, 0);
console.log(`${inp} -> ${outp}  ${t.toFixed(2)}s total, kept ${kept.toFixed(2)}s (${picked.length} frames), ${fs.statSync(outp).size} bytes`);
