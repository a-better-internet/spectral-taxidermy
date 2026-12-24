// Acceptance tests for SPEC.md section 5, run in headless Chromium via Playwright.
// Usage: node tests/acceptance.cjs            (all)
//        node tests/acceptance.cjs AC1 AC9    (subset)
// Timing thresholds are relaxed x2 for software GL in the cloud container (SPEC Q15).
'use strict';
const path = require('path');
const { chromium } = require('playwright');

const FILE = 'file://' + path.resolve(__dirname, '..', 'index.html');
const only = process.argv.slice(2);

function wavBytes(channels, sr, frames, fill){ // 16-bit PCM
  const dataLen = frames * channels * 2, b = Buffer.alloc(44 + dataLen);
  b.write('RIFF', 0); b.writeUInt32LE(36 + dataLen, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(channels, 22); b.writeUInt32LE(sr, 24);
  b.writeUInt32LE(sr * channels * 2, 28); b.writeUInt16LE(channels * 2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(dataLen, 40);
  for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++)
    b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, fill(i, c))) * 32767), 44 + (i * channels + c) * 2);
  return b;
}

// Helpers injected into the page.
const HELPERS = `
window.T = {
  rms(x, a = 0, b = x.length){ let s = 0; for (let i = a; i < b; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, b - a)); },
  db(v){ return 20 * Math.log10(v + 1e-20); },
  goertzel(x, a, b, hz){ const w = 2 * Math.PI * hz / 48000; let re = 0, im = 0;
    for (let i = a; i < b; i++){ const h = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i - a) / (b - a)); re += x[i] * h * Math.cos(w * i); im -= x[i] * h * Math.sin(w * i); }
    return Math.hypot(re, im); },
  peakHz(x, a, b, lo, hi, step = 1){ let best = 0, bh = lo; for (let f = lo; f <= hi; f += step){ const g = T.goertzel(x, a, b, f); if (g > best){ best = g; bh = f; } }
    let lo2 = bh - step, best2 = 0, bh2 = bh; for (let f = lo2; f <= bh + step; f += 0.1){ const g = T.goertzel(x, a, b, f); if (g > best2){ best2 = g; bh2 = f; } } return bh2; },
  equal(a, b){ if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !(isNaN(a[i]) && isNaN(b[i]))) return false; return true; },
  sleep(ms){ return new Promise(r => setTimeout(r, ms)); },
};`;

const tests = {
  async AC1(page){
    return page.evaluate(async () => {
      const out = [];
      for (const preset of ['default', 'transient', 'tonal']){
        for (const kind of ['sine', 'harmonic', 'burst', 'chirp', 'pink', 'slam']){
          const x = __st.generate(kind);
          await __st.loadFloat32(x, kind);
          if (preset !== 'default') await __st.changePreset(preset);
          const y = await __st.render();
          let e = 0; for (let i = 0; i < x.length; i++){ const d = y[i] - x[i]; e += d * d; }
          const err = T.db(Math.sqrt(e / x.length)) - T.db(T.rms(x));
          out.push({ preset, kind, err: +err.toFixed(1), len: y.length === x.length });
        }
      }
      const worst = Math.max(...out.map(o => o.err));
      return { pass: worst <= -80 && out.every(o => o.len), detail: `worst ${worst.toFixed(1)} dB over ${out.length} cases` };
    });
  },
  async AC2(page){
    return page.evaluate(async () => {
      const x = __st.generate('harmonic'); await __st.loadFloat32(x);
      const r = await __st.exportWav({ fmt: 'pcm24' });
      const dv = new DataView(r.wav); const str = (o) => String.fromCharCode(...new Uint8Array(r.wav, o, 4));
      const n = dv.getUint32(40, true) / 3;
      const ok = str(0) === 'RIFF' && str(8) === 'WAVE' && str(12) === 'fmt ' && dv.getUint16(20, true) === 1 && dv.getUint16(22, true) === 1
        && dv.getUint32(24, true) === 48000 && dv.getUint16(34, true) === 24 && str(36) === 'data' && dv.getUint32(4, true) === r.wav.byteLength - 8;
      let e = 0; for (let i = 0; i < n; i++){ let v = dv.getUint8(44 + i * 3) | (dv.getUint8(45 + i * 3) << 8) | (dv.getInt8(46 + i * 3) << 16); const d = v / 8388607 - r.samples[i]; e += d * d; }
      const q = T.db(Math.sqrt(e / n));
      return { pass: ok && n === x.length && q <= -120, detail: `header ${ok}, samples ${n}/${x.length}, quantisation ${q.toFixed(1)} dBFS` };
    });
  },
  async AC3(page){
    const long = wavBytes(1, 48000, 90 * 48000, (i) => 0.3 * Math.sin(i * 0.05));
    await page.setInputFiles('#fileSpec', { name: 'long.wav', mimeType: 'audio/wav', buffer: long });
    await page.waitForFunction(() => __st.S.loaded && __st.S.specName === 'long.wav' && !__st.S.busy, null, { timeout: 30000 });
    const a = await page.evaluate(() => ({ n: __st.S.len, notice: [...document.querySelectorAll('.banner')].some(b => /truncated/.test(b.textContent)) }));
    const st = wavBytes(2, 44100, 44100, (i, c) => (c ? -1 : 1) * 0.5 * Math.sin(i * 0.03));
    await page.evaluate(() => { __st.S.autoConfirm = true; });
    await page.setInputFiles('#fileSpec', { name: 'stereo.wav', mimeType: 'audio/wav', buffer: st });
    await page.waitForFunction(() => __st.S.specName === 'stereo.wav' && !__st.S.busy, null, { timeout: 30000 });
    const b = await page.evaluate(() => { let m = 0; for (const v of __st.S.specSamples) m = Math.max(m, Math.abs(v)); return { m, len: __st.S.len, orig: __st.S.origRate }; });
    return { pass: a.n === 2880000 && a.notice && b.m < 1e-3 && b.orig === 44100 && Math.abs(b.len - 48000) <= 2,
      detail: `90 s -> ${a.n} samples, notice ${a.notice}; L=-R peak ${b.m.toExponential(1)}; 44.1k -> ${b.len} samples` };
  },
  async AC4(page){
    let pageErr = 0; const h = () => pageErr++; page.on('pageerror', h);
    await page.evaluate(() => { __st.S.autoConfirm = true; document.querySelectorAll('.banner').forEach(b => b.remove()); });
    await page.setInputFiles('#fileSpec', { name: 'corrupt.wav', mimeType: 'audio/wav', buffer: Buffer.from('RIFF....WAVEgarbage-not-audio'.repeat(40)) });
    await page.waitForFunction(() => [...document.querySelectorAll('.banner.err')].length > 0, null, { timeout: 10000 });
    const r = await page.evaluate(async () => { const msg = document.querySelector('.banner.err').textContent; await __st.generateTestSpecimen('sine'); return { msg, ok: __st.S.loaded && __st.S.specName === 'demo-sine' }; });
    page.off('pageerror', h);
    return { pass: r.ok && pageErr === 0 && /could not be decoded/.test(r.msg), detail: r.msg.slice(0, 90) };
  },
  async AC5(page){
    return page.evaluate(async () => {
      const longs = []; const po = new PerformanceObserver((l) => { for (const e of l.getEntries()) longs.push(e.duration); });
      po.observe({ type: 'longtask', buffered: false });
      const x = new Float32Array(60 * 48000); for (let i = 0; i < x.length; i++) x[i] = 0.3 * Math.sin(i * 0.031) + 0.1 * Math.sin(i * 0.17);
      const t0 = performance.now(); await __st.loadFloat32(x); const ms = performance.now() - t0;
      await T.sleep(100); po.disconnect();
      const maxLong = longs.length ? Math.max(...longs) : 0;
      return { pass: ms <= 6000 && maxLong <= 100, detail: `60 s analysed in ${ms.toFixed(0)} ms; longest main-thread task ${maxLong.toFixed(0)} ms (limits 6000 / 100, relaxed x2)` };
    });
  },
  async AC6(page){
    const ctx = page.context();
    const p2 = await ctx.newPage(); await p2.goto(FILE + '?nogl'); await p2.addScriptTag({ content: HELPERS });
    const r = await p2.evaluate(async () => { await __st.ready; await __st.generateTestSpecimen('harmonic'); await T.sleep(200);
      const c = document.getElementById('spec'), g = c.getContext('2d'); const d = g.getImageData(0, 0, c.width, c.height).data; let lit = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 120) lit++;
      return { lit, banner: [...document.querySelectorAll('.banner')].some(b => /Canvas2D/.test(b.textContent)) }; });
    await p2.close();
    const g = await page.evaluate(async () => { await __st.generateTestSpecimen('harmonic'); await T.sleep(200);
      const c = document.getElementById('spec'), gl = c.getContext('webgl2'); if (!gl) return { lit: 0, gl: false };
      const px = new Uint8Array(c.width * c.height * 4); gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
      let lit = 0; for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] > 120) lit++; return { lit, gl: true }; });
    return { pass: g.gl && g.lit > 1000 && r.lit > 1000 && r.banner, detail: `WebGL2 lit px ${g.lit}; Canvas2D fallback lit px ${r.lit}, banner ${r.banner}` };
  },
  async AC7(page){
    return page.evaluate(async () => {
      await __st.generateTestSpecimen('harmonic');
      await __st.loadDonorFloat32(__st.generate('vowel'));
      __st.setActive(0);
      const res = [];
      const pts = [{ t: 0.5, hz: 400 }, { t: 1.2, hz: 900 }, { t: 2.0, hz: 300 }];
      const strokes = [
        ['gain', { gain: -18 }], ['gain', { gmode: 'draw', level: -20 }], ['eraser', {}], ['smear', { smode: 'sustain', axis: 'both' }],
        ['smear', { smode: 'smudge', axis: 'time' }], ['freeze', { extent: 'full' }], ['clone', { pitch: true }], ['graft', { align: 'loop' }],
      ];
      __st.setCloneSource({ t: 0.3, hz: 220 });
      for (const [tool, p] of strokes){
        const before = __st.getLayer(0);
        __st.applyStroke(tool, Object.assign({ size: 80 }, p), pts);
        const after = __st.getLayer(0);
        const changed = !T.equal(before.mag, after.mag);
        await __st.undo(); const u = __st.getLayer(0);
        await __st.redo(); const r = __st.getLayer(0);
        await __st.undo();
        res.push({ tool: tool + (p.smode || p.gmode || ''), changed, undo: T.equal(u.mag, before.mag) && T.equal(u.tag, before.tag), redo: T.equal(r.mag, after.mag) && T.equal(r.tag, after.tag) });
      }
      // lasso delete / keep-only
      __st.selectPolygon([{ t: 0.4, hz: 200 }, { t: 1.6, hz: 200 }, { t: 1.6, hz: 2000 }, { t: 0.4, hz: 2000 }]);
      for (const keep of [false, true]){
        const before = __st.getLayer(0); __st.selectionErase(keep); const after = __st.getLayer(0);
        await __st.undo(); const u = __st.getLayer(0); await __st.redo(); const r = __st.getLayer(0); await __st.undo();
        res.push({ tool: keep ? 'keep-only' : 'delete', changed: !T.equal(before.mag, after.mag), undo: T.equal(u.mag, before.mag), redo: T.equal(r.mag, after.mag) });
      }
      __st.clearSelection();
      const bad = res.filter(r => !(r.changed && r.undo && r.redo));
      return { pass: !bad.length, detail: bad.length ? JSON.stringify(bad) : `${res.length} operations: undo and redo bit-exact` };
    });
  },
  async AC8(page){
    return page.evaluate(async () => {
      await __st.generateTestSpecimen('sine', 3);
      const before = __st.getLayer(0);
      const y0 = await __st.render();
      __st.applyStroke('eraser', { size: 400, tip: 'hard', opacity: 1 }, [{ t: 1.0, hz: 440 }, { t: 1.8, hz: 440 }]);
      const y1 = await __st.render();
      const a = Math.round(1.25 * 48000), b = Math.round(1.55 * 48000);
      const red = T.db(T.rms(y0, a, b)) - T.db(T.rms(y1, a, b));
      // cells far outside the brush are bit-identical: frames before 0.5 s
      const after = __st.getLayer(0), K = __st.S.K, fEnd = Math.floor(0.4 * 48000 / __st.S.H);
      const same = T.equal(before.mag.subarray(0, fEnd * K), after.mag.subarray(0, fEnd * K));
      return { pass: red >= 60 && same, detail: `erased band reduced by ${red.toFixed(1)} dB; untouched cells identical ${same}` };
    });
  },
  async AC9(page){
    return page.evaluate(async () => {
      await __st.generateTestSpecimen('sine', 3);
      const y0 = await __st.render();
      const p = { size: 300, tip: 'hard', opacity: 1, gain: -12, gmode: 'gain' };
      __st.applyStroke('gain', p, [{ t: 0.6, hz: 440 }, { t: 2.4, hz: 440 }]);
      const y1 = await __st.render();
      const a = 1.2 * 48000, b = 1.8 * 48000;
      const g1 = T.db(T.rms(y1, a, b)) - T.db(T.rms(y0, a, b));
      const m1 = __st.getLayer(0).mag;
      await __st.undo();
      __st.applyStroke('gain', p, [{ t: 0.6, hz: 440 }, { t: 2.4, hz: 440 }, { t: 0.6, hz: 440 }, { t: 2.4, hz: 440 }]);
      const same = T.equal(m1, __st.getLayer(0).mag);
      return { pass: Math.abs(g1 + 12) <= 0.5 && same, detail: `level change ${g1.toFixed(2)} dB; repeated passes identical ${same}` };
    });
  },
  async AC10(page){
    return page.evaluate(async () => {
      await __st.generateTestSpecimen('harmonic');
      __st.Player.ensure(); await __st.Player.ctx.resume(); __st.Player.scrubOn = true;
      __st.stats().latency; __st.S && (window.__st.stats_reset = true); window.__st.Player.lastScrubCenter = -1e9;
      const st = __st.statsRaw; st.latency.length = 0;
      for (let i = 0; i < 50; i++){
        const t = 0.3 + i * 0.04;
        __st.applyStroke('gain', { size: 64, gain: -3, gmode: 'gain', tip: 'soft' }, [{ t, hz: 500 }, { t: t + 0.01, hz: 520 }]);
        await T.sleep(60);
      }
      await T.sleep(200);
      __st.Player.scrubOn = false; __st.Player.stop();
      const l = [...st.latency].sort((a, b) => a - b), p95 = l[Math.floor(l.length * 0.95)] || Infinity;
      return { pass: l.length >= 40 && p95 <= 100, detail: `${l.length} swaps, p95 dab->swap ${p95.toFixed(1)} ms, median ${l[l.length >> 1].toFixed(1)} ms (limit 100)` };
    });
  },
  async AC11(page){
    return page.evaluate(async () => {
      await __st.generateTestSpecimen('pink', 10);
      const st = __st.statsRaw; st.dabMs.length = 0;
      const pts = []; for (let i = 0; i < 60; i++) pts.push({ t: 1 + i * 0.12, hz: 300 + 200 * Math.sin(i / 5) + 600 });
      __st.applyStroke('gain', { size: 64, gain: -6, gmode: 'gain' }, pts);
      const d = [...st.dabMs].sort((a, b) => a - b), med = d[d.length >> 1];
      return { pass: med <= 16, detail: `${d.length} dabs, median ${med.toFixed(2)} ms, p95 ${d[Math.floor(d.length * 0.95)].toFixed(2)} ms (limit 16, relaxed x2)` };
    });
  },
  async AC14(page){
    return page.evaluate(async () => {
      await __st.generateTestSpecimen('noise', 0.5);
      const S = __st.S, n = S.F * S.K;
      const rnd = (() => { let a = 7; return () => { a = (a * 1103515245 + 12345) & 0x7fffffff; return a / 0x7fffffff; }; })();
      const modes = ['add', 'multiply', 'max', 'mask', 'add'];
      for (const m of modes) __st.addLayer(m);
      const L = [];
      for (let i = 0; i < S.layers.length; i++){
        const a = new Float32Array(n);
        for (let j = 0; j < n; j++) a[j] = S.layers[i].blend === 'multiply' ? rnd() * 2 : S.layers[i].blend === 'mask' ? rnd() : rnd() * 0.5;
        __st.setLayerMag(i, a); L.push(a);
      }
      const ops = [[2, 'opacity', 0.6], [3, 'opacity', 0.7], [4, 'opacity', 0.5], [1, 'opacity', 0.8], [5, 'mute', true]];
      for (const [i, p, v] of ops) __st.setProp(i, p, v);
      const lay = __st.layers();
      let maxErr = 0;
      for (let j = 0; j < n; j++){
        let C = 0;
        for (let i = 0; i < lay.length; i++){
          const l = lay[i]; if (l.mute || l.blend === 'mask') continue;
          let v = L[i][j]; const m = lay[i + 1];
          if (m && m.blend === 'mask' && !m.mute) v *= 1 + (L[i + 1][j] - 1) * m.opacity;
          const o = l.opacity;
          if (l.blend === 'normal') C = C * (1 - o) + o * v; else if (l.blend === 'add') C += o * v; else if (l.blend === 'max') C = Math.max(C, o * v); else if (l.blend === 'multiply') C *= 1 + (v - 1) * o;
        }
        maxErr = Math.max(maxErr, Math.abs(C - S.comp[j]));
      }
      // solo: only soloed layers count
      __st.setProp(1, 'solo', true); // layer 1 = Add at opacity 0.8; only it counts
      let soloErr = 0; for (let j = 0; j < n; j++) soloErr = Math.max(soloErr, Math.abs(S.comp[j] - 0.8 * L[1][j]));
      // neutral multiply leaves render bit-identical
      await __st.generateTestSpecimen('harmonic');
      const y0 = await __st.render(); __st.addLayer('multiply'); const y1 = await __st.render();
      return { pass: maxErr < 1e-6 && soloErr < 1e-6 && T.equal(y0, y1), detail: `blend max error ${maxErr.toExponential(1)}, solo error ${soloErr.toExponential(1)}, neutral multiply identical ${T.equal(y0, y1)}` };
    });
  },
  async AC15(page){
    return page.evaluate(async () => {
      const x = new Float32Array(4 * 48000);
      for (let i = 0; i < 1.5 * 48000; i++) x[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / 48000) * Math.min(1, i / 480, (1.5 * 48000 - i) / 2400);
      await __st.loadFloat32(x);
      __st.applyStroke('freeze', { extent: 'full', opacity: 1, fade: 4, trim: 0 }, [{ t: 1.0, hz: 440 }, { t: 2.0, hz: 440 }, { t: 3.8, hz: 440 }]);
      const y = await __st.render();
      const w = 2400, lv = [], fq = [];
      for (let a = 1.7 * 48000; a + w <= 3.6 * 48000; a += w){ lv.push(T.db(T.rms(y, a, a + w))); fq.push(T.peakHz(y, a, a + w, 420, 460, 1)); }
      const spread = Math.max(...lv) - Math.min(...lv), fdev = Math.max(...fq.map(f => Math.abs(f - 440)));
      // click check across the original->frozen join
      let dmax = 0; for (let i = 0.9 * 48000; i < 1.3 * 48000; i++) dmax = Math.max(dmax, Math.abs(y[i] - y[i - 1]));
      const dexp = 0.5 * 2 * Math.PI * 440 / 48000;
      return { pass: spread < 1 && fdev <= 2 && dmax < 1.5 * dexp, detail: `level spread ${spread.toFixed(2)} dB, max freq dev ${fdev.toFixed(2)} Hz, max step ${(dmax / dexp).toFixed(2)}x of sine slope` };
    });
  },
  async AC16(page){
    return page.evaluate(async () => {
      await __st.generateTestSpecimen('burst', 3);
      __st.applyStroke('smear', { smode: 'sustain', axis: 'time', size: 1600, tip: 'hard', opacity: 1, length: 4, decay: 1 }, [{ t: 0.45, hz: 1000 }, { t: 2.9, hz: 1000 }]);
      const y = await __st.render();
      const lv = [];
      for (let a = 0.75 * 48000; a + 2400 <= 2.35 * 48000; a += 2400) lv.push(T.db(T.rms(y, a, a + 2400)));
      const spread = Math.max(...lv) - Math.min(...lv);
      const lvl = T.db(T.rms(y, 0.75 * 48000, 2.35 * 48000));
      return { pass: spread < 3 && lvl > -40, detail: `sustained level ${lvl.toFixed(1)} dBFS, envelope spread ${spread.toFixed(2)} dB over the middle 80%` };
    });
  },
  async AC17(page){
    return page.evaluate(async () => {
      const S = __st.S;
      const run = async (align, donorSec) => {
        await __st.generateTestSpecimen('pink', 3);
        await __st.loadDonorFloat32(__st.generate('harmonic', donorSec));
        __st.setActive(0);
        const spec = __st.getLayer(0).mag, donor = __st.getLayer(1).mag;
        __st.applyStroke('graft', { size: 1600, tip: 'hard', opacity: 1, align, lifter: 30 }, [{ t: 0.0, hz: 1000 }, { t: 3.0, hz: 1000 }]);
        const out = S.comp, K = S.K, F = S.F;
        const smooth = (row) => { const M = row.length, r = new Float64Array(M), o = new Float64Array(M); for (let k = 0; k < M; k++) r[k] = Math.log(row[k] + 1e-9); for (let k = 0; k < M; k++){ let s = 0, c = 0; for (let j = Math.max(0, k - 24); j <= Math.min(M - 1, k + 24); j++){ s += r[j]; c++; } o[k] = s / c; } return [r, o]; };
        const corr = (a, b) => { let ma = 0, mb = 0, n = a.length; for (let i = 0; i < n; i++){ ma += a[i]; mb += b[i]; } ma /= n; mb /= n; let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++){ const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; } return sab / Math.sqrt(saa * sbb + 1e-30); };
        let ce = 0, cd = 0, cs = 0, nf = 0;
        const fStart = Math.floor(F * 0.15), fEnd = Math.floor(F * (donorSec < 3 && align === 'aligned' ? (donorSec / 3) * 0.8 : 0.85));
        for (let f = fStart; f < fEnd; f += 4){
          const [ro, eo] = smooth(out.subarray(f * K, f * K + 1000));
          const [rs, es] = smooth(spec.subarray(f * K, f * K + 1000));
          const Fd = S.Fd, m = align === 'aligned' ? f : align === 'stretch' ? Math.min(Fd - 1, Math.floor(f * Fd / F)) : f % Fd;
          const [rd, ed] = smooth(donor.subarray(m * K, m * K + 1000));
          const wo = ro.map((v, i) => v - eo[i]), ws = rs.map((v, i) => v - es[i]), wd = rd.map((v, i) => v - ed[i]);
          ce += corr(eo, es); cs += corr(wo, ws);
          cd += corr(wo, wd); nf++;
        }
        return { env: ce / nf, wDonor: cd / nf, wSpec: cs / nf };
      };
      const a = await run('aligned', 3);
      const st = await run('stretch', 1.5);
      const lp = await run('loop', 1.0);
      const pass = a.env >= 0.9 && a.wDonor > a.wSpec && st.env >= 0.9 && lp.env >= 0.9 && st.wDonor > st.wSpec && lp.wDonor > lp.wSpec;
      return { pass, detail: `aligned: env r=${a.env.toFixed(3)}, whitened r(donor)=${a.wDonor.toFixed(3)} vs r(spec)=${a.wSpec.toFixed(3)}; stretch(short donor) env r=${st.env.toFixed(3)} donor r=${st.wDonor.toFixed(3)}; loop env r=${lp.env.toFixed(3)} donor r=${lp.wDonor.toFixed(3)}` };
    });
  },
  async AC18(page){
    return page.evaluate(async () => {
      await __st.generateTestSpecimen('sine', 4);
      __st.setCloneSource({ t: 1.0, hz: 440 });
      __st.applyStroke('clone', { size: 40, tip: 'hard', opacity: 1, pitch: true, aligned: true, csource: 'composite' }, [{ t: 1.0, hz: 880 }, { t: 3.0, hz: 880 }]);
      const y = await __st.render();
      const a = 1.5 * 48000, b = 2.5 * 48000;
      const f = T.peakHz(y, a, b, 700, 1100, 2);
      const rel = T.db(T.goertzel(y, a, b, f)) - T.db(T.goertzel(y, a, b, 440));
      return { pass: Math.abs(f - 880) <= 5 && rel > -12, detail: `cloned band peak at ${f.toFixed(1)} Hz, ${rel.toFixed(1)} dB re the 440 Hz original` };
    });
  },
  async AC19(page){
    return page.evaluate(async () => {
      await __st.generateTestSpecimen('harmonic', 3);
      __st.applyStroke('smear', { smode: 'sustain', axis: 'both', size: 120, tip: 'hard', diffuse: 4 }, [{ t: 1.0, hz: 600 }, { t: 1.6, hz: 600 }]);
      const e0 = await __st.exportWav({ fmt: 'float32', gl: 0 });
      const e1 = await __st.exportWav({ fmt: 'float32', gl: 16 });
      const ok0 = e0.samples.length === __st.S.len && e1.samples.length === __st.S.len;
      const gi = e1.glInfo; const before = gi.before.reduce((a, b) => a + b, 0), after = gi.after.reduce((a, b) => a + b, 0);
      // samples far from the edited region are bit-identical
      const a = 0, b = Math.round(0.6 * 48000);
      const c = Math.round(2.0 * 48000);
      const same = T.equal(e0.samples.subarray(a, b), e1.samples.subarray(a, b)) && T.equal(e0.samples.subarray(c), e1.samples.subarray(c));
      // cancel
      __st.applyStroke('smear', { smode: 'sustain', axis: 'both', size: 1600, tip: 'hard' }, [{ t: 0.1, hz: 600 }, { t: 2.9, hz: 600 }]);
      const t0 = performance.now(); const pr = __st.exportWav({ fmt: 'float32', gl: 32 });
      await T.sleep(250); const tc = performance.now(); __st.cancelExport(); const r = await pr; const cancelMs = performance.now() - tc;
      return { pass: ok0 && after < before && same && r === null && cancelMs < 500,
        detail: `length ok ${ok0}; GL residual ${before.toFixed(4)} -> ${after.toFixed(4)}; unedited samples (before and after the edit) identical ${same}; cancel in ${cancelMs.toFixed(0)} ms` };
    });
  },
  // Undo of structural operations restores the full state (reviewer gap).
  async AC7b(page){
    return page.evaluate(async () => {
      await __st.generateTestSpecimen('harmonic');
      await __st.loadDonorFloat32(__st.generate('vowel'));
      const snap = () => JSON.stringify(__st.layers()) + '|' + __st.S.comp.reduce((a, v, i) => a + v * ((i % 97) + 1), 0).toFixed(6) + '|' + __st.S.preset + '|' + __st.S.F;
      const s0 = snap(), res = [];
      const L = () => __st.S.layers;
      const ip = () => L().findIndex(l => l.kind === 'paint'), id = () => L().findIndex(l => l.kind === 'donor');
      const ops = [
        ['add', () => __st.addLayer('multiply')],
        ['paint', () => { __st.setActive(ip()); __st.applyStroke('gain', { size: 120, gain: -20 }, [{ t: 0.5, hz: 500 }, { t: 2, hz: 900 }]); }],
        ['opacity', () => __st.setProp(ip(), 'opacity', 0.3)],
        ['unmute donor', () => __st.setProp(id(), 'mute', false)],
        ['move', () => { const i = ip(); __st.moveLayer(i, i === 1 ? 2 : 1); }],
        ['blend family', () => __st.setBlend(ip(), 'add')],
        ['delete', () => __st.deleteLayer(ip())],
        ['preset', async () => __st.changePreset(__st.S.preset === 'tonal' ? 'default' : 'tonal')],
      ];
      const states = [s0];
      let steps = true;
      for (const [name, fn] of ops){ const n = __st.Hist.undo.length; await fn(); states.push(snap()); if (__st.Hist.undo.length !== n + 1){ steps = false; res.push({ op: name + ' (no undo step)', ok: false }); } }
      for (let i = ops.length - 1; i >= 0; i--){ await __st.undo(); res.push({ op: ops[i][0], ok: snap() === states[i] }); }
      for (let i = 0; i < ops.length; i++){ await __st.redo(); res.push({ op: 'redo ' + ops[i][0], ok: snap() === states[i + 1] }); }
      const bad = res.filter(r => !r.ok);
      return { pass: steps && !bad.length && new Set(states).size === states.length, detail: bad.length ? 'mismatch: ' + bad.map(b => b.op).join(', ') : `${ops.length} structural ops undone and redone to identical state` };
    });
  },
  // Real DOM / keyboard interactions (reviewer gap): opacity drag, Ctrl+Z mid-stroke, play position after load,
  // Shift+Space release order, zero-opacity smear is a no-op, empty-layer blend switch does not silence the mix.
  async UI1(page){
    const r = {};
    await page.evaluate(async () => { await __st.generateTestSpecimen('slam'); __st.addLayer('add'); });
    // opacity drag on the active paint layer's slider
    const slider = page.locator('.layer.active input[type=range]');
    const sb = await slider.boundingBox();
    await page.mouse.move(sb.x + sb.width - 2, sb.y + sb.height / 2); await page.mouse.down();
    for (let i = 0; i <= 20; i++){ await page.mouse.move(sb.x + sb.width - 2 - i * (sb.width * 0.8) / 20, sb.y + sb.height / 2); await page.waitForTimeout(15); }
    await page.mouse.up(); await page.waitForTimeout(100);
    r.opacity = await page.evaluate(() => __st.S.layers[__st.S.active].opacity);
    // blend switch of an empty Add layer to Multiply must not silence the specimen
    r.blendPeak = await page.evaluate(async () => { __st.setBlend(__st.S.active, 'multiply'); const y = await __st.render(); let m = 0; for (const v of y) m = Math.max(m, Math.abs(v)); return m; });
    // Ctrl+Z during a stroke is ignored; after the stroke, undo restores exactly
    await page.evaluate(() => { __st.setActive(0); __st.setTool('gain'); });
    const before = await page.evaluate(() => Array.from(__st.getLayer(0).mag.subarray(0, 200000)).join(','));
    const box = await page.locator('#overlay').boundingBox();
    await page.mouse.move(box.x + 200, box.y + 400); await page.mouse.down();
    await page.mouse.move(box.x + 400, box.y + 420, { steps: 10 });
    await page.keyboard.press('Control+z');
    await page.mouse.move(box.x + 600, box.y + 440, { steps: 10 }); await page.mouse.up();
    await page.keyboard.press('Control+z');
    while (await page.evaluate(() => __st.Hist.undo.length && __st.Hist.undo[__st.Hist.undo.length - 1].label === 'Gain')) await page.keyboard.press('Control+z');
    const after = await page.evaluate(() => Array.from(__st.getLayer(0).mag.subarray(0, 200000)).join(','));
    r.midStrokeUndo = before === after;
    // zero-opacity smear leaves the render identical
    r.zeroSmear = await page.evaluate(async () => { const y0 = await __st.render(); __st.applyStroke('smear', { opacity: 0, size: 300, smode: 'sustain' }, [{ t: 0.3, hz: 300 }, { t: 1.5, hz: 300 }]); const y1 = await __st.render(); let e = 0; for (let i = 0; i < y0.length; i++) e = Math.max(e, Math.abs(y0[i] - y1[i])); return e; });
    // play position resets on load
    r.startPos = await page.evaluate(async () => { const P = __st.Player; P.ensure(); await P.ctx.resume(); P.playAll(); await T.sleep(400); P.playAll(); const was = P.startPos; await __st.generateTestSpecimen('sine'); return { was, now: P.startPos }; });
    // Shift+Space then releasing Shift first must not start Play
    await page.locator('#overlay').focus();
    await page.keyboard.down('Shift'); await page.keyboard.down(' '); await page.keyboard.up('Shift'); await page.keyboard.up(' ');
    await page.waitForTimeout(150);
    r.mode = await page.evaluate(() => __st.Player.mode);
    await page.evaluate(() => __st.Player.stop());
    const pass = r.opacity < 0.3 && r.blendPeak > 0.1 && r.midStrokeUndo && r.zeroSmear < 1e-6 && r.startPos.was > 0 && r.startPos.now === 0 && r.mode === 'sel';
    return { pass, detail: JSON.stringify(r) };
  },
  // AC24: the pointer is never invisible. Before load the system cursor shows over the whole stage;
  // after load a drawn cursor replaces it, and Space shows a hand.
  async AC24(page){
    const p2 = await page.context().newPage(); await p2.goto(FILE);
    const box = await p2.locator('#stage').boundingBox();
    const pts = [[0.5, 0.5], [0.1, 0.1], [0.9, 0.9], [0.5, 0.15]];
    const empty = [];
    for (const [fx, fy] of pts){
      const x = box.x + box.width * fx, y = box.y + box.height * fy;
      await p2.mouse.move(x, y);
      empty.push(await p2.evaluate(([x, y]) => getComputedStyle(document.elementFromPoint(x, y)).cursor, [x, y]));
    }
    await p2.evaluate(async () => { await __st.ready; await __st.generateTestSpecimen('sine'); });
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    await p2.mouse.move(cx, cy); await p2.waitForTimeout(80);
    const loaded = await p2.evaluate(([x, y]) => getComputedStyle(document.elementFromPoint(x, y)).cursor, [cx, cy]);
    // the drawn cursor must actually appear: compare overlay pixels around the pointer
    const drawn = await p2.evaluate(([x, y]) => { const o = document.getElementById('overlay'), r = o.getBoundingClientRect(), d = devicePixelRatio > 2 ? 2 : devicePixelRatio;
      const px = o.getContext('2d').getImageData((x - r.left - 30) * d, (y - r.top - 30) * d, 60 * d, 60 * d).data; let n = 0; for (let i = 3; i < px.length; i += 4) if (px[i] > 0) n++; return n; }, [cx, cy]);
    await p2.keyboard.down(' ');
    const hand = await p2.evaluate(([x, y]) => getComputedStyle(document.elementFromPoint(x, y)).cursor, [cx, cy]);
    await p2.keyboard.up(' '); await p2.close();
    const pass = empty.every(c => c !== 'none') && loaded === 'none' && drawn > 20 && hand === 'grab';
    return { pass, detail: `empty stage cursors ${empty.join('/')}; loaded: system ${loaded}, drawn cursor px ${drawn}; Space: ${hand}` };
  },
  async AC20(page){
    const fs = require('fs');
    const src = fs.readFileSync(path.resolve(__dirname, '..', 'index.html'), 'utf8');
    const urls = (src.match(/https?:\/\//g) || []).length;
    return { pass: networkRequests.length === 0 && urls === 0, detail: `non-file requests: ${networkRequests.length}; http(s) strings: ${urls}` };
  },
  async AC22(page){
    return page.evaluate(async () => {
      await __st.generateTestSpecimen('pink', 20);
      document.querySelectorAll('.banner').forEach(b => b.remove());
      for (let i = 0; i < 16; i++) __st.applyStroke('gain', { size: 1600, tip: 'hard', gain: -1 }, [{ t: 0.1, hz: 1000 }, { t: 19.9, hz: 1000 }]);
      const notices = [...document.querySelectorAll('.banner')].filter(b => /budget/.test(b.textContent)).length;
      return { pass: __st.Hist.bytes <= 128 * 1024 * 1024 && notices === 1, detail: `undo bytes ${(__st.Hist.bytes / 1048576).toFixed(0)} MB after 16 full-file strokes, ${__st.Hist.undo.length} steps kept, notices ${notices}` };
    });
  },
  async AC21(page){
    // scripted session across every tool, undo/redo x20, layer ops, preset change, export: no console errors
    return page.evaluate(async () => {
      await __st.generateTestSpecimen('vowel');
      await __st.loadDonorFloat32(__st.generate('glide'));
      __st.addLayer('multiply'); __st.addLayer('mask'); __st.setActive(0);
      __st.setCloneSource({ t: 0.5, hz: 300 });
      const pts = [{ t: 0.4, hz: 500 }, { t: 1.4, hz: 1500 }];
      for (const t of ['gain', 'eraser', 'smear', 'freeze', 'clone', 'graft']) __st.applyStroke(t, { size: 60 }, pts);
      __st.selectPolygon([{ t: 0.5, hz: 300 }, { t: 1.5, hz: 300 }, { t: 1.0, hz: 3000 }]); __st.invertSelection(); __st.selectionErase(false); __st.clearSelection();
      for (let i = 0; i < 20; i++) await __st.undo();
      for (let i = 0; i < 20; i++) await __st.redo();
      __st.moveLayer(3, 2); __st.deleteLayer(2); await __st.undo();
      await __st.changePreset('tonal'); await __st.undo(); await __st.redo(); await __st.changePreset('transient');
      const e = await __st.exportWav({ gl: 8 });
      return { pass: !!e && consoleErrors.length === 0, detail: `console errors: ${consoleErrors.length}${consoleErrors.length ? ' ' + consoleErrors.slice(0, 3).join(' | ') : ''}` };
    });
  },
};

let networkRequests = [];
(async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 820 } });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));
  page.on('request', (r) => { if (!r.url().startsWith('file:') && !r.url().startsWith('blob:') && !r.url().startsWith('data:')) networkRequests.push(r.url()); });
  await page.goto(FILE);
  await page.addScriptTag({ content: HELPERS });
  await page.evaluate(() => { window.consoleErrors = []; const o = console.error; console.error = (...a) => { window.consoleErrors.push(a.join(' ')); o.apply(console, a); }; window.addEventListener('error', (e) => window.consoleErrors.push(String(e.message))); });
  await page.evaluate(() => __st.ready);
  const names = Object.keys(tests).filter(n => !only.length || only.includes(n));
  let failed = 0;
  for (const n of names){
    const t0 = Date.now();
    let r;
    try { r = await tests[n](page); } catch (err){ r = { pass: false, detail: 'threw: ' + String(err.message || err).split('\n')[0] }; }
    if (!r.pass) failed++;
    console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${n.padEnd(5)} ${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s  ${r.detail}`);
  }
  if (consoleErrors.length) console.log('console errors:', consoleErrors.slice(0, 5));
  console.log(`\n${names.length - failed}/${names.length} passed`);
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
