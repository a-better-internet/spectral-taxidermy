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
    await p2.evaluate(async () => { await __st.ready; await __st.generateTestSpecimen('sine'); __st.Overlay.grid = false; __st.Overlay.readout = false; document.querySelectorAll('.banner').forEach(b => b.remove()); });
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
  // ======== ROUND 2 (SPEC §9.6) ========
  // AC25: empty state. No sampled point over the stage, drop zone or cards has cursor:none; cards show pointer.
  async AC25(page){
    const p2 = await page.context().newPage(); await p2.goto(FILE); await p2.waitForTimeout(150);
    const r = await p2.evaluate(() => {
      const st = document.getElementById('stage').getBoundingClientRect(); const bad = []; let n = 0;
      for (let i = 1; i < 12; i++) for (let j = 1; j < 9; j++){
        const x = st.left + st.width * i / 12, y = st.top + st.height * j / 9, el = document.elementFromPoint(x, y);
        n++; if (!el || getComputedStyle(el).cursor === 'none') bad.push([i, j]);
      }
      const cards = [...document.querySelectorAll('#drop .card')].map(c => { const b = c.getBoundingClientRect(); return getComputedStyle(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)).cursor; });
      return { n, bad: bad.length, cards };
    });
    await p2.close();
    return { pass: r.bad === 0 && r.cards.length === 4 && r.cards.every(c => c === 'pointer'), detail: `${r.n} points, ${r.bad} with cursor:none; cards ${r.cards.join('/')}` };
  },
  // AC26: file drag-over shows copy (dropEffect copy); analysis shows progress.
  async AC26(page){
    const r = await page.evaluate(async () => {
      await __st.generateTestSpecimen('sine');
      // Chromium ignores dropEffect writes on synthetic DragEvents, so pass a stub dataTransfer.
      const st = document.getElementById('stage'), dt = { dropEffect: 'none', files: [] };
      const ev = new Event('dragover', { bubbles: true, cancelable: true }); Object.defineProperty(ev, 'dataTransfer', { value: dt });
      document.getElementById('overlay').dispatchEvent(ev);
      const drag = { effect: dt.dropEffect, cursor: getComputedStyle(document.getElementById('overlay')).cursor };
      st.classList.remove('dragover');
      const p = __st.changePreset(__st.S.preset === 'tonal' ? 'default' : 'tonal');
      await T.sleep(0);
      const busyCur = getComputedStyle(document.getElementById('overlay')).cursor;
      await p;
      return { drag, busyCur, after: getComputedStyle(document.getElementById('overlay')).cursor };
    });
    return { pass: r.drag.effect === 'copy' && r.drag.cursor === 'copy' && r.busyCur === 'progress' && r.after === 'none', detail: JSON.stringify(r) };
  },
  // AC27: loaded, every tool: system cursor none and the drawn cursor has pixels. Graft without donor: slashed circle (amber).
  async AC27(page){
    await page.evaluate(async () => { await __st.generateTestSpecimen('pink'); document.querySelectorAll('.banner').forEach(b => b.remove()); });
    const box = await page.locator('#overlay').boundingBox();
    const cx = box.x + box.width * 0.5, cy = box.y + box.height * 0.5;
    const out = [];
    // Worst case for visibility: huge, fully transparent brushes (the ring is far from the pointer).
    await page.evaluate(() => { for (const t of ['gain', 'eraser', 'harm', 'smear', 'clone', 'graft']) Object.assign(__st.toolParams[t], { size: 400, opacity: 0 }); });
    for (const t of ['gain', 'eraser', 'pen', 'harm', 'smear', 'freeze', 'clone', 'graft', 'lasso', 'box']){
      await page.evaluate((t) => { document.activeElement && document.activeElement.blur(); __st.S.tool = t; }, t);
      await page.mouse.move(cx + 3, cy + 1); await page.mouse.move(cx, cy); await page.waitForTimeout(60);
      out.push(await page.evaluate(([x, y, t]) => {
        const o = document.getElementById('overlay'), r = o.getBoundingClientRect(), d = devicePixelRatio;
        const px = o.getContext('2d').getImageData((x - r.left - 14) * d, (y - r.top - 14) * d, 28 * d, 28 * d).data;
        let n = 0, amber = 0; for (let i = 0; i < px.length; i += 4){ if (px[i + 3] > 40) n++; if (px[i] > 200 && px[i + 1] > 130 && px[i + 1] < 180 && px[i + 2] < 100) amber++; }
        return { t, sys: getComputedStyle(document.elementFromPoint(x, y)).cursor, n, amber };
      }, [cx, cy, t]));
    }
    await page.evaluate(() => { for (const t of ['gain', 'eraser', 'harm', 'smear', 'clone', 'graft']) Object.assign(__st.toolParams[t], { size: 40, opacity: 1 }); __st.setTool('gain'); });
    const ok = out.every(o => o.sys === 'none' && o.n > 15) && out.find(o => o.t === 'graft').amber > 5;
    return { pass: ok, detail: out.map(o => `${o.t}:${o.sys}/${o.n}${o.t === 'graft' ? '/amber ' + o.amber : ''}`).join(' ') };
  },
  // AC29: over a toast, the time ruler and value fields the system cursor shows and the drawn one hides.
  async AC29(page){
    await page.evaluate(async () => { await __st.generateTestSpecimen('pink'); document.querySelectorAll('.banner').forEach(b => b.remove()); __st.setTool('gain'); });
    const box = await page.locator('#overlay').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 8); await page.waitForTimeout(60);
    const ruler = await page.evaluate(([x, y]) => ({ c: getComputedStyle(document.elementFromPoint(x, y)).cursor, zone: __st.Overlay.zone }), [box.x + box.width / 2, box.y + 8]);
    await page.evaluate(() => { const b = document.querySelector('#banners'); const e = document.createElement('div'); });
    await page.evaluate(() => window.__toast = 1);
    await page.evaluate(() => __st.S && document.dispatchEvent(new Event('x')));
    await page.evaluate(() => { window.__tb = document.querySelectorAll('.banner').length; });
    await page.evaluate(() => { __st.toast('A test warning that stays', 'warn'); });
    const tb = await page.locator('.banner').first().boundingBox();
    await page.mouse.move(tb.x + tb.width * 0.3, tb.y + tb.height / 2); await page.waitForTimeout(60);
    const toast = await page.evaluate(([x, y]) => ({ c: getComputedStyle(document.elementFromPoint(x, y)).cursor, inside: __st.Overlay.mouse.inside }), [tb.x + tb.width * 0.3, tb.y + tb.height / 2]);
    const vf = await page.locator('#v_size').boundingBox();
    const val = await page.evaluate(([x, y]) => getComputedStyle(document.elementFromPoint(x, y)).cursor, [vf.x + vf.width / 2, vf.y + vf.height / 2]);
    await page.evaluate(() => document.querySelectorAll('.banner').forEach(b => b.remove()));
    const pass = ruler.c === 'col-resize' && ruler.zone === 'ruler' && toast.c === 'default' && !toast.inside && val === 'ew-resize';
    return { pass, detail: `ruler ${ruler.c} (drawn cursor zone ${ruler.zone}); toast ${toast.c}, drawn hidden ${!toast.inside}; value field ${val}` };
  },
  // AC30: busy export (Griffin-Lim) shows progress, never none.
  async AC30(page){
    const r = await page.evaluate(async () => {
      await __st.generateTestSpecimen('vowel'); __st.applyStroke('smear', { size: 80 }, [{ t: 0.5, hz: 600 }, { t: 1.5, hz: 600 }]);
      const p = __st.exportWav({ gl: 16 }); await T.sleep(30);
      const c = getComputedStyle(document.getElementById('overlay')).cursor, b = getComputedStyle(document.getElementById('busy')).cursor;
      await p; return { c, b, after: getComputedStyle(document.getElementById('overlay')).cursor };
    });
    return { pass: r.c === 'progress' && r.b === 'progress' && r.after === 'none', detail: JSON.stringify(r) };
  },
  // AC31: at 1280x720 and 1920x1080, no value field wraps for any tool and the panel does not overflow sideways.
  async AC31(page){
    const res = [];
    for (const [w, h] of [[1280, 720], [1920, 1080]]){
      const p2 = await page.context().newPage(); await p2.setViewportSize({ width: w, height: h }); await p2.goto(FILE);
      const r = await p2.evaluate(async () => {
        await __st.ready; await __st.generateTestSpecimen('sine'); const bad = []; let fields = 0;
        await __st.loadDonorFloat32(__st.generate('glide', 2));
        for (const t of ['gain', 'eraser', 'pen', 'harm', 'smear', 'freeze', 'clone', 'graft', 'lasso', 'box']){
          __st.setTool(t);
          // drive every slider to both extremes (the widest text), checking the field each time
          for (const r of document.querySelectorAll('#panel input[type=range]')){
            const old = r.value;
            for (const x of [r.min, r.max]){ r.value = x; r.dispatchEvent(new Event('input')); const v = r.parentElement.querySelector('.val');
              if (v){ fields++; if (v.scrollWidth > v.clientWidth + 1 || v.getBoundingClientRect().height > 26) bad.push(t + ':' + v.id + '=' + v.textContent); } }
            r.value = old; r.dispatchEvent(new Event('input'));
          }
          for (const v of document.querySelectorAll('#panel .val, #panel .vf, footer .vf')){ fields++; const lh = parseFloat(getComputedStyle(v).lineHeight) || 16; if (v.getBoundingClientRect().height > lh * 1.5 + 4 || v.scrollWidth > v.clientWidth + 1) bad.push(t + ':' + v.id); }
          const pn = document.getElementById('panel'); if (pn.scrollWidth > pn.clientWidth + 1) bad.push(t + ':overflow');
        }
        return { fields, bad };
      });
      res.push(`${w}x${h} ${r.fields} fields, bad ${r.bad.length}${r.bad.length ? ' ' + r.bad.slice(0, 4).join(',') : ''}`); await p2.close();
      if (r.bad.length) return { pass: false, detail: res.join('; ') };
    }
    return { pass: true, detail: res.join('; ') };
  },
  // AC32: every control has a title; ones with shortcuts name them; toolbar icons are inline SVG.
  async AC32(page){
    const r = await page.evaluate(async () => {
      await __st.generateTestSpecimen('sine'); __st.addLayer('add');
      const ctrls = [...document.querySelectorAll('#tools button, footer button, footer input, footer canvas, #layers button, #layers select, #layers input, #layers .vf, #panel button, #panel select, #panel input, header button, header select')];
      const missing = ctrls.filter(c => !(c.title || (c.closest('[title]') && c.closest('[title]') !== document.body))).map(c => c.id || c.className || c.tagName);
      const keyOk = [...document.querySelectorAll('#tools button')].every(b => /\([A-Z]\)/.test(b.title))
        && [['btnPlay', /Space/], ['btnLoop', /Shift\+Space/], ['btnScrub', /\(Q\)/], ['btnAB', /\(A\)/], ['btnUndo', /Ctrl\+Z/], ['btnRedo', /Ctrl\+Shift\+Z/], ['btnExport', /Ctrl\+E/], ['btnOpen', /\(O\)/], ['btnDonor', /\(D\)/]]
          .every(([id, re]) => re.test(document.getElementById(id).title));
      // every <use> must resolve to a sprite symbol and lay out at a real size (not just exist)
      const uses = [...document.querySelectorAll('use')];
      const broken = uses.filter(u => { const id = (u.getAttribute('href') || '').slice(1), sym = document.getElementById(id);
        const r = u.closest('svg').getBoundingClientRect(); const visible = u.closest('[hidden]') == null && getComputedStyle(u.closest('svg')).display !== 'none';
        return !sym || sym.tagName.toLowerCase() !== 'symbol' || (visible && r.width > 0 && u.getBBox().width === 0); }).map(u => u.getAttribute('href'));
      const svg = [...document.querySelectorAll('#tools button')].every(b => b.querySelector('svg use')) && broken.length === 0;
      if (broken.length) console.warn('broken icons', broken.slice(0, 5));
      await __st.undo();
      return { n: ctrls.length, missing, keyOk, svg, broken: broken.length, uses: uses.length };
    });
    return { pass: !r.missing.length && r.keyOk && r.svg, detail: `${r.n} controls, missing title ${r.missing.length} ${r.missing.slice(0, 5).join(',')}; toolbar shortcut named ${r.keyOk}; inline svg ${r.svg}, ${r.uses} icon uses, ${r.broken} broken` };
  },
  // AC33: info toasts close after 5 +/- 0.5 s, warnings stay; no toast covers the stage centre; max 3.
  async AC33(page){
    await page.mouse.move(300, 300); // away from where toasts appear (hover pauses the timer)
    const r = await page.evaluate(async () => {
      document.querySelectorAll('.banner').forEach(b => b.remove());
      const info = __st.toast('info toast'), warn = __st.toast('warn toast', 'warn');
      const st = document.getElementById('stage').getBoundingClientRect(), cx = st.left + st.width / 2, cy = st.top + st.height / 2;
      const cover = [...document.querySelectorAll('.banner')].some(b => { const r = b.getBoundingClientRect(); return cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom; });
      await T.sleep(4500); const at45 = info.isConnected; await T.sleep(1000); const at55 = info.isConnected;
      const warnStays = warn.isConnected;
      for (let i = 0; i < 5; i++) __st.toast('i' + i);             // info toasts evict each other, not the warning
      const warnSurvives = warn.isConnected, count = document.querySelectorAll('.banner').length;
      return { at45, at55, warnStays, warnSurvives, cover, count };
    });
    // a stroke just left of a toast's box (inside the toast column) paints normally
    await page.evaluate(async () => { await __st.generateTestSpecimen('pink'); document.querySelectorAll('.banner').forEach(b => b.remove()); __st.toast('a warning', 'warn'); __st.setTool('gain'); Object.assign(__st.toolParams.gain, { size: 30, opacity: 1, gmode: 'gain', gain: -24 }); });
    const tb = await page.locator('.banner').first().boundingBox();
    const n0 = await page.evaluate(() => __st.Hist.undo.length);
    await page.mouse.move(tb.x - 40, tb.y - 30); await page.mouse.down(); await page.mouse.move(tb.x - 40, tb.y - 10, { steps: 3 }); await page.mouse.up();
    const painted = await page.evaluate((n0) => __st.Hist.undo.length === n0 + 1, n0);
    await page.evaluate(() => document.querySelectorAll('.banner').forEach(b => b.remove()));
    r.painted = painted;
    return { pass: r.at45 && !r.at55 && r.warnStays && r.warnSurvives && !r.cover && r.count === 3 && painted, detail: JSON.stringify(r) };
  },
  // AC34: value-field scrub: +20 px on Size = +20; Shift = +2; Esc restores; layer-opacity scrub is one undo entry.
  async AC34(page){
    await page.evaluate(async () => { await __st.generateTestSpecimen('sine'); __st.setTool('gain'); __st.toolParams.gain.size = 50; __st.setTool('eraser'); __st.setTool('gain'); });
    const drag = async (sel, dx, shift) => { const b = await page.locator(sel).boundingBox(); const x = b.x + b.width / 2, y = b.y + b.height / 2;
      if (shift) await page.keyboard.down('Shift'); await page.mouse.move(x, y); await page.mouse.down();
      for (let i = 1; i <= 10; i++) await page.mouse.move(x + dx * i / 10, y); await page.mouse.up(); if (shift) await page.keyboard.up('Shift'); };
    await drag('#v_size', 20); const a = await page.evaluate(() => __st.toolParams.gain.size);
    await drag('#v_size', 20, true); const b = await page.evaluate(() => __st.toolParams.gain.size);
    await page.locator('#v_size').dblclick(); const opened = await page.evaluate(() => !!document.querySelector('#v_size input'));
    await page.keyboard.type('123'); await page.keyboard.press('Escape');
    const c = await page.evaluate(() => __st.toolParams.gain.size);
    await page.locator('#v_size').dblclick(); await page.keyboard.press('Control+a'); await page.keyboard.type('64'); await page.keyboard.press('Enter');
    const e = await page.evaluate(() => __st.toolParams.gain.size);
    const n0 = await page.evaluate(() => { __st.addLayer('add'); return __st.Hist.undo.length; });
    await drag('#layers .layer:first-child .vf', -30);
    const r = await page.evaluate((n0) => ({ n: __st.Hist.undo.length - n0, op: __st.layers()[__st.S.layers.length - 1].opacity }), n0);
    const pass = a === 70 && b === 72 && opened && c === 72 && e === 64 && r.n === 1 && r.op < 0.8;
    return { pass, detail: `size 50 -> +20px ${a} -> shift+20px ${b}; double-click opens input ${opened}; Esc keeps ${c}; Enter commits ${e}; opacity scrub ${r.op.toFixed(2)} as ${r.n} undo entry` };
  },
  // AC36: readout note names and dB.
  async AC36(page){
    const r = await page.evaluate(async () => {
      await __st.generateTestSpecimen('sine');
      const a = __st.noteOf(440), b = __st.noteOf(446.4), c = __st.noteOf(261.63), txt = __st.readout(1.0, 440);
      const S = __st.S, f = Math.round(1.0 * 48000 / S.H), k = Math.round(440 / (48000 / S.N));
      const want = 20 * Math.log10(S.comp[f * S.K + k] + 1e-12) - S.refDB, got = parseFloat(txt.split('·')[3].replace('−', '-'));
      return { a, b, c, txt, err: Math.abs(want - got) };
    });
    return { pass: r.a === 'A4 +0¢' && r.b === 'A4 +25¢' && r.c === 'C4 +0¢' && r.err <= 0.1, detail: `${r.a} | ${r.b} | ${r.c} | "${r.txt}" dB err ${r.err.toFixed(3)}` };
  },
  // AC38: A plays the decoded input sample-exactly; switching during play moves the position by <= 1 ms.
  async AC38(page){
    const r = await page.evaluate(async () => {
      const x = __st.generate('vowel'); await __st.loadFloat32(x);
      __st.applyStroke('gain', { size: 200, gain: -24 }, [{ t: 0.3, hz: 800 }, { t: 2.5, hz: 800 }]);
      const P = __st.Player; P.ensure(); await P.ctx.resume();
      P.setAB('A'); const got = await new Promise(res => P.request({ s0: 0, s1: x.length, done: res }));
      let exact = got.length === x.length; for (let i = 0; exact && i < x.length; i++) if (got[i] !== x[i]) exact = false;
      const badge = !document.getElementById('abBadge').hidden;
      P.setAB('B'); P.playAll(); for (let i = 0; i < 100 && !P.cur; i++) await T.sleep(20); await T.sleep(300);
      const t1 = P.ctx.currentTime, p1 = P.view().pos, srcB = P.cur; P.setAB('A');
      for (let i = 0; i < 100 && P.cur === srcB; i++) await T.sleep(10);
      const swapped = P.cur !== srcB;
      await T.sleep(120);
      const t2 = P.ctx.currentTime, p2 = P.view().pos, jump = Math.abs((p2 - p1) - (t2 - t1) * 48000) / 48;
      // the A source really is the original: its samples at the current offset match the input
      P.stop(); P.setAB('B');
      // loop and scrub modes also switch sources
      const sw = async (start) => { start(); for (let i = 0; i < 100 && !P.cur; i++) await T.sleep(20); await T.sleep(60); const c0 = P.cur; P.setAB('A');
        for (let i = 0; i < 100 && P.cur === c0; i++) await T.sleep(10); const ok = P.cur && P.cur !== c0 && P.cur.loop; P.stop(); P.setAB('B'); return !!ok; };
      __st.selectRange(0.5, 1.5); const loopOk = await sw(() => P.loopSel()); __st.clearSelection();
      const scrubOk = await sw(() => { P.scrubOn = true; P.scrubAt(80, true); }); P.scrubOn = false;
      return { exact, badge, jumpMs: jump, swapped, loopOk, scrubOk };
    });
    return { pass: r.exact && r.badge && r.swapped && r.jumpMs <= 1 && r.loopOk && r.scrubOk,
      detail: `A sample-exact ${r.exact}, badge ${r.badge}, source swapped ${r.swapped}, switch moved ${r.jumpMs.toFixed(3)} ms; loop switches ${r.loopOk}, scrub switches ${r.scrubOk}` };
  },
  // AC39: meter: full-scale sine reads -3 dBFS RMS, 0 dBFS peak; clip latches above 0 dBFS.
  async AC39(page){
    const r = await page.evaluate(async () => {
      const mk = (a) => { const n = 48000 * 2, x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = a * Math.sin(2 * Math.PI * 997 * i / 48000) * Math.min(1, i / 480, (n - 1 - i) / 480); return x; };
      const P = __st.Player;
      await __st.loadFloat32(mk(1)); P.ensure(); await P.ctx.resume(); P.clip = false;
      P.playAll(); for (let i = 0; i < 100 && !P.cur; i++) await T.sleep(20); await T.sleep(150);
      P.clip = false; await T.sleep(350); // the analyser history may still hold an earlier test's sound
      const rms = P.rmsDb, pk = P.peakDb, clip1 = P.clip; P.stop();
      await __st.loadFloat32(mk(1.12)); P.clip = false; P.playAll(); for (let i = 0; i < 100 && !P.cur; i++) await T.sleep(20); await T.sleep(400);
      const clip2 = P.clip; P.stop();
      // A/B swaps of a 0.9 sine: a correlated crossfade must not overshoot (equal-power would reach ~1.27)
      await __st.loadFloat32(mk(0.9)); P.playAll(); for (let i = 0; i < 100 && !P.cur; i++) await T.sleep(20); await T.sleep(150); P.clip = false;
      let swapPeak = -120; for (let i = 0; i < 6; i++){ P.setAB(i % 2 ? 'B' : 'A'); for (let j = 0; j < 8; j++){ await T.sleep(8); swapPeak = Math.max(swapPeak, P.peakDb); } }
      const clip3 = P.clip; P.stop(); P.setAB('B');
      return { rms, pk, clip1, clip2, clip3, swapPeak };
    });
    return { pass: Math.abs(r.rms + 3.01) <= 0.5 && Math.abs(r.pk) <= 0.5 && !r.clip1 && r.clip2 && !r.clip3 && r.swapPeak < 0,
      detail: `RMS ${r.rms.toFixed(2)} dBFS, peak ${r.pk.toFixed(2)} dBFS, clip at 1.0 ${r.clip1}, at 1.12 ${r.clip2}; 6 A/B swaps of a 0.9 sine peak ${r.swapPeak.toFixed(2)} dBFS, clip ${r.clip3}` };
  },
  // AC40: queued play-all survives 20 scrub requests.
  async AC40(page){
    const r = await page.evaluate(async () => {
      await __st.generateTestSpecimen('pink', 20); const P = __st.Player; P.ensure(); await P.ctx.resume();
      P.scrubOn = true; P.scrubAt(10, true); P.playAll();
      for (let i = 0; i < 20; i++){ P.mode = P.mode; P.request({ s0: i * 1000, s1: i * 1000 + 20000, done: () => {} }); }
      for (let i = 0; i < 200 && !P.cur; i++) await T.sleep(20); await T.sleep(100);
      const ok = { mode: P.mode, scheduled: !!P.cur && !P.cur.loop, len: P.cur ? P.cur.s1 - P.cur.s0 : 0, btn: document.getElementById('btnPlay').classList.contains('on') };
      P.stop(); P.scrubOn = false;
      // A/B pressed before the first play buffer arrived must not leave a silent "playing" state
      P.playAll(); P.setAB('A'); for (let i = 0; i < 200 && !P.cur; i++) await T.sleep(20);
      ok.abEarly = !!P.cur && P.mode === 'all'; P.stop(); P.setAB('B');
      P.playAll(); P.playAll(); P.playAll(); for (let i = 0; i < 200 && !P.cur; i++) await T.sleep(20); await T.sleep(50);
      ok.toggled = P.mode === 'all' && !!P.cur; P.stop();
      return ok;
    });
    return { pass: r.mode === 'all' && r.scheduled && r.len >= 20 * 48000 && r.btn && r.abEarly && r.toggled, detail: JSON.stringify(r) };
  },
  // AC44: Partial pen, 1000 Hz, 1 s, -20 dB on an empty Add layer.
  async AC44(page){
    const r = await page.evaluate(async () => {
      await __st.loadFloat32(new Float32Array(48000 * 2)); __st.addLayer('add');
      __st.applyStroke('pen', { tmode: 'draw', tlevel: -20, harmonics: 1, width: 0, attack: 10, release: 10, opacity: 1, snap: false }, [{ t: 0.5, hz: 1000 }, { t: 1.5, hz: 1000 }], { shift: true });
      const y = await __st.render(), a = 0.6 * 48000, b = 1.4 * 48000;
      const pk = T.peakHz(y, a, b, 900, 1100, 1), main = T.goertzel(y, a, b, 1000);
      let worst = -300; for (const f of [300, 600, 900, 940, 1060, 1100, 1500, 2000, 3000, 5000]) worst = Math.max(worst, T.db(T.goertzel(y, a, b, f) / main));
      const lvl = T.db(T.rms(y, a, b) * Math.SQRT2);
      // click: largest sample step at the ends vs in the middle
      let edge = 0, mid = 0; for (let i = 1; i < y.length; i++){ const d = Math.abs(y[i] - y[i - 1] - (i > 1 ? y[i - 1] - y[i - 2] : 0)); const t = i / 48000; if ((t > 0.45 && t < 0.55) || (t > 1.45 && t < 1.55)) edge = Math.max(edge, d); if (t > 0.8 && t < 1.2) mid = Math.max(mid, d); }
      return { pk, worst, lvl, click: edge / mid };
    });
    return { pass: Math.abs(r.pk - 1000) <= 2 && r.worst <= -40 && Math.abs(r.lvl + 20) <= 1 && r.click <= 1.5,
      detail: `peak ${r.pk.toFixed(1)} Hz, level ${r.lvl.toFixed(2)} dBFS, worst off-partial ${r.worst.toFixed(1)} dB, end/middle curvature ${r.click.toFixed(2)}` };
  },
  // AC45: glide 200 -> 800 Hz over 1 s follows the exponential path within 1 % over the middle 90 %.
  async AC45(page){
    const r = await page.evaluate(async () => {
      // Specified at the default preset; at Tonal a 2 oct/s glide beats between overlapping frames (SPEC §9.11).
      await __st.loadFloat32(new Float32Array(48000 * 2)); if (__st.S.preset !== 'default') await __st.changePreset('default'); __st.addLayer('add');
      __st.applyStroke('pen', { tmode: 'draw', tlevel: -20, harmonics: 1, width: 0, attack: 10, release: 10, snap: false }, [{ t: 0.5, hz: 200 }, { t: 1.5, hz: 800 }]);
      const y = await __st.render();
      // instantaneous frequency from interpolated rising zero crossings, 4 periods per estimate
      const zc = []; for (let i = 1; i < y.length; i++) if (y[i - 1] < 0 && y[i] >= 0) zc.push(i - 1 + y[i - 1] / (y[i - 1] - y[i]));
      let worst = 0, n = 0;
      for (let j = 0; j + 4 < zc.length; j++){
        const tc = (zc[j] + zc[j + 4]) / 2 / 48000; if (tc < 0.55 || tc > 1.45) continue;
        const f = 4 * 48000 / (zc[j + 4] - zc[j]), want = 200 * Math.pow(4, tc - 0.5);
        worst = Math.max(worst, Math.abs(f / want - 1)); n++;
      }
      return { worst, n };
    });
    return { pass: r.n > 100 && r.worst <= 0.01, detail: `${r.n} estimates, worst deviation ${(r.worst * 100).toFixed(2)} %` };
  },
  // AC46: harmonics with 6 dB/oct rolloff; odd only.
  async AC46(page){
    const r = await page.evaluate(async () => {
      const lv = async (odd) => {
        await __st.loadFloat32(new Float32Array(48000 * 2)); __st.addLayer('add');
        __st.applyStroke('pen', { tmode: 'draw', tlevel: -20, harmonics: 8, rolloff: 6, odd, width: 0, snap: false }, [{ t: 0.4, hz: 220 }, { t: 1.6, hz: 220 }]);
        const y = await __st.render(), a = 0.6 * 48000, b = 1.4 * 48000, g1 = T.goertzel(y, a, b, 220);
        return [1, 2, 3, 4, 5, 6, 7, 8].map(h => T.db(T.goertzel(y, a, b, 220 * h) / g1));
      };
      return { all: await lv(false), odd: await lv(true) };
    });
    const errs = r.all.map((d, i) => Math.abs(d + 6 * Math.log2(i + 1)));
    const even = Math.max(r.odd[1], r.odd[3], r.odd[5], r.odd[7]);
    return { pass: Math.max(...errs) <= 1.5 && even <= -40, detail: `levels ${r.all.map(d => d.toFixed(1)).join(' ')} dB (max err ${Math.max(...errs).toFixed(2)}); odd-only even max ${even.toFixed(1)} dB` };
  },
  // AC47: harmonic cut (de-hum) on the harmonic specimen at Tonal resolution.
  async AC47(page){
    const r = await page.evaluate(async () => {
      // harmonic tone over a pink-noise floor, so "midway between harmonics" has energy to keep
      const hx = __st.generate('harmonic'), nz = __st.generate('pink', 3), x = new Float32Array(hx.length);
      for (let i = 0; i < x.length; i++) x[i] = hx[i] + 0.05 * nz[i % nz.length];
      await __st.loadFloat32(x); await __st.changePreset('tonal');
      const S = __st.S; __st.setActive(0);
      __st.applyStroke('harm', { size: 1400, tip: 'hard', hardness: 1, opacity: 1, tmode: 'gain', tgain: -60, harmonics: 12, rolloff: 0, odd: false, width: 0, snap: false },
        [{ t: 0.9, hz: 110 }, { t: 2.1, hz: 110 }], { shift: true });
      const y = await __st.render(), a = 1.2 * 48000, b = 1.8 * 48000;
      const red = [], mids = [];
      for (let h = 1; h <= 12; h++) red.push(T.db(T.goertzel(y, a, b, 110 * h) / T.goertzel(x, a, b, 110 * h)));
      for (let h = 1; h <= 11; h++) mids.push(T.db(T.goertzel(y, a, b, 110 * (h + 0.5)) / T.goertzel(x, a, b, 110 * (h + 0.5))));
      return { red, mids };
    });
    const worstRed = Math.max(...r.red), worstMid = Math.max(...r.mids.map(Math.abs));
    return { pass: worstRed <= -40 && worstMid < 1, detail: `harmonics 1-12 reduced by at least ${(-worstRed).toFixed(1)} dB; midway change max ${worstMid.toFixed(2)} dB` };
  },
  // AC48: note snap within 1 cent (pen endpoints and harmonic-brush f0).
  async AC48(page){
    const r = await page.evaluate(async () => {
      await __st.loadFloat32(new Float32Array(48000 * 2)); __st.addLayer('add');
      __st.applyStroke('pen', { tmode: 'draw', tlevel: -20, harmonics: 1, width: 0, snap: true }, [{ t: 0.4, hz: 447 }, { t: 1.6, hz: 447 }], { shift: true });
      let y = await __st.render(); const pen = T.peakHz(y, 0.6 * 48000, 1.4 * 48000, 400, 500, 1);
      await __st.loadFloat32(new Float32Array(48000 * 2)); __st.addLayer('add');
      __st.applyStroke('harm', { size: 300, tmode: 'draw', tlevel: -20, harmonics: 1, width: 0, snap: true }, [{ t: 0.6, hz: 266 }, { t: 1.4, hz: 266 }]);
      y = await __st.render(); const hb = T.peakHz(y, 0.8 * 48000, 1.2 * 48000, 230, 300, 1);
      return { pen, hb };
    });
    const c1 = 1200 * Math.log2(r.pen / 440), c2 = 1200 * Math.log2(r.hb / 261.6256);
    return { pass: Math.abs(c1) <= 1 && Math.abs(c2) <= 1, detail: `pen 447 Hz -> ${r.pen.toFixed(2)} Hz (${c1.toFixed(2)} ¢ from A4); harmonic 266 Hz -> ${r.hb.toFixed(2)} Hz (${c2.toFixed(2)} ¢ from C4)` };
  },
  // AC49: box select = exactly the cells whose centres are inside; Shift adds, Ctrl/Alt subtracts; time range = all bins.
  async AC49(page){
    const r = await page.evaluate(async () => {
      await __st.generateTestSpecimen('pink'); const S = __st.S, D = 48000 / S.N, F = S.F, K = S.K;
      const ref = (t0, h0, t1, h1) => { const a = new Uint8Array(F * K), f0 = t0 * 48000 / S.H, f1 = t1 * 48000 / S.H;
        for (let f = Math.ceil(f0); f <= Math.floor(f1); f++) for (let k = 1; k < K; k++){ const hz = k * D; if (hz >= h0 && hz <= h1) a[f * K + k] = 1; } return a; };
      const A = ref(0.5, 300, 1.5, 3000), B = ref(1.0, 1000, 2.5, 8000);
      const cmp = (x, y) => { let d = 0; for (let i = 0; i < x.length; i++) if (!!x[i] !== !!y[i]) d++; return d; };
      __st.selectBox(0.5, 300, 1.5, 3000); const d1 = cmp(__st.sel(), A);
      __st.selectBox(1.0, 1000, 2.5, 8000, 'add'); const U = A.map((v, i) => v | B[i]); const d2 = cmp(__st.sel(), U);
      __st.selectBox(0.5, 300, 1.5, 3000); __st.selectBox(1.0, 1000, 2.5, 8000, 'sub'); const M = A.map((v, i) => v && !B[i] ? 1 : 0); const d3 = cmp(__st.sel(), M);
      __st.selectRange(1.0, 2.0); const s = __st.sel(); let d4 = 0;
      for (let f = 0; f < F; f++){ const inside = f >= Math.ceil(48000 / S.H) && f <= Math.floor(2 * 48000 / S.H); for (let k = 0; k < K; k++) if (!!s[f * K + k] !== inside) d4++; }
      __st.clearSelection();
      return { d1, d2, d3, d4, n: A.reduce((a, b) => a + b, 0) };
    });
    // DOM: real drag with the box tool and modifiers
    await page.evaluate(() => __st.setTool('box'));
    const box = await page.locator('#overlay').boundingBox();
    const dragBox = async (x0, y0, x1, y1, mod) => { if (mod) await page.keyboard.down(mod); await page.mouse.move(box.x + x0, box.y + y0); await page.mouse.down();
      await page.mouse.move(box.x + x1, box.y + y1, { steps: 5 }); await page.mouse.up(); if (mod) await page.keyboard.up(mod); };
    await dragBox(200, 200, 400, 400); const c1 = await page.evaluate(() => __st.sel().reduce((a, b) => a + b, 0));
    await dragBox(300, 300, 500, 500, 'Shift'); const c2 = await page.evaluate(() => __st.sel().reduce((a, b) => a + b, 0));
    await dragBox(150, 150, 450, 450, 'Control'); const c3 = await page.evaluate(() => __st.sel().reduce((a, b) => a + b, 0));
    await page.mouse.move(box.x + 300, box.y + 8); await page.mouse.down(); await page.mouse.move(box.x + 500, box.y + 8, { steps: 4 }); await page.mouse.up();
    const rng = await page.evaluate(() => { const S = __st.S, s = __st.sel(); let full = true; for (let f = S.selBox[0]; f <= S.selBox[1]; f++) for (let k = 0; k < S.K; k++) if (!s[f * S.K + k]) full = false; return { full, span: S.selBox[1] - S.selBox[0] }; });
    await page.evaluate(() => { __st.clearSelection(); __st.setTool('gain'); });
    const dom = c1 > 0 && c2 > c1 && c3 > 0 && c3 < c2 && rng.full && rng.span > 5;
    return { pass: !r.d1 && !r.d2 && !r.d3 && !r.d4 && dom, detail: `cell mismatches box ${r.d1}, add ${r.d2}, sub ${r.d3}, range ${r.d4} (${r.n} cells); DOM box ${c1} -> Shift ${c2} -> Ctrl ${c3}; ruler range full-height ${rng.full}` };
  },
  // AC52: new tools undo/redo bit-exactly; an Esc-cancelled stroke leaves the data and history untouched.
  async AC52(page){
    const r = await page.evaluate(async () => {
      await __st.generateTestSpecimen('vowel'); __st.addLayer('add'); __st.addLayer('multiply');
      const snap = () => __st.S.layers.map((l, i) => __st.getLayer(i));
      const same = (a, b) => a.length === b.length && a.every((l, i) => T.equal(l.mag, b[i].mag) && T.equal(l.tag, b[i].tag));
      const ops = [
        () => { __st.setActive(1); __st.applyStroke('pen', { tmode: 'draw', tlevel: -20, harmonics: 6, width: 0 }, [{ t: 0.3, hz: 300 }, { t: 1.8, hz: 900 }]); },
        () => { __st.setActive(1); __st.applyStroke('pen', { tmode: 'draw', tlevel: -30, harmonics: 1, width: 80 }, [{ t: 0.5, hz: 3000 }, { t: 2.2, hz: 3000 }], { shift: true }); },
        () => { __st.setActive(0); __st.applyStroke('pen', { tmode: 'gain', tgain: -40, harmonics: 3 }, [{ t: 0.2, hz: 500 }, { t: 2.0, hz: 500 }]); },
        () => { __st.setActive(0); __st.applyStroke('harm', { size: 60, tmode: 'gain', tgain: -30, harmonics: 8 }, [{ t: 0.4, hz: 200 }, { t: 1.0, hz: 260 }, { t: 1.6, hz: 220 }]); },
        () => { __st.setActive(1); __st.applyStroke('harm', { size: 80, tmode: 'draw', tlevel: -25, harmonics: 5 }, [{ t: 1.0, hz: 400 }, { t: 2.0, hz: 400 }], { shift: true }); },
        () => { __st.setActive(2); __st.applyStroke('harm', { size: 80, tmode: 'draw', tlevel: -40, harmonics: 4 }, [{ t: 0.5, hz: 600 }, { t: 1.5, hz: 700 }]); },
      ];
      const states = [snap()];
      for (const op of ops){ op(); states.push(snap()); }
      const n = __st.Hist.undo.length;
      __st.setActive(1); __st.applyStroke('pen', { tmode: 'draw', tlevel: -10, harmonics: 3 }, [{ t: 0.3, hz: 1000 }, { t: 2.0, hz: 2000 }], { cancel: true });
      const cancelOk = __st.Hist.undo.length === n && same(snap(), states[states.length - 1]);
      __st.setActive(0); __st.applyStroke('harm', { size: 60, tmode: 'gain', tgain: -30 }, [{ t: 0.3, hz: 300 }, { t: 1.0, hz: 300 }], { cancel: true });
      const cancelOk2 = __st.Hist.undo.length === n && same(snap(), states[states.length - 1]);
      let undoOk = true, redoOk = true;
      for (let i = ops.length - 1; i >= 0; i--){ await __st.undo(); if (!same(snap(), states[i])) undoOk = false; }
      for (let i = 1; i <= ops.length; i++){ await __st.redo(); if (!same(snap(), states[i])) redoOk = false; }
      const changed = ops.map((_, i) => !same(states[i], states[i + 1]));
      return { undoOk, redoOk, cancelOk, cancelOk2, changed: changed.every(Boolean) };
    });
    return { pass: r.undoOk && r.redoOk && r.cancelOk && r.cancelOk2 && r.changed, detail: JSON.stringify(r) };
  },
  // AC53: 50 Hz mains hum + harmonics over a noise floor, cut with the Harmonic brush at Tonal.
  async AC53(page){
    const r = await page.evaluate(async () => {
      const n = 48000 * 3, x = new Float32Array(n), nz = __st.generate('pink', 3);
      for (let i = 0; i < n; i++){ let v = 0; for (let h = 1; h <= 10; h++) v += Math.sin(2 * Math.PI * 50 * h * i / 48000) / h; x[i] = 0.08 * v + 0.05 * nz[i]; }
      await __st.loadFloat32(x); await __st.changePreset('tonal'); __st.setActive(0);
      __st.applyStroke('harm', { size: 1400, tip: 'hard', hardness: 1, opacity: 1, tmode: 'gain', tgain: -60, harmonics: 10, rolloff: 0, odd: false, width: 0, snap: false },
        [{ t: 0.1, hz: 50 }, { t: 2.9, hz: 50 }], { shift: true });
      const y = await __st.render(), a = 1.0 * 48000, b = 2.0 * 48000;
      const red = []; for (let h = 1; h <= 10; h++) red.push(T.db(T.goertzel(y, a, b, 50 * h) / T.goertzel(x, a, b, 50 * h)));
      const keep = []; for (const f of [1000, 2000, 4000]) keep.push(T.db(T.goertzel(y, a, b, f) / T.goertzel(x, a, b, f)));
      await __st.changePreset('default');
      return { red, keep };
    });
    const worst = Math.max(...r.red), keep = Math.max(...r.keep.map(Math.abs));
    return { pass: worst <= -40 && keep < 1, detail: `50 Hz hum, harmonics 1-10 reduced by >= ${(-worst).toFixed(1)} dB; noise at 1/2/4 kHz changed ${keep.toFixed(2)} dB` };
  },
  // AC54: no aliasing: harmonics stop below Nyquist - 2 bins; nothing below the fundamental appears.
  async AC54(page){
    const r = await page.evaluate(async () => {
      await __st.loadFloat32(new Float32Array(48000 * 2)); if (__st.S.preset !== 'default') await __st.changePreset('default'); __st.addLayer('add');
      __st.applyStroke('pen', { tmode: 'draw', tlevel: -20, harmonics: 32, rolloff: 0, odd: false, width: 0, snap: false }, [{ t: 0.4, hz: 3100 }, { t: 1.6, hz: 3100 }], { shift: true });
      const S = __st.S, l = __st.getLayer(S.layers.length - 1), D = 48000 / S.N; let maxHz = 0;
      for (let i = 0; i < l.mag.length; i++) if (l.mag[i] > 0) maxHz = Math.max(maxHz, (i % S.K) * D);
      const y = await __st.render(), a = 0.6 * 48000, b = 1.4 * 48000, g = T.goertzel(y, a, b, 3100);
      let below = -300; for (const f of [500, 1000, 1550, 2000, 2700]) below = Math.max(below, T.db(T.goertzel(y, a, b, f) / g));
      // harmonic centres must sit below Nyquist - 2 bins; their +/-2-bin lobes then end at or below Nyquist.
      // At 3100 Hz the 7th harmonic (21.7 kHz) is kept and the 8th (24.8 kHz) is dropped.
      let hmax = 1; while ((hmax + 1) * 3100 < 24000 - 2 * D) hmax++;
      return { maxHz, limit: hmax * 3100 + 2 * D, below, hmax };
    });
    return { pass: r.maxHz <= r.limit && r.below <= -40, detail: `highest written bin ${r.maxHz.toFixed(0)} Hz (limit ${r.limit.toFixed(0)}: harmonic ${r.hmax} + lobe); energy below the fundamental ${r.below.toFixed(1)} dB` };
  },
  // AC55: modifier clashes. Ctrl+Z during a pen drag does nothing (the stroke continues and commits once);
  // Esc during a drag cancels it; Alt-drag with the box tool subtracts.
  async AC55(page){
    await page.evaluate(async () => { await __st.generateTestSpecimen('pink'); __st.addLayer('add'); document.querySelectorAll('.banner').forEach(b => b.remove()); __st.setTool('pen'); });
    const box = await page.locator('#overlay').boundingBox();
    const n0 = await page.evaluate(() => __st.Hist.undo.length);
    await page.mouse.move(box.x + 300, box.y + 300); await page.mouse.down(); await page.mouse.move(box.x + 450, box.y + 280, { steps: 4 });
    await page.keyboard.press('Control+z'); await page.mouse.move(box.x + 500, box.y + 270, { steps: 3 }); await page.mouse.up();
    const n1 = await page.evaluate(() => __st.Hist.undo.length);
    const before = await page.evaluate(() => Array.from(__st.getLayer(__st.S.layers.length - 1).mag.slice(0, 200000)).reduce((a, b) => a + b, 0));
    await page.mouse.move(box.x + 300, box.y + 400); await page.mouse.down(); await page.mouse.move(box.x + 600, box.y + 380, { steps: 4 });
    await page.keyboard.press('Escape'); await page.mouse.up();
    const after = await page.evaluate(() => Array.from(__st.getLayer(__st.S.layers.length - 1).mag.slice(0, 200000)).reduce((a, b) => a + b, 0));
    const n2 = await page.evaluate(() => __st.Hist.undo.length);
    await page.evaluate(() => __st.setTool('box'));
    await page.mouse.move(box.x + 200, box.y + 200); await page.mouse.down(); await page.mouse.move(box.x + 500, box.y + 500, { steps: 4 }); await page.mouse.up();
    const c1 = await page.evaluate(() => __st.sel().reduce((a, b) => a + b, 0));
    await page.keyboard.down('Alt'); await page.mouse.move(box.x + 300, box.y + 300); await page.mouse.down(); await page.mouse.move(box.x + 400, box.y + 400, { steps: 4 }); await page.mouse.up(); await page.keyboard.up('Alt');
    const c2 = await page.evaluate(() => __st.sel().reduce((a, b) => a + b, 0));
    await page.evaluate(() => { __st.clearSelection(); __st.setTool('gain'); });
    const pass = n1 === n0 + 1 && n2 === n1 && Math.abs(after - before) < 1e-6 * Math.max(1, before) && c2 > 0 && c2 < c1;
    return { pass, detail: `pen with Ctrl+Z mid-drag: ${n1 - n0} entry; Esc mid-drag: ${n2 - n1} entries, data unchanged ${Math.abs(after - before) < 1e-6 * Math.max(1, before)}; Alt-drag box ${c1} -> ${c2} cells` };
  },
  // ======== Review round 2 fixes ========
  // AC56: swaps never build a backlog (scheduled start stays within one crossfade), and Stop silences every live source.
  async AC56(page){
    const r = await page.evaluate(async () => {
      await __st.generateTestSpecimen('pink', 4); const P = __st.Player; P.ensure(); await P.ctx.resume();
      const buf = new Float32Array(48000); for (let i = 0; i < buf.length; i++) buf[i] = 0.1 * Math.sin(i * 0.05);
      P.mode = 'scrub'; let worst = 0;
      for (let i = 0; i < 60; i++){ P.start(buf, 0, true, 0, !!P.cur); worst = Math.max(worst, P.cur.t0 - P.ctx.currentTime); if (i % 3 === 0) await T.sleep(4); }
      const liveBefore = P.live.size; P.stop(); await T.sleep(150);
      return { worstMs: worst * 1000, liveBefore, liveAfter: P.live.size };
    });
    return { pass: r.worstMs <= 30 && r.liveAfter === 0, detail: `60 rapid swaps: scheduled start at most ${r.worstMs.toFixed(1)} ms ahead (limit 30); live sources ${r.liveBefore} -> ${r.liveAfter} after Stop` };
  },
  // AC57: harmonics whose lobes overlap keep their level and pitch: 80 Hz at Default (3.4 bins apart) and
  // 50 Hz at Tonal (4.3 bins). Below ~3 bins nothing can resolve them; the app warns to use Tonal.
  async AC57(page){
    const r = await page.evaluate(async () => {
      const one = async (f0, preset) => {
        await __st.loadFloat32(new Float32Array(48000 * 2)); if (__st.S.preset !== preset) await __st.changePreset(preset); __st.addLayer('add');
        __st.applyStroke('pen', { tmode: 'draw', tlevel: -20, harmonics: 4, rolloff: 0, odd: false, width: 0, snap: false }, [{ t: 0.3, hz: f0 }, { t: 1.7, hz: f0 }], { shift: true });
        const y = await __st.render(), a = 0.6 * 48000, b = 1.4 * 48000, g1 = T.goertzel(y, a, b, f0);
        return [2, 3, 4].map(h => T.db(T.goertzel(y, a, b, f0 * h) / g1));
      };
      const d80 = await one(80, 'default'), t50 = await one(50, 'tonal');
      await __st.changePreset('default');
      document.querySelectorAll('.banner').forEach(b => b.remove());
      await __st.loadFloat32(new Float32Array(48000)); __st.addLayer('add');
      __st.applyStroke('pen', { tmode: 'draw', harmonics: 4 }, [{ t: 0.3, hz: 50 }, { t: 0.7, hz: 50 }], { shift: true });
      const warned = [...document.querySelectorAll('.banner')].some(b => /Tonal/.test(b.textContent));
      return { d80, t50, warned };
    });
    const worst = Math.max(...r.d80.map(Math.abs), ...r.t50.map(Math.abs));
    return { pass: worst <= 1.5 && r.warned, detail: `harmonics 2-4 re fundamental: 80 Hz Default ${r.d80.map(d => d.toFixed(2)).join('/')} dB; 50 Hz Tonal ${r.t50.map(d => d.toFixed(2)).join('/')} dB; 50 Hz at Default warns ${r.warned}` };
  },
  // AC58: pointer stays visible with Shift+Space held, and after the element under a still mouse disappears.
  async AC58(page){
    const px = (p, x, y) => p.evaluate(([x, y]) => { const o = document.getElementById('overlay'), r = o.getBoundingClientRect(), d = devicePixelRatio;
      const a = o.getContext('2d').getImageData((x - r.left - 10) * d, (y - r.top - 10) * d, 20 * d, 20 * d).data; let n = 0; for (let i = 3; i < a.length; i += 4) if (a[i] > 120) n++; return n; }, [x, y]);
    const p2 = await page.context().newPage(); await p2.goto(FILE); await p2.evaluate(() => __st.ready);
    const card = await p2.locator('#drop .card[data-demo="harmonic"]').boundingBox();
    const cx = card.x + card.width / 2, cy = card.y + card.height / 2;
    await p2.mouse.move(cx, cy); await p2.mouse.click(cx, cy);
    await p2.waitForFunction(() => __st.S.loaded && !__st.S.busy); await p2.evaluate(() => { __st.Overlay.grid = false; document.querySelectorAll('.banner').forEach(b => b.remove()); });
    await p2.waitForTimeout(150);
    const still = { sys: await p2.evaluate(([x, y]) => getComputedStyle(document.elementFromPoint(x, y)).cursor, [cx, cy]), drawn: await px(p2, cx, cy) };
    await p2.keyboard.down('Shift'); await p2.keyboard.down(' '); await p2.waitForTimeout(100);
    const shiftSpace = { sys: await p2.evaluate(([x, y]) => getComputedStyle(document.elementFromPoint(x, y)).cursor, [cx, cy]), drawn: await px(p2, cx, cy) };
    await p2.keyboard.up(' '); await p2.keyboard.up('Shift'); await p2.evaluate(() => __st.Player.stop()); await p2.close();
    const ok = (c) => c.sys !== 'none' || c.drawn > 10;
    return { pass: ok(still) && ok(shiftSpace), detail: `after a demo card vanished under a still mouse: system ${still.sys}, drawn px ${still.drawn}; Shift+Space held: system ${shiftSpace.sys}, drawn px ${shiftSpace.drawn}` };
  },
  // AC59: vertical pen drag draws a one-frame tick; harmonic-brush pitch follows the cursor when painting back; invert-add-invert keeps the right span.
  async AC59(page){
    const r = await page.evaluate(async () => {
      await __st.loadFloat32(new Float32Array(48000 * 2)); __st.addLayer('add'); const S = __st.S, li = S.layers.length - 1;
      const n0 = __st.Hist.undo.length;
      __st.applyStroke('pen', { tmode: 'draw', tlevel: -20, harmonics: 1 }, [{ t: 1.0, hz: 300 }, { t: 1.0, hz: 900 }]);
      let l = __st.getLayer(li), frames = new Set(); for (let i = 0; i < l.mag.length; i++) if (l.mag[i] > 0) frames.add(Math.floor(i / S.K));
      const tick = { entries: __st.Hist.undo.length - n0, frames: frames.size };
      await __st.undo();
      __st.applyStroke('harm', { size: 60, tmode: 'draw', tlevel: -20, harmonics: 1, snap: false }, [{ t: 0.5, hz: 200 }, { t: 1.5, hz: 200 }, { t: 1.6, hz: 400 }, { t: 0.5, hz: 400 }]);
      l = __st.getLayer(li); const f = Math.round(1.0 * 48000 / S.H); let mk = 0, mv = 0; for (let k = 0; k < S.K; k++) if (l.mag[f * S.K + k] > mv){ mv = l.mag[f * S.K + k]; mk = k; }
      const follow = mk * 48000 / S.N;
      __st.selectBox(0.5, 300, 1.0, 3000); __st.invertSelection(); __st.selectBox(1.5, 100, 1.9, 9000, 'sub'); __st.invertSelection();
      const span = [S.selBox[0] * S.H / 48000, (S.selBox[1] + 1) * S.H / 48000];
      __st.clearSelection();
      return { tick, follow, span };
    });
    const pass = r.tick.entries === 1 && r.tick.frames === 1 && Math.abs(r.follow - 400) < 30 && r.span[0] <= 0.52 && r.span[1] >= 1.88;
    return { pass, detail: `vertical pen drag: ${r.tick.entries} entry, ${r.tick.frames} frame; harmonic repainted at 400 Hz reads ${r.follow.toFixed(0)} Hz; invert/subtract/invert span ${r.span.map(v => v.toFixed(2)).join('–')} s` };
  },
  // AC60: Stop before the render keeps the resume point; Esc cancels a box drag and keeps the old selection; Space typed in a dropdown does not play.
  async AC60(page){
    await page.evaluate(async () => { await __st.generateTestSpecimen('pink', 10); document.querySelectorAll('.banner').forEach(b => b.remove()); __st.setTool('box'); __st.selectBox(0.5, 300, 1.0, 3000); });
    const r1 = await page.evaluate(async () => { const P = __st.Player; P.ensure(); await P.ctx.resume(); P.stop(); P.startPos = 3 * 48000; P.playAll(); P.playAll(); await T.sleep(200); const sp = P.startPos; P.stop(); return sp; });
    const box = await page.locator('#overlay').boundingBox();
    const before = await page.evaluate(() => __st.sel().reduce((a, b) => a + b, 0));
    await page.mouse.move(box.x + 600, box.y + 200); await page.mouse.down(); await page.mouse.move(box.x + 800, box.y + 400, { steps: 4 });
    await page.keyboard.press('Escape'); await page.mouse.up();
    const after = await page.evaluate(() => __st.sel() ? __st.sel().reduce((a, b) => a + b, 0) : 0);
    // a plain Space tap on the canvas (play, then stop) first, so earlier key state cannot mask the bug
    await page.locator('#overlay').focus(); await page.keyboard.press(' '); await page.waitForTimeout(50); await page.keyboard.press(' '); await page.waitForTimeout(50);
    await page.evaluate(() => __st.Player.stop());
    await page.locator('#selPreset').focus(); await page.keyboard.press(' '); await page.waitForTimeout(150);
    const mode = await page.evaluate(() => __st.Player.mode);
    await page.evaluate(() => { __st.clearSelection(); __st.setTool('gain'); __st.Player.stop(); document.activeElement.blur(); });
    return { pass: r1 === 3 * 48000 && after === before && before > 0 && mode !== 'all', detail: `Stop before render: start position ${r1 / 48000} s kept; Esc mid box drag: ${before} -> ${after} cells; Space in a dropdown: player mode ${mode}` };
  },
  // AC61: after a patch, the incremental phase-vocoder render equals a from-scratch render (trapezoid kept at the patch edge).
  async AC61(page){
    const r = await page.evaluate(async () => {
      const setup = async () => { await __st.loadFloat32(new Float32Array(48000 * 2)); __st.addLayer('add');
        __st.applyStroke('pen', { tmode: 'draw', tlevel: -20, harmonics: 3, width: 0, snap: false }, [{ t: 0.2, hz: 200 }, { t: 1.8, hz: 900 }]); };
      const edit = () => __st.applyStroke('gain', { size: 30, gmode: 'gain', gain: -6, opacity: 1 }, [{ t: 1.0, hz: 480 }, { t: 1.05, hz: 480 }]);
      await setup(); edit(); const ref = await __st.render();           // PV computed from scratch on the final state
      await setup(); await __st.render(); edit(); const inc = await __st.render(); // PV computed, then patched
      let d = 0; for (let i = 0; i < ref.length; i++) d = Math.max(d, Math.abs(ref[i] - inc[i]));
      return { d };
    });
    return { pass: r.d === 0, detail: `max |incremental - from-scratch| = ${r.d.toExponential(2)}` };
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
      for (const t of ['gain', 'eraser', 'smear', 'freeze', 'clone', 'graft', 'pen', 'harm']) __st.applyStroke(t, { size: 60 }, pts);
      __st.selectBox(0.3, 200, 1.2, 2000); __st.selectBox(0.8, 500, 1.6, 4000, 'add'); __st.selectRange(0.2, 0.6, 'sub'); __st.applyStroke('gain', { size: 80 }, pts);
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
