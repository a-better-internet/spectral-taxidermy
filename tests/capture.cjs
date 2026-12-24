// Captures named UI states for before/after comparison (CLAUDE.md rule 6).
// Usage: node tests/capture.cjs <prefix>   -> docs/screens/<prefix>-<state>.png
'use strict';
const path = require('path');
const { chromium } = require('playwright');
const FILE = 'file://' + path.resolve(__dirname, '..', 'index.html');
const OUT = path.resolve(__dirname, '..', 'docs', 'screens');
const prefix = process.argv[2] || 'shot';
(async () => {
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: 1400, height: 820 }, deviceScaleFactor: 2 });
  const shot = (n, clip) => p.screenshot({ path: path.join(OUT, `${prefix}-${n}.png`), clip });
  await p.goto(FILE); await p.waitForTimeout(400);
  await shot('empty');
  await p.evaluate(async () => {
    await __st.ready; await __st.generateTestSpecimen('slam'); await __st.loadDonorFloat32(__st.generate('glide'), 'whale');
    document.querySelectorAll('.banner,.toast').forEach(e => e.remove());
    __st.setActive(0);
    __st.applyStroke('graft', { size: 260, opacity: 1 }, [{ t: 0.25, hz: 300 }, { t: 1.4, hz: 500 }]);
    if (__st.toolParams.pen){
      __st.addLayer('add');
      __st.applyStroke('pen', { tlevel: -30, harmonics: 6, rolloff: 4 }, [{ t: 0.15, hz: 180 }, { t: 2.3, hz: 520 }]);
      __st.applyStroke('harm', { size: 50, tlevel: -34, harmonics: 10 }, [{ t: 1.6, hz: 900 }, { t: 2.2, hz: 900 }], { shift: true });
    }
    __st.selectPolygon([{ t: 1.7, hz: 3000 }, { t: 2.3, hz: 3000 }, { t: 2.3, hz: 9000 }, { t: 1.7, hz: 9000 }]);
    document.querySelectorAll('.banner,.toast').forEach(e => e.remove());
  });
  const box = await p.locator('#overlay').boundingBox();
  await p.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.45);
  await p.keyboard.press('b');
  await p.waitForTimeout(300);
  await shot('loaded');
  await shot('toolbar', { x: 0, y: 0, width: 360, height: 620 });
  await shot('panel', { x: 1100, y: 40, width: 300, height: 740 });
  await shot('transport', { x: 0, y: 760, width: 1400, height: 60 });
  if (process.argv[3] !== 'p1'){
    await p.keyboard.press('h'); await p.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.62); await p.waitForTimeout(200);
    await shot('harmonic-cursor', { x: box.x + box.width * 0.3 - 260, y: box.y + box.height * 0.62 - 330, width: 520, height: 400 });
    await shot('panel-harmonic', { x: 1100, y: 40, width: 300, height: 740 });
    await p.keyboard.press('p'); await p.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.5); await p.mouse.down();
    await p.keyboard.down('Shift'); await p.mouse.move(box.x + box.width * 0.85, box.y + box.height * 0.45, { steps: 6 }); await p.waitForTimeout(150);
    await shot('pen-drawing'); await p.mouse.up(); await p.keyboard.up('Shift');
    await p.keyboard.press('r'); await p.mouse.move(box.x + 420, box.y + 120); await p.mouse.down(); await p.mouse.move(box.x + 640, box.y + 300, { steps: 5 }); await p.mouse.up();
    await p.keyboard.down('Shift'); await p.mouse.move(box.x + 560, box.y + 250); await p.mouse.down(); await p.mouse.move(box.x + 760, box.y + 420, { steps: 5 }); await p.mouse.up(); await p.keyboard.up('Shift');
    await p.evaluate(async () => { __st.toast('Box select: Shift adds, Ctrl or Alt subtracts.'); __st.toast('Painting directly on the specimen. Undo covers it.', 'warn'); const P = __st.Player; P.ensure(); await P.ctx.resume(); P.setAB('A'); P.playAll(); });
    await p.mouse.move(box.x + 700, box.y + 200); await p.waitForTimeout(900);
    await shot('box-select-ab-toasts');
    await shot('transport-playing', { x: 0, y: 760, width: 1400, height: 60 });
  }
  await b.close();
})();
