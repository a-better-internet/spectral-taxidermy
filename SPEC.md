# Spectral Taxidermy — Living Spec

Status: **v1.0 — APPROVED by the user 2026-12-24 (all defaults in §6). Prototype 1 built** (`index.html`; tests in `tests/acceptance.cjs`). Where §3–§5 and §5b/§8 disagree, §5b and §8 win.
Source brief: `docs/BRIEF.md`. This file records goals, decisions with reasons, and testable acceptance criteria. Update it after any work.

---

## 1. Summary and goals

A single offline `index.html` that turns an audio file into an editable spectrogram ("specimen") and resynthesises it, so sound can be designed with image-editor tools.

Goals for Prototype 1 (P1):
- **G1 Faithful freeze/thaw.** An unedited file plays and exports back with no measurable difference.
- **G2 Hear every stroke.** While painting, a short loop under the cursor updates audibly within 100 ms.
- **G3 Image-editor fluency.** Brushes, lasso, layers with blend modes, clone stamp, undo.
- **G4 Grafting works.** The cross-synthesis brush makes recognisable hybrids.
- **G5 Robust over complete.** Fewer features, each solid, tested and undoable. No silent data loss.

### 1.1 Critical review of the brief (what this spec changes or pins down)
1. **Live loop via AudioWorklet + frame streaming is the riskiest part of the brief.** Doing an iFFT on the audio thread under a real-time deadline, with frames streamed by postMessage, brings underruns, ordering bugs and code that is hard to test. A loop of ≤ 2 s costs < 10 ms to render in a worker. P1 re-renders short buffers instead (see D4). The AudioWorklet path is deferred.
2. **"No audible difference" is not testable.** It is replaced by a numeric reconstruction bound (AC1).
3. **Magnitude-only editing has phase consequences** that the brief only touches on. P1 defines one phase-source rule for each cell (D3). Users should expect "phasey" results where energy is moved, and Griffin-Lim is an opt-in remedy.
4. **Log-frequency display versus a linear STFT grid.** At 2048/48 kHz, bins are 23.4 Hz wide, so below about 200 Hz there are only about 8 bins. Bass regions look blocky and can't be painted finely. This is accepted and documented, and the "tonal" preset helps. A dual-resolution view stays out of scope.
5. **Memory grows with layers.** Each full-size field is about 23 MB. P1 caps layers and undo memory (D9, D10).
6. **Blend-mode semantics need numbers.** "Grey multiply = EQ" only works once neutral values and ranges are defined (D2).
7. **"Graft is intelligible as both sources" is subjective.** It stays a manual listening check, with an automated proxy beside it (AC17).

---

## 2. Prototype 1 scope

### In scope
| Item | Reason |
|---|---|
| Drag-and-drop and file-picker load, decode, 60 s cap | M1 core. The picker also makes Playwright tests easy. |
| STFT/ISTFT in a Web Worker, three presets (default 2048/512, transient 1024/256, tonal 4096/1024) | M1 core. Presets are cheap once the FFT exists. |
| WebGL2 spectrogram, log-frequency, magma colour map, zoom, pan, ruler | M1 core. The spectrogram is the hero of the UI. |
| Canvas2D display fallback | Required by `CLAUDE.md` ("fall back where feasible"). |
| Play all, loop selection, scrub-loop under cursor | M1/M2 core, and needed for G2. |
| Gain brush (gain and draw modes; soft, hard and textured tips), eraser | M2 core. |
| Lasso selection (delete, keep-only, invert, clip brushes to selection) | M2 core. |
| Tiled undo/redo (64 × 64) | M2 core. "No silent data loss." |
| Layer stack: Add, Multiply, Max, Mask; opacity, mute, solo | M3 core. Cheap once composite-per-bin exists. |
| Donor file as a layer | M3, and a prerequisite for graft. |
| Smear (time, frequency, both) and freeze | M3 core. Both rely on the phase-vocoder phase in D3. |
| Graft brush (cepstral cross-synthesis) | M4. This is the product's signature feature. |
| Clone stamp with optional pitch shift | M4. Small once brush infrastructure exists. |
| WAV export | M4. Without it the instrument produces nothing. |
| Griffin-Lim on export (opt-in, edited frames only) | M4. About 40 lines given the worker STFT. Off by default, so no risk to the default path. Last in build order, and the first thing cut if it slips. |
| Built-in test-specimen generator and `window.__st` test API | Makes offline demos and headless acceptance tests possible without fixture files. |

### Deferred (Prototype 2+)
| Item | Reason |
|---|---|
| AudioWorklet streaming resynthesis | D4 is more robust for P1. Revisit for long files or continuous scrubbing. |
| Partial picker / tracker (M5) | Needs tracking, line-selection UI and retuning. Too big to make solid alongside the rest. |
| Warp / liquify (M5) | Needs a displacement-field UI and resampling. Weak value per effort. |
| Project save (JSON + compressed fields) (M5) | Compression and format design. P1 warns on unload instead (see Q4). |
| Stereo processing | Doubles memory and UI complexity. P1 mixes to mono (D7). |
| Dual-resolution view; files > 60 s; paging from IndexedDB | Brief marks these M5+. |
| Stretch ideas (mic, image import, specimen jars, wavetables) | Out of brief scope. |

### Build order and cut line (single builder)
1 Load, STFT/ISTFT and test API → 2 display → 3 play all → 4 gain brush, eraser, undo → 5 scrub loop → 6 lasso → 7 layers → 8 smear, freeze and PV phase → 9 donor and graft → 10 clone → 11 WAV export → 12 Griffin-Lim.
If time runs short, cut from the end (12 first). Export (11) must not be cut, so it may move ahead of 10.

---

## 3. Architecture decisions

**D1. Fixed analysis grid.** All fields share one grid of `F` frames × `K = N/2+1` bins, where `N` is the FFT size and `H` the hop. Frames are centred: the signal is zero-padded by `N/2` at both ends, and `F = ceil(len/H) + 1`. Analysis and synthesis both use a periodic Hann window. Synthesis is weighted overlap-add normalised by Σw². *Reason:* this gives perfect reconstruction at 75% overlap, including at the file edges, and makes AC1 achievable in Float32.

**D2. Data model: layers are Float32 magnitude fields.** Each layer has a `mag: Float32Array(F·K)` (linear magnitude), a `moved: Uint8Array(F·K)` flag ("energy here was moved or synthesised, so the original phase is invalid"), plus `blend`, `opacity`, `mute`, `solo` and `name`.
- Layer kinds: **Specimen** (bottom, blend fixed to Normal), **Donor** (from a file), **Paint** (starts empty).
- Neutral values: Add and Max = 0; Multiply = 1.0; Mask = 1.0. New Multiply and Mask layers are filled with neutral.
- Multiply and Mask values are linear gain, with Multiply clamped to [0, 4] (+12 dB) and Mask to [0, 1]. The display shows them in dB, with grey = 0 dB.
- Composite per cell, bottom to top, with `o` = opacity: Add `C += o·L`; Multiply `C *= lerp(1, L, o)`; Max `C = max(C, o·L)`. **Mask gates the layer directly below it only** (clip-mask, as in Photoshop): that layer's value is multiplied by `lerp(1, M, o)` before it is blended. *Reason:* "one layer gates another" means a specific layer, and a whole-stack gate would be the same as Multiply.
- Solo: if any layer is soloed, only soloed layers count (the Specimen is included only if it is soloed itself).
- The composite is recomputed only for dirty rectangles. *Reason:* each brush dab touches a small region, so compositing stays cheap and the display and audio can update at once.

**D3. Phase source per cell.** The main thread computes a `phaseSrc: Uint8` per cell alongside the composite:
`0` = specimen phase, `1` = donor phase, `2` = synthesised. The rule: take the layer that contributes the **largest magnitude** to the cell (Multiply and Mask only apply gain and never "contribute"). If it is the Specimen or Donor layer and its `moved` flag is clear, use that layer's stored phase. Otherwise the phase is synthesised.
Synthesised phase uses a phase vocoder with identity phase locking that works from magnitude alone:
- For each frame, find peaks in the composite magnitude.
- Estimate each peak's true frequency `f̂` by parabolic interpolation of log magnitude.
- Advance the peak phase: `φ(t,p) = φ(t−1,p) + 2π·f̂·H/sr`. If the cell in frame t−1 used original phase, start from that phase, so the join is continuous.
- Lock the bins in the peak's region to the peak phase using the analysis window's phase convention (alternating π per bin for a non-zero-phase Hann). The builder verifies the convention with a test.

This is computed in the worker as a forward pass, lazily, up to the last frame a render needs, and invalidated from the first dirty frame onward. *Reason:* gain edits keep their exact original phase, which keeps them transparent. Moved energy (smear, freeze, clone, graft with stretch or loop, paint layers) gets phase that is consistent from frame to frame. Because `f̂` comes from magnitude, pitch-shifted clones actually sound at the shifted pitch. Aligned graft uses donor phase, which sounds better than synthesised phase for a carrier.

**D4. Live playback: re-rendered buffers, not AudioWorklet streaming.** The worker renders time-domain audio on request. The main thread plays it with `AudioBufferSourceNode`s.
- **Scrub loop.** Length L defaults to 400 ms (range 100–2000 ms), centred on the cursor time. It is active while painting, or while hovering with scrub toggled on (`Q`). The loop seam has a baked-in 10 ms crossfade. After each dab, or when the cursor moves more than L/4, a re-render is requested: at most one in flight and one pending, with the latest request winning. The new buffer starts at the same loop offset with a 20 ms equal-power crossfade.
- **Play all and loop selection.** A chunk scheduler renders 250 ms chunks, keeping 2 chunks ahead, and schedules them back to back at sample-exact times. Each chunk is an exact slice of the full ISTFT (rendered with the frames that overlap it), so the joins are seamless. Edits made during playback are heard within ≤ 500 ms.
- *Reason:* there is no real-time-thread DSP and no AudioWorklet dependency. The same code renders live audio and export, so what you hear is what you export, and it can be tested offline. Measured latency (render < 10 ms plus a 20 ms fade) meets the 100 ms target. Cost: playback can't follow a continuously moving cursor sample-by-sample, which P1 accepts.

**D5. Worker ownership.** One DSP worker holds the specimen and donor **phase** fields, mirrors of the composite magnitude and `phaseSrc`, the synthesised-phase state, and the graft source fields. The main thread holds the layers, undo history and display. The main thread sends dirty-rectangle patches (composite magnitude and `phaseSrc`) after each dab. Message FIFO order guarantees a patch arrives before the render request that follows it. Large arrays move as transferables, and SharedArrayBuffer is used only behind `crossOriginIsolated`. *Reason:* phase never crosses to the main thread, messages stay small, and the main thread memory is lower.

**D6. Rendering.**
- **WebGL2 primary.** The composite is stored as dB in **R16F** textures, which are filterable in core WebGL2 without `OES_texture_float_linear`. The grid is split into texture tiles 2048 frames wide, because `MAX_TEXTURE_SIZE` can be 4096. A 256-entry magma LUT texture and a fragment shader map each screen pixel: y → frequency (log, from `fmin` = 30 Hz to Nyquist) → fractional bin, sampled linearly; x → frame.
- **Display range.** dB floor is −90 dB relative to the specimen's peak (adjustable −120 to −40 dB).
- **Updates.** Dirty rectangles are uploaded with `texSubImage2D`. Overlays (cursor, lasso, ruler) are drawn on a Canvas2D layer above.
- **Fallback.** Without WebGL2, a Canvas2D path writes `ImageData` at screen resolution using precomputed column and row → cell lookup tables, redrawing dirty screen rectangles only. An amber banner says "reduced performance".
- *Reason:* R16F gives enough precision for display and avoids extension dependencies, and tiling avoids texture-size failures.

**D7. Sample rate and channels.** Use `new AudioContext({sampleRate: 48000})`. `decodeAudioData` resamples every file to 48 kHz, and all analysis and export happen at 48 kHz. Stereo is mixed to mono as (L+R)/2. *Reason:* the grid becomes deterministic, donor and specimen grids always match, and memory is halved. The original rate is shown in the info bar.

**D8. Length cap.** Files longer than 60 s are **truncated to the first 60.000 s** with an amber notice (see Q3). Donors are conformed to the specimen's frame count: shorter donors are zero-padded, longer ones truncated. Alignment for graft is a separate setting (§4).

**D9. Tiled undo.** A history entry holds, for one layer, the tiles (64 frames × 64 bins) touched by an operation. Each tile stores a before copy and an after copy of `mag` and `moved` (about 20 KB per tile per state). The tile is snapshotted on first touch in a stroke. Structural and property operations (add, delete or reorder a layer; blend, opacity, mute, solo) are small entries of their own. The undo budget is 256 MB; when it is exceeded, the oldest entries are dropped and a one-time notice is shown. Re-analysis with a new STFT preset clears layers and history, and only after a confirm dialog. *Reason:* bit-exact restore with bounded memory. The tile snapshot also serves as the stroke base (D11).

**D10. Limits.** Up to 8 layers (about 23 MB each at default settings). Memory use is shown in the info bar. *Reason:* keeps the worst case under about 500 MB including the worker.

**D11. Brush model (shared by all brush tools).**
- The footprint is a circle of radius `r` in **screen pixels**. A cell is affected if the brush centre is within `r` of the nearest point of the cell's screen rectangle, so very tall bass bins can still be painted.
- Weight `w` = falloff(distance, hardness) × tip texture.
- Dabs are spaced every 0.25·r along the stroke, interpolated.
- Within one stroke, each cell's effect uses `wmax`, the largest weight seen so far, applied to the **stroke-start base**. Repeated passes in the same stroke therefore don't build up, while separate strokes do accumulate.
- If a lasso selection is active, brushes affect only cells inside it.
- The cursor shows size, hardness (as an inner ring) and opacity (as fill alpha).

**D12. Testability.** `window.__st` exposes:
- `loadFloat32(samples, sr)`
- `generateTestSpecimen(kind)` (sine, harmonic, noise burst, chirp)
- `applyStroke(tool, params, points)`
- `undo()` and `redo()`
- `getLayer(i)` (a copy)
- `render(range) → Float32Array`
- `exportWav(opts) → ArrayBuffer`
- `stats()` (timings, memory, latency samples)

*Reason:* acceptance tests in headless Chromium can run without audio hardware or fixture files. The API is harmless in production.

**D13. Failure handling.**
- Missing WebGL2 → Canvas2D fallback (D6).
- Missing `AudioContext` → editing and export still work; play controls are disabled with a message.
- Worker creation fails → a blocking error. There is no main-thread DSP fallback (`CLAUDE.md`).
- Decode failure → a message naming the file and the formats the browser supports.
- The `AudioContext` is resumed on the first user gesture.
- Unsaved edits → a `beforeunload` warning.

---

## 4. Tool behaviour (P1)

All tools write to the **active layer**, are undoable as one entry per stroke, and respect the lasso selection.

| Tool (key) | Behaviour | Parameters (default) |
|---|---|---|
| **Gain brush** (B) | *Gain mode:* `cell = base · 10^(g·o·wmax/20)`. *Draw mode:* `cell = lerp(base, A, o·wmax)` with absolute level A, for drawing tones into Add layers. On Multiply and Mask layers, gain mode scales the stored gain. Does not set `moved`. Alt inverts the sign of g. | size 32 px (2–400), hardness 0.5, opacity 1, gain −12 dB (−60…+24), level A −30 dB, tip soft / hard / textured (seeded noise, scale 4 px) |
| **Eraser** (E) | `cell = lerp(base, neutral, o·wmax)`, where neutral comes from D2. | size, hardness, opacity |
| **Lasso** (L) | Draw a freehand polygon in screen space. A cell is selected if its centre is inside, shown as marching ants. Actions: **Delete** (erase inside, `Del`), **Keep only** (erase outside within the time span of the active layer, `Shift+Del`), **Invert** (`Ctrl+I`), **Deselect** (`Esc`). Loop-selection playback uses the selection's time span. | feather 0–20 px (2) |
| **Smear** (S) | Smudge. The brush picks up base magnitude under the dab and deposits it along the drag: `cell = lerp(cell, carried, strength·wmax)`, then `carried = lerp(carried, cellBase, pickup)`. The axis constrains motion: **time** ignores vertical drag, **frequency** ignores horizontal drag, **both** is free. An optional 1-D Gaussian blur of the carried buffer along the axis ("diffuse"). Sets `moved`. | axis time, strength 0.8, pickup 0.1, diffuse 0 (0–16 cells), size, hardness |
| **Freeze** (F) | Press at time t0 and drag to t1. Frames between t0 and t1 receive frame t0's magnitude, taken from a snapshot of the active layer at stroke start, weighted by the brush's vertical profile (or the full height). Fade-in over n frames from the existing content. Sets `moved`, so phase comes from the phase vocoder (constant `f̂` gives a stable sustain). | band brush / full (full), fade-in 4 frames, trim 0 dB |
| **Clone stamp** (C) | Alt-click sets the source. The offset (Δt in frames, Δy in screen px) is fixed at the first dab and stays fixed for later strokes when "aligned" is on. With **pitch shift on**, the frequency ratio is `2^(Δoctaves(Δy))` and the destination bin k reads source frequency `f_k / ratio` (linear interpolation). With it off, the shift is a constant bin offset. Sources: a composite snapshot at stroke start (default) or the active layer. The result is blended with `o·wmax`. Sets `moved`. | aligned on, pitch shift on, source composite, size, hardness, opacity |
| **Graft** (G) | `target = Es(t,k) · Wd(m(t),k)`, where Es is the specimen's cepstrally smoothed envelope and Wd = donor / donor-envelope (whitened, normalised to unit mean). `cell = lerp(base, target, o·wmax)`. Time mapping m: **aligned** m(t)=t (phase from the donor); **stretch** maps the donor's length to the specimen's; **loop** m(t) = (t − t_strokeStart) mod donorFrames. Stretch and loop use synthesised phase. Es and Wd are precomputed in the worker when the donor loads and when the lifter changes. Requires a donor (the tool is disabled otherwise, with a tooltip). | lifter order 30 (8–120), alignment aligned, size, hardness, opacity |

**Layers panel:** add Paint layer (Add / Multiply / Max / Mask), load donor, delete, reorder (drag), rename, blend, opacity, mute (M), solo, and a select-active indicator. A donor layer is added **muted** with Add blend (Q7).
**Transport:** play/stop all (Space), loop selection (Shift+Space), scrub toggle (Q), loop length, master gain, and time and level readouts in monospace.
**STFT panel:** preset selector. Changing it re-analyses after a confirm dialog that warns edits will be cleared (D9).
**Export:** WAV, mono, 48 kHz, 24-bit PCM (default) or 32-bit float. Same sample count as the specimen. If the peak exceeds 0 dBFS, a warning offers to normalise to −1 dBFS. The Griffin-Lim option (off, 8, 16 or 32 iterations, default off) runs on frames containing `phaseSrc=2` cells ±4 frames. Magnitudes and non-synthesised phases stay fixed. Progress and cancel are shown.
**View:** wheel = time zoom at cursor, Shift+wheel = frequency zoom, drag with middle button or hold Space = pan, `0` = fit. Every control has a tooltip that shows its shortcut.

---

## 5. Acceptance criteria

[A] = automatable in headless Chromium with Playwright via `window.__st`. [M] = manual check (listening or visual). Unless stated otherwise, inputs come from the built-in generator at 48 kHz.

**Load and analysis (M1)**
1. [A] An unedited specimen (each generator kind, and all 3 presets) renders through the ISTFT with reconstruction error ≤ **−80 dB** relative to the input RMS, over the full length including the edges.
2. [A] Export of an unedited specimen produces a valid RIFF/WAVE file (header fields correct, mono, 48 kHz, 24-bit) with **the same sample count** as the decoded input, and 24-bit quantisation error ≤ −120 dBFS RMS against the render.
3. [A] A 90 s input is truncated to exactly 2,880,000 samples and an amber notice is visible. A stereo input with L = −R loads as silence (mono-sum check).
4. [A] Loading a corrupt file shows an error message and leaves the app usable (no uncaught exception).
5. [A] Analysis of a 60 s file finishes in ≤ 3 s on the CI machine, with the main thread never blocked > 50 ms (long-task observer).
6. [A] The display starts and shows a non-blank spectrogram on WebGL2. With WebGL2 forced off (`?nogl`), the Canvas2D fallback shows the same image (sampled pixels agree within ΔE < 10) and shows the banner.

**Brush, undo and live loop (M2)**
7. [A] A gain-brush stroke followed by `undo()` restores the layer's `mag` and `moved` **bit-exactly**. `redo()` reproduces the post-stroke state bit-exactly. The same holds for every in-scope tool and for lasso Delete / Keep-only.
8. [A] A −∞ eraser stroke over a band reduces the render's energy in that time/frequency region by ≥ 60 dB. Cells outside the brush and selection are bit-identical.
9. [A] Gain brush −12 dB at opacity 1 with a hard tip on a sine reduces its rendered level by 12 ± 0.5 dB. Repeated passes within one stroke give the same result as a single pass (D11).
10. [A] Scrub-loop latency: from a dab event to the scheduled start of the updated buffer is ≤ **100 ms** (95th percentile over 50 dabs, from `stats()`).
11. [A] Main-thread cost per dab (composite, display upload and patch post) is ≤ 8 ms median at size 64 px on the CI machine. [M] Painting feels smooth at 60 fps on a typical laptop.
12. [A] Chunked play-all output, concatenated, matches the full render with a maximum absolute difference ≤ 1e-6 (seamless chunks).
13. [M] The scrub loop and the buffer swaps play without clicks.

**Layers, smear and freeze (M3)**
14. [A] Blend maths: for random small fields, the composite equals the D2 formulas within 1e-6 for each mode, including opacity, mute, solo and Mask-clips-below. A neutral Multiply layer (all 1.0) leaves the render bit-identical.
15. [A] Freezing one frame of a 440 Hz sine (off bin centre) over 2 s gives output whose RMS in 50 ms windows varies by < 1 dB and whose estimated frequency stays within 440 ± 2 Hz (no warble).
16. [A] A time-axis smear of a 50 ms harmonic burst across 2 s produces sustained energy whose RMS envelope (50 ms windows) varies by < 3 dB across the middle 80%. [M] A drum hit smeared into a drone sounds stable without warble (brief's M3 criterion).

**Graft, clone and export (M4)**
17. [A] Graft at opacity 1 over the full specimen (harmonic donor, noise-burst specimen): the output's cepstral envelope correlates ≥ 0.9 with the specimen's, and its whitened spectrum correlates more strongly with the donor's than with the specimen's. [M] Whale-onto-door style test: both sources are recognisable.
18. [A] Clone with pitch shift on, Δy = +1 octave, applied to a 440 Hz sine: the cloned region's dominant frequency is 880 ± 5 Hz.
19. [A] Export of an edited specimen is valid WAV of the same length. With Griffin-Lim set to 16 iterations, spectral inconsistency (‖STFT(ISTFT(X)) − X‖ / ‖X‖ over the edited frames) is lower than with it off, and frames without `phaseSrc=2` cells are bit-identical to the export without Griffin-Lim. Cancel aborts within 500 ms.

**Robustness and rules**
20. [A] `index.html` makes zero network requests when opened via `file://` (request log). Strings `http://` and `https://` appear only in comments or `xmlns`.
21. [A] There are no uncaught errors or console errors during a scripted session covering every tool, undo/redo × 20, layer ops, preset change and export.
22. [A] The undo budget is enforced: after strokes totalling more than 256 MB of tiles, memory stays bounded and the notice is shown once.
23. [M] The visual rules in `CLAUDE.md` are met (palette, layout, 12–13 px controls, a tooltip with shortcut on every control). Before/after screenshots are attached to the build report.

---

## 5b. Critique of v0.1 (independent critic) — fixes to adopt on approval

These are technical corrections, not choices for the user. **Adopted on approval**; §8 records how each was implemented.

1. **Graft data placement.** Brushes run on the main thread but the specimen envelope (Es) and whitened donor (Wd) lived only in the worker. Fix: compute graft dabs in the worker. Replace the boolean `moved` flag with a per-cell `phaseTag` {original, donor, synth} so aligned graft uses donor phase.
2. **Smear must sustain.** A pickup-based smudge decays to silence, so AC16 (drone from a hit) would fail. Fix: the default mode becomes *sustain* (a max-hold/decay kernel along time with a length parameter); smudge stays optional.
3. **Memory and undo.** The worst case is about 700 MB, not 500. Fix: cap undo at 128 MB, count layer-delete snapshots in that budget, and make a preset change undoable when it fits, otherwise ask for a confirm that names the loss.
4. **Simpler play-all.** Drop the chunk scheduler. Render the whole buffer or the selection (about 100 ms for 60 s), then debounce re-renders and swap with a crossfade. Drop AC12.
5. **Phase vocoder details.** Use zero-phase (fftshift) frames. Advance each peak's phase from the matched peak in the previous frame. Decide the phase source per locking region. Floor Σw² at the file edges.
6. **Load stays responsive.** Do the dB conversion in the worker. Use texture layout x = bin, y = frame, and upload R16F from `gl.FLOAT` data.
7. **Graft guards.** Add a log floor before cepstral smoothing, use per-frame unit-mean whitening, and gate silent donor frames. AC17 metric: Pearson correlation of log envelopes, averaged over frames.
8. **AC fixes.**
   - Run headless audio with the autoplay flag.
   - Inset the compared ranges by one window.
   - Add tests: click detection at phase joins; a max-configuration memory run; graft stretch and loop modes; a donor shorter than the specimen; the display refreshes after undo; a Draw-mode tone over pink noise (which adds a pink-noise generator).
9. **Underspecified points.** Freeze the clone's Δy-to-octave conversion at stroke start. When the clone source is the composite, write the difference so it doesn't double-count. See Q10–Q13 for the rest.
10. **Scope trims.** Cut the textured tip and the colour ΔE fallback test; keep a smoke test of the fallback. Griffin-Lim: see Q5.

## 6. Open questions for the user

**Resolved: the user approved every default below (2026-12-24).**

1. **Live audio approach.** Use worker-rendered short buffers with crossfaded swaps (D4) instead of the brief's AudioWorklet frame streaming. *Default: approve.* It is more robust and testable, it meets the 100 ms target, and AudioWorklet can come later.
2. **Mono, 48 kHz internally.** Mix stereo to mono, resample everything to 48 kHz, export mono 48 kHz 24-bit. *Default: approve.* Stereo comes in P2.
3. **Files over 60 s.** Truncate to the first 60 s with a warning (rather than reject). *Default: truncate.*
4. **Project save.** Defer to P2, so a reload loses work and P1 only warns on unload. *Default: defer.* Alternatively, a quick uncompressed save could be added at a cost of about 1 day.
5. **Griffin-Lim.** Include it as an opt-in export option, off by default and first to be cut if time runs short. *Default: include.*
6. **Partial picker and warp.** Defer both to P2. *Default: defer.*
7. **Donor layer audibility.** A loaded donor is added **muted** (it serves mainly as the graft source), and you unmute it to mix. *Default: muted.*
8. **Target browsers.** Desktop Chromium is primary and tested. Firefox and Safari are best effort, with no mobile or touch support in P1. *Default: approve.*
9. **Test hooks in the shipped file.** Ship the built-in test-specimen generator (also useful for teachers and demos) and the `window.__st` test API in `index.html`. *Default: approve.*

10. **Smear semantics.** *Default: sustain/blur is the default mode; smudge is an option.*
11. **Painting on the Specimen.** Allow it directly (undo covers it), or have the gain brush auto-create a Multiply layer? *Default: allow, with a hint.*
12. **What the canvas shows.** *Default: always the composite, with an optional grey overlay of the active Multiply/Mask layer.*
13. **Export range.** *Default: both the full file and the loop or selection.*
14. **Graft over a silent donor region.** *Default: output silence (gated), not whitened noise.*
15. **Performance baseline for timing ACs.** *Default: the cloud container in headless Chromium, with thresholds relaxed ×2 for software GL; real-GPU checks are manual.*

---

## 8. Implementation notes (Prototype 1 build)

Decisions made while building, with reasons. Each one either refines or overrides §3–§5.

**I1. Graft data (§5b-1).** The worker computes Es and Wd when a donor loads or the lifter changes, then transfers them to the main thread, and graft dabs run there like every other brush. *Reason:* one brush engine, and undo stays simple. It costs about 2 × 23 MB at 60 s.

**I2. Phase tags.** Each layer has a per-cell `tag: Uint8Array` that replaces `moved`, with values 0 = specimen phase, 1 = donor phase and 2 = synthesised.
- Specimen layers start at 0, donor layers at 1 and paint layers at 2.
- Aligned graft writes 1. Smear, freeze and clone write 2, as do Draw on Add/Max layers and stretch/loop graft.
- The composite takes `src` from the layer with the largest contribution, as in D3.

**I3. Phase vocoder.**
- Frames use zero-phase (fftshift) analysis.
- Peaks are local maxima above −80 dB re the frame maximum.
- A synthesised peak advances from the previous frame's *output* phase at its bin. Bins locked to a moved peak share its phase, so peak tracking falls out naturally.
- The frequency estimate is the **power centroid** over the peak lobe (±3 bins, stopping at troughs), replacing parabolic interpolation. *Reason:* the log-parabolic fit is biased by about 0.25 bin on stretched (pitch-shifted) peaks. It measured 885.5 Hz against a target of 880, while the centroid gives 880.4 Hz.
- Each region's synthesised cells lock to the region peak's phase, whatever that peak's phase source.

**I4. Smear.**
- *Sustain* (default) is a recursive max-hold with decay along time: `h = max(base, h·d)`, with lookback `length` (default 4 s) and `decay` (default 1 dB/s).
- *Frequency* is a Gaussian blur with σ = `diffuse` bins; *Both* applies the hold, then the blur.
- *Smudge* drags the current content along the stroke and is not idempotent within a stroke.

**I5. Undo.**
- A tile stores only its pre-stroke copy. Undo and redo **swap** that copy with the layer, so one copy per tile is enough and memory halves.
- The budget is 128 MB; the oldest steps are dropped, with a one-time notice.
- Deleting a layer stores the whole layer, counted in the budget.
- A preset change is an undoable `grid` entry whenever the old layers fit the budget. Undoing it re-analyses with the old preset, which is deterministic, so the worker phases are restored exactly. If the old layers don't fit, the user must confirm a non-undoable change first.

**I6. Playback.**
- Play-all renders the whole file once. When edits happen during playback, it re-renders after a 150 ms debounce and swaps in the new buffer at the current position with a 20 ms equal-power crossfade.
- The chunk scheduler and AC12 are dropped (§5b-4).
- The scrub loop works as in D4 and always plays while painting.

**I7. Behaviour changes from §4.**
- The eraser on a **Mask** layer closes the gate (writes 0) instead of writing neutral 1. This matches image editors; Draw at −30 dB reopens the gate.
- **Keep only** erases outside the selection over the whole active layer.
- Layer reorder uses ▲/▼ buttons instead of drag.
- The textured tip is cut (§5b-10).
- The canvas has an "active layer only" view (`V`) rather than an overlay; gain layers appear in grey (Q12).

**I8. Load path.** For a lone specimen, the composite equals the specimen, so loading skips the full recomposite and uses the dB field the worker computed. The main thread's longest task when loading 60 s is about 0 ms in tests. The original sample rate is read from the WAV header, because `decodeAudioData` resamples; for other formats it is unknown and shown as 48 kHz.

**I9. UI.** Notice banners let pointer events through (only their close button takes clicks), because notices covering the canvas blocked lasso strokes during UI testing.

### Test results (headless Chromium, SwiftShader; `node tests/acceptance.cjs`)
All 20 automated checks pass: AC1–AC11, AC14–AC22, with AC12 dropped. Headline numbers:
- Reconstruction error is −149 dB in the worst of 18 cases.
- Undo and redo are bit-exact for all 10 operations.
- Scrub-loop p95 latency is about 23 ms.
- Freeze holds within 0.04 dB and 0.0 Hz.
- Smear sustains with 1.6 dB of envelope spread.
- Graft envelope r = 0.97.
- Clone lands at 880.4 Hz.
- Griffin-Lim residual falls from 0.36 to 0.045.
- Undo stays within its 128 MB budget.

The manual checks (AC13 clicks by ear, AC16/AC17 listening, AC23 visual rules) need a human with speakers.

### Review round 1 (independent reviewer, read-only) — fixed
1. **Phase tags.** A cell now changes its phase source only when its value moves by more than about 0.1 dB, so a zero-opacity or no-op stroke leaves the render bit-identical (new test UI1).
2. **Layer opacity drag.** Dragging no longer rebuilds the panel mid-drag (UI1).
3. **Edit gate.** One `canEdit()` gate (no stroke in progress, not busy) now covers every mutation: undo/redo, layer and property operations, selection operations, preset change, donor load and export. Ctrl+Z mid-stroke is ignored (UI1), and edits during export or re-analysis are blocked.
4. **Blend family switch.** Switching between level modes (Add, Max) and gain modes (Multiply, Mask) resets the layer to the new neutral value as one undoable step, after a confirm if the layer had content. Donor layers offer only Add and Max.
5. **Donor replacement.** Replacing the donor clears the undo history (the confirm says so) and marks the document dirty.
6. **Playback.**
   - The play position resets on load and when playback ends.
   - Swap offsets include the 5 ms scheduling lead, so there is no replay or combing.
   - Releasing Shift before Space after Shift+Space no longer starts Play.
7. **Undo budget.**
   - "Add layer" entries no longer charge the live layer's size.
   - A preset change is undoable whenever the old layers alone fit the budget; older steps are evicted to make room.
8. **Smaller fixes.**
   - The clone source resets on a preset change.
   - Exporting a selection keeps the unsaved-edits warning.
   - An inverted selection's span is the whole file.
   - Graft is disabled, with a tooltip, until a donor is loaded.
   - Scrub latency is measured from the start of the dab, and superseded requests keep the oldest dab time.
9. **Tests added.**
   - AC7b: structural undo/redo round-trips 8 operations, including preset change, to an identical state.
   - UI1: real mouse and keyboard checks.
   - AC17 now checks donor identity in stretch and loop modes.
   - AC19 checks unedited samples on both sides of the edit.

**Current result: 22/22 automated checks pass.**

### Still open (not done in P1)
- **Lasso feather** (§4) is cut from P1, because selections are hard-edged; brush hardness gives soft edges.
- **Play-all job replacement.** A queued play-all render can in principle be replaced by another queued job, leaving Stop shown with no sound until the next action. This is not reproduced; the rule is latest-wins.
- **Manual checks.** AC13 (no clicks by ear), the AC16/AC17 listening checks and AC23 (visual rules) need a person with speakers.
- **Reviewer's alternative.** Have the worker own the whole document (layers, history), with the main thread sending commands. That would remove the mirrored state; consider it for P2 together with splitting the file.

### Bug fix after round 1: invisible pointer (reported by the user)
**Symptom.** Before a file was loaded, the mouse pointer vanished everywhere over the stage except on the buttons.

**Cause.** `#overlay` always had `cursor: none`, because the app draws its own brush cursor, but nothing is drawn until a specimen is loaded.

**Fix.**
- The system cursor now shows until a specimen is loaded.
- After that, the drawn cursor replaces it.
- Holding Space shows a grab hand, and panning shows a grabbing hand.

**Why the agents missed it.**
- Playwright screenshots never include the system pointer.
- The tests checked only the drawn overlay, and only after load.
- The reviewer reads code against the acceptance criteria, and no criterion covered pointer visibility.

**AC24 (new, automated).**
- The pointer is never invisible: on the empty stage the computed cursor is not `none` at any sampled point.
- After load, the drawn cursor actually draws pixels under the pointer.
- Space shows `grab`.

**Rule for future rounds:** every UI state (empty, loading, loaded, busy, panning) is checked for a visible pointer, with an acceptance criterion per state.

## 7. Change log
- v0.1 (2026-12-24): initial draft from brief. Not yet approved.
- v0.1a (2026-12-24): critic findings (§5b) and questions 10–15 added. Not yet approved.
- v1.0 (2026-12-24): approved by the user with all defaults; Prototype 1 built; §8 implementation notes added.
- v1.1 (2026-12-24): review round 1 fixes; tests AC7b and UI1 added; open items listed.
- v1.2 (2026-12-24): invisible-pointer bug fixed; AC24 added.
