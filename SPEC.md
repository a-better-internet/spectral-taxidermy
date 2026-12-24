# Spectral Taxidermy — Living Spec

Status: **v1.4 — Round 2 APPROVED by the user 2026-12-24 (all defaults in §9.10) and built above the cut line** (`index.html`; tests in `tests/acceptance.cjs`). P1 (§1–§8) approved earlier with all defaults in §6. Precedence: §9.11 > §9.9 > §9.1–§9.8 > §5b/§8 > §3–§5.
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
- **Scrub loop.** Length L defaults to 400 ms (range 100–2000 ms), centred on the cursor time. It is active while painting, or while hovering with scrub toggled on (`Q`). The loop seam has a baked-in 10 ms crossfade. After each dab, or when the cursor moves more than L/4, a re-render is requested: at most one in flight and one pending, with the latest request winning. The new buffer starts at the same loop offset with a 20 ms crossfade (linear since v1.4, see §9.11; equal-power overshot on correlated buffers).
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
- Play-all renders the whole file once. When edits happen during playback, it re-renders after a 150 ms debounce and swaps in the new buffer at the current position with a 20 ms crossfade (linear since v1.4, see §9.11).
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

## 9. Round 2: UI polish and drawing tools (APPROVED, built above the cut)

Status: **approved by the user with all §9.10 defaults; build steps 1–10 done, step 11 as static cards (see §9.11).** It extends §3–§5 and §8; where they disagree, this section wins, and §9.9 (critic) and §9.11 (as built) win over §9.1–§9.8. One builder only (the app is still one file).

### 9.1 Goals
- **R2-G1 Looks like an instrument.** One coherent visual language: one icon set, one slider style, readouts that never wrap, notices that stay out of the way.
- **R2-G2 Draw sound, not blobs.** P1 can only paint round dabs. Round 2 adds tools that draw *clean tonal material* (partials, harmonic stacks) and *precise regions* (boxes, time ranges), which are what sound designers reach for first.
- **R2-G3 Hear the difference.** An A/B switch and a level meter make every edit easy to judge.
- **R2-G4 No regressions, never a lost pointer.** Every new UI state has a pointer-visibility check (§8 rule); every new tool is undoable bit-exactly; P1 checks keep passing.

### 9.2 Questioning "other drawing tools"
"More tools" can mean breadth (many brushes) or capability (things you cannot do today). Today's gaps, found by trying common sound-design tasks with P1:
1. *Draw a clean whistle, glide or chord.* The Draw-mode gain brush makes smeared, noisy blobs, because a round screen-space dab covers many bins. → **Partial pen** draws a line whose spectral profile is the analysis window's main lobe, so it resynthesises as a pure sinusoid.
2. *Draw a pitched tone with timbre, or remove a hum and all its harmonics.* Needs N lines at integer multiples. → **Harmonic brush** (draw or cut a harmonic stack).
3. *Select "1.2–1.8 s, 200 Hz–2 kHz" exactly, or "this whole time span".* Lasso is freehand only. → **Box select** and **time-range select**, with add/subtract modifiers and the feather that was cut from P1.
4. *Fade in/out, tilt EQ.* Possible today only with many gain strokes. → **Ramp** tool (below the cut line).
Texture spray, pen pressure and presets add breadth, not capability, so they are deferred (9.3).

### 9.3 Scope
**In (above the cut line unless marked):** A1 icons, A2 sliders/value fields, A3 layer cards, A4 toasts, A5 empty state, B1 grid, B2 cursor readout, B3 colour bar + colour maps *(below cut)*, B4 overview strip *(below cut)*, B5 playhead/loop region, B6 brush-cursor intent, C1 transport + meter, C2 A/B, a small logo mark *(below cut)*; tools: Partial pen, Harmonic brush, Box/time-range selection with modifiers, selection feather *(below cut)*, Ramp *(below cut)*. Reviewer items pulled in: **lasso feather** (fits the selection work) and **play-all job replacement** (fits the transport work).

| Deferred | Reason |
|---|---|
| C3 light "taxidermy" theme | Breaks the CLAUDE.md dark palette; needs user approval (Q3). Only the logo mark is proposed now. |
| Texture/noise spray brush | Cut in P1 (§5b-10); a random tip breaks the within-stroke idempotence that AC7/AC9 rely on. A Partial pen with *Width > 0* covers noise bands deterministically. |
| Pen pressure | Q8 targets desktop + mouse; no tablet in CI to test; mice report a constant 0.5, which needs special-casing. Small; do it with tablet testing (Q5). |
| Brush presets | Need persistence; project save is still deferred. `localStorage` on `file://` is per-browser and fragile. |
| Formant envelope per harmonic | A Multiply layer painted with the gain brush already shapes formants; a per-harmonic envelope editor is a lot of UI (Q6). |
| Polyline / multi-segment pen, selection edge handles | Depth over breadth: one straight-or-curved segment per stroke, redrag to reselect. |
| Worker-owns-document refactor (reviewer) | Belongs with the file split in P2. |

### 9.4 Design decisions
**U1 Icons (A1).** One inline `<svg><symbol>` sprite, 20×20 viewBox, 1.5 px stroke, `currentColor`, no fills except accents. Tool buttons 32×32; active tool gets a teal tint and a 2 px teal left bar. Same sprite for transport, eye (mute), headphones (solo), blend badges. *Reason:* the mixed Unicode glyphs render differently per OS and Gain's ◐ is tiny; inline SVG keeps AC20 (no requests).

**U2 Sliders and value fields (A2).** Style the **native** `<input type=range>` (`appearance:none`; 3 px track, teal fill via a CSS variable, 10 px thumb) rather than building a DOM slider. Bipolar params (gain, trim) fill from 0. Each value sits in a fixed-width (8ch) monospace field that never wraps: drag horizontally to scrub (1 step/px, Shift ×0.1), double-click to type, Enter commits, Esc cancels, arrows step. Cursor over the field is `ew-resize`. *Reason:* native ranges keep keyboard access, focus rings and the existing tests; the wrap bug is a layout bug (grid column too narrow), fixed by the fixed-width field.

**U3 Layer cards (A3).** Card = 96×24 thumbnail (max-pooled dB of the layer, current colour map, gain layers grey) + name + blend badge (`ADD`, `MUL`, `MAX`, `MASK`, teal outline) + eye/headphone icons + opacity value field. Thumbnails update incrementally for dirty columns, debounced 250 ms, off the stroke path. Specimen-label styling of names (small caps, thin rule) is used in the dark theme.

**U4 Toasts (A4).** Bottom-right of the stage, above the transport, max 3 stacked. Info auto-dismisses after 5 s (hover pauses); warnings (amber) and errors persist until closed. Toasts take pointer events only on their own box, with `cursor: default`; the drawn brush cursor hides while over a toast. The WebGL-fallback banner becomes a persistent amber badge in the info bar plus one toast. Blocking errors stay modal. *Reason:* notices over the canvas blocked strokes (I9) and cover the hero.

**U5 Empty state (A5).** The built-in harmonic + chirp generator is analysed at startup (≤ 200 ms, in the worker) and drawn by the normal renderer at 40 % brightness, drifting 20 px/s. Over it: a 2 px dashed teal drop zone (radius 12) with *Open file* and four demo cards (Harmonic, Chirp, Noise burst, Pink noise) each with a thumbnail. Drag-over brightens the zone. `prefers-reduced-motion` → static. The animation stops on load. System cursor visible throughout (AC24).

**U6 Canvas aids (B1, B2, B5, B6).**
- Grid: octave lines at each C (C1…C9, labelled on the ruler) at 12 % alpha, second lines at 8 %, tenths when > 200 px/s. Toggle `Ctrl+'`.
- Readout: a small mono label 16 px right/below the drawn cursor, flipping at stage edges: `1.234 s · 440.0 Hz · A4 +0¢ · −23.1 dB` (composite dB at the cell). A4 = 440 Hz, 12-TET. Shown on hover and while painting; toggle `I`. The footer readout stays.
- Playhead: 1.5 px `#e6ece9` line with a teal glow and a triangle on the time ruler. Scrub loop: teal band at 15 % alpha with edge ticks while active.
- Brush cursor intent: ring colour amber for boost (gain > 0, or Alt-inverted cut), teal for cut, `#e6ece9` for draw/harmonic/clone, muted for eraser; flips live when Alt is pressed. A 12 px tool icon sits at the ring's top-right. A disabled tool (Graft without donor) draws a slashed circle.

**U7 Transport (C1, C2).** 32 px icon buttons (play/stop, loop, scrub, A/B). LCD-style time `MM:SS.mmm` in 18 px mono, teal on an inset dark panel, showing play position (cursor time when stopped). Output meter: peak + RMS bars −60…0 dBFS from an `AnalyserNode`, peak hold 1.5 s, amber clip latch above 0 dBFS (click to clear).
**A/B** (`A`): *A* plays the decoded original samples (kept in memory, ≈ 11.5 MB at 60 s); *B* plays the edit. Switching keeps the position and crossfades 20 ms; works for play-all, loop and scrub. While on A, an amber `A · ORIGINAL` badge shows in the transport and on the stage; the spectrogram keeps showing the edit (Q4). Painting while on A switches to B (you must hear what you paint).
**Play-all fix (reviewer):** play-all requests get their own slot that a scrub or other job can never replace; Stop/Play state is derived from whether a source is actually scheduled.

**U8 Colour maps and colour bar (B3, below cut).** Maps: magma (default), inferno, and teal "specimen" (black → deep teal → `#3aa892` → pale mint → near-white, monotonic L*). The teal map loosens "magma/inferno-like" (Q2). A 10 px dB colour bar on the stage's right edge, ticks from floor to 0 dB; dragging it vertically sets the floor (`ns-resize`).

**U9 Overview strip and time ruler (B4).** A 16 px time ruler along the top of the spectrogram is **above** the cut, because time-range selection needs it. The 44 px overview strip above it (below cut) shows a min/max waveform of the latest full render (initially the original; refreshed in the worker 500 ms after the last edit, at lower priority than scrub), the view window as a teal box (drag = pan, drag edges = zoom, click outside = centre there), playhead and selection span.

**U10 Selection model.** The selection becomes a `Uint8` weight per cell (0–255) instead of a hard mask; brushes multiply their weight by it. Lasso, Box and Range all take **Shift = add, Alt = subtract**, otherwise replace. Feather (0–20 px, default 0) is converted at creation to frames and bins at the current zoom and applied as a separable 3-pass box blur. Selections stay non-undoable (they are not data), as in P1.

### 9.5 New tool behaviour
All write to the active layer, are one undo entry per stroke, respect the selection weight, and follow D11's `wmax` rule. "Kernel" = Hann main-lobe magnitude centred on the exact (fractional) bin of f, ±2 bins, so the PV centroid (I3) recovers f.

| Tool (key) | Behaviour | Parameters (default) |
|---|---|---|
| **Partial pen** (P) | Drag from A to B: a straight path in (time, log f), i.e. an exponential glide. **Shift** = constant pitch (horizontal). On release a midpoint handle appears; dragging it bends the path into a quadratic Bézier, re-applied from the stroke base each move. Enter, a new stroke or a tool change commits; Esc cancels the whole stroke (no history entry). For each frame on the path, every harmonic h ≤ N with h·f < Nyquist gets the kernel (widened to a Gaussian of *Width* cents if > 0). *Draw* mode: with target `T = A·10^(−roll·log2(h)/20)·kernel`, `cell = lerp(base, max(base, T), o)`, tag 2. *Gain* mode: `cell = base·10^(g·o·kernel/20)`, tag kept (cut a whistle). Attack/release fades at the ends. Note snap rounds A and B to 12-TET. | mode draw, level −30 dB, gain −24 dB, harmonics 1 (1–32), rolloff 6 dB/oct (0–24), odd only off, width 0 ¢ (0–200), attack/release 10 ms (0–200), snap off |
| **Harmonic brush** (H) | A round-dab brush whose frequency footprint is a harmonic stack: f0 = frequency at the dab centre; harmonics h = 1…N get the kernel (or *Width*); time extent = brush diameter with hardness falloff. **Shift** locks f0 to the stroke's first dab. Snap rounds f0 to 12-TET. *Draw* paints a pitched tone with timbre (tag 2); *Gain* cuts or boosts the stack (de-hum: f0 = 50 Hz, gain −60). | size, hardness, opacity, mode draw, level −30 dB, gain −24 dB, harmonics 8 (1–32), rolloff 6 dB/oct, odd only off, width 0 ¢, snap off |
| **Box select** (R) | Drag a screen rectangle; cells whose centre is inside are selected. Shift/Alt modifiers (U10). Marching ants as for lasso. | feather 0 px (0–20) |
| **Time-range select** (drag on time ruler) | Selects full height between t0 and t1; also sets the loop span. Modifiers as above. Available whatever the active tool. | feather (shared) |
| **Ramp** (U, below cut) | Drag A→B. Gain varies linearly in dB from *start* at A to *end* at B along the drag direction (projected in screen space); beyond the ends it holds the end values. Applies within the selection weight, or the whole active layer. Horizontal drag = fade, vertical = tilt EQ. Shift constrains to horizontal/vertical. Live preview (≤ 1 update / 50 ms), committed on release. Multiply/Mask clamps as in D2; tags unchanged. Quick buttons: Fade in, Fade out, Tilt. | start 0 dB, end −60 dB (−96 = −∞ … +24) |

### 9.6 Acceptance criteria (continuing from AC24)
**Pointer visibility (one check per state; one automated walk that samples `elementFromPoint` + computed `cursor` on a grid, and overlay pixels where `cursor: none`)**
25. [A] Empty state, with the animated background running: no sampled point over stage, drop zone or demo cards has `cursor: none`; cards show `pointer`.
26. [A] During file drag-over and during loading/analysis the stage cursor is `copy` / `progress`, never `none`.
27. [A] Loaded, for **every** tool including P, H, R, U: the drawn cursor draws pixels under the pointer and no element under it shows a system cursor (exactly one cursor). Graft without a donor draws the slashed circle.
28. [A] Partial pen with a pending handle: over the handle the drawn cursor changes to a move glyph; pixels drawn.
29. [A] Over a toast, the time ruler, the overview strip, the colour bar and value fields: system cursors `default`, `ew-resize`/`col-resize`, `grab` (view box) / `pointer`, `ns-resize`, `ew-resize`; the drawn cursor is hidden there.
30. [A] Busy (export with Griffin-Lim, preset re-analysis) and modal confirm: cursor `progress`/`default`, never `none`. Space-pan still shows `grab`/`grabbing` (AC24 kept).

**UI polish**
31. [A] At 1280×720 and 1920×1080 no `.val` field wraps (height = one line) for any tool's panel, and no control overflows the right panel.
32. [A] Every toolbar, transport, layer-card and panel control has a `title`; every one with a shortcut names it. Toolbar icons are inline SVG; AC20 still passes.
33. [A] Toasts: info disappears after 5 ± 0.5 s, warnings persist; no toast covers the stage centre; a stroke under a toast's area but outside its box paints normally.
34. [A] Value-field scrub: dragging 20 px right on Size raises it by 20; Shift gives 2; Esc during typing restores the old value. Layer-opacity scrub is one undo entry.
35. [A] Layer thumbnails change within 500 ms of a stroke and equal the max-pooled layer within 1 LSB.
36. [A] Readout: at 440 Hz shows `A4 +0¢`, at 446.4 Hz `A4 +25¢`, dB within 0.1 of `getLayer`-derived composite.
37. [A] Empty-state animation: zero rAF work per second after load; static under `prefers-reduced-motion`.
38. [A] A/B: the A path render equals the decoded input sample-exactly; switching during play changes position by ≤ 1 ms. [M] No click on switch.
39. [A] Meter: a full-scale sine reads −3 ± 0.5 dBFS RMS and 0 ± 0.5 dBFS peak; clip latch sets above 0 dBFS.
40. [A] Play-all can't be replaced: queue play-all, then 20 scrub requests; playback starts and the Stop state matches a scheduled source.
41. [A] (below cut) Colour maps: L* is monotonic for all three LUTs; dragging the colour bar changes the floor. Overview: dragging the view box by x px pans by the matching time ±1 frame.
42. [A] With all new overlays on, AC10 (scrub p95 ≤ 100 ms) and AC11 (≤ 8 ms per dab, ×2 for software GL) still pass.
43. [M] Before/after screenshots of empty, loaded, each new tool and the transport are attached; AC23 re-checked.

**Drawing tools**
44. [A] Partial pen, constant 1000 Hz, 1 s, Draw −20 dB, on an empty Add layer: dominant frequency 1000 ± 2 Hz; energy > 50 Hz away ≤ −40 dB re the partial; no click at ends (AC13 click detector).
45. [A] Glide 200→800 Hz over 1 s: estimated instantaneous frequency stays within ±1 % of the exponential path over the middle 90 %. Bézier bend moves the midpoint frequency as drawn ±2 %.
46. [A] Harmonics: N = 8, rolloff 6 dB/oct at 220 Hz → harmonic h level within ±1.5 dB of −6·log2 h; odd only → even harmonics ≤ −40 dB re fundamental.
47. [A] Harmonic cut: on the harmonic specimen, gain −60 at its f0 with N covering its harmonics reduces each by ≥ 40 dB, while energy midway between harmonics changes < 1 dB.
48. [A] Note snap puts endpoints/f0 within 1 ¢ of 12-TET.
49. [A] Box select selects exactly the cells whose centres are inside; Shift adds, Alt subtracts (set algebra checked on cells); time-range select covers all bins between t0 and t1.
50. [A] Feather 10 px: selection weight rises monotonically across the edge over 10 ± 3 px; a −60 dB gain stroke then shows a smooth (monotonic) transition.
51. [A] (below cut) Ramp 0→−60 dB horizontally over a sine: 50 ms RMS follows the linear-dB line within ±1 dB; vertical tilt on pink noise changes the slope by the set dB/oct ±1. A full 60 s layer ramp commits ≤ 300 ms after release.
52. [A] AC7 extended: every new tool (including a Bézier-edited pen stroke and an Esc-cancelled one, which leaves no entry) undoes and redoes bit-exactly. AC21 extended to the new tools and UI.

### 9.7 Build order and cut line
1 pointer-state test walk (AC25–30) against the current UI, so later steps can't regress it → 2 icons + sliders/value fields (A1, A2) → 3 toasts (A4) → 4 cursor intent, readout, grid (B6, B2, B1) → 5 time ruler, Box/Range select, modifiers, `Uint8` selection weight → 6 Partial pen (line, Shift, Bézier, harmonics, snap) → 7 Harmonic brush (shares the kernel) → 8 transport, meter, A/B, play-all fix (C1, C2) → 9 playhead and loop region (B5) → 10 layer cards + thumbnails (A3) → 11 empty state (A5)
**— cut line —** 12 colour maps + colour bar (B3) → 13 overview strip (B4) → 14 Ramp → 15 feather → 16 logo mark.
Cut from the end. Screenshots before/after for each UI step (CLAUDE.md). Reviewer runs after step 11 and again at the end.

### 9.8 Open questions for the user
1. **Tool set.** Add Partial pen, Harmonic brush, Box/Time-range selection (above the cut) and Ramp (below it); defer spray, pressure and presets. *Default: approve.*
2. **Teal "specimen" colour map.** It loosens "magma/inferno-like". *Default: include as an option; magma stays the default.*
3. **Light "taxidermy" theme (C3).** *Default: defer; add only a small logo mark and specimen-label styling for layer names in the dark theme.*
4. **What A plays.** *Default: the untouched decoded original; the spectrogram keeps showing the edit, with an amber `A · ORIGINAL` badge.* (Alternative: show the original spectrogram too.)
5. **Pen pressure.** *Default: defer until it can be tested on a tablet.* (Alternative: include, off by default, mapped to size and opacity.)
6. **Formants on the harmonic brush.** *Default: defer; shape formants with a Multiply layer.*
7. **Tuning reference.** *Default: fixed A4 = 440 Hz, 12-TET, for snap and readout.* (Alternative: an adjustable A4 field, 415–466 Hz.)
8. **Cursor readout.** *Default: on, toggle with `I`.*

### 9.9 Critique of the round 2 draft (independent critic) — fixes to adopt on approval
1. **Pending Bézier handle deadlocks the app.** Releasing the drag must commit a normal undo entry and keep `Tools.pending = {entry, path}`.
   - Dragging the handle amends that same entry.
   - Any edit action or tool switch commits the pending path first.
   - Esc cancels a pending path, and otherwise deselects.
   - Add ACs for undo, export, tool switch and Esc while a path is pending.
2. **De-hum depth.** In Gain mode, the pen and harmonic brush cut with a flat notch of ±(2 bins + Width) with cosine edges, not the lobe kernel, which reaches only about −30 dB. Warn when harmonic spacing is under 4 bins ("use Tonal"). Add a 50/60 Hz de-hum AC on the Tonal preset.
3. **Width > 0 is a thick tone, not noise,** because the phase vocoder locks the whole region. For a real noise band, add phase tag 3 (seeded random phase per cell, never locked). Fix the deferral table's claim about this.
4. **Glide accuracy.** Tag-2 peaks get a trapezoidal phase advance: the mean of the previous and current frame frequencies, times H. Re-run AC15 and AC18. Pen paths are single-valued in time: the handle is clamped between t(A) and t(B), and a purely vertical drag draws a one-frame tick.
5. **Pure-sine guarantee.**
   - Level means sine amplitude.
   - Harmonics stop at h·f < Nyquist − 2Δf, and f must be at least 2Δf.
   - Purity holds over quiet ground only; over existing content, mixed phase sources can beat. Say so in the hint.
6. **Harmonic brush.** Use one f0 per frame, interpolated along the path, instead of overlapping round dabs that stack several fundamentals. Brush diameter sets only the end fades.
7. **Cut line.** These move below the cut:
   - the Bézier handle (ship straight lines and Shift first);
   - the animated empty-state background (static demo cards instead);
   - layer thumbnails;
   - the `Uint8` selection weights, which go with feather; selections stay boolean above the cut.
8. **ACs.**
   - AC26: test `dropEffect`, because CSS cursors don't apply during OS drag-and-drop.
   - AC35: define the LSB reference.
   - AC45: give f(t_mid) explicitly.
   - AC43: becomes an automated capture script that saves before/after PNGs per build step to `docs/screens/` (CLAUDE.md rule 6), with manual sign-off.
   - Add an aliasing AC, a modifier-clash AC and the pending-state ACs.
9. **Visual rules.** Amber is the warning colour, so the boost cursor uses a warm white-orange; the A·ORIGINAL badge stays amber because it is a caution. The 18 px LCD readout is a flagged exception to the 12–13 px rule.
10. **Modifiers.** Alt-drag moves windows on some Linux desktops, so Ctrl/Cmd also subtracts from a selection. The grid shortcut becomes `K` instead of Ctrl+' (which needs a US layout).

### 9.10 Consolidated open questions (draft and critic), each with a proposed default
1. **Tool set:** Partial pen (straight lines with Shift for constant pitch), Harmonic brush and Box/Range select above the cut; Bézier handle, Ramp and feather below it; spray, pressure and presets deferred. *Default: approve.*
2. **Width on the pen:** a real noise band (random-phase tag 3) or just a thicker tone? *Default: noise band.*
3. **De-hum at 50/60 Hz** with a flat notch and a hint to use Tonal. *Default: must-have.*
4. **Teal "specimen" colour map** as an option, with magma staying the default. It sits below the cut. *Default: include as an option.*
5. **Light "taxidermy" theme.** *Default: defer; add only a logo mark and specimen-label styling in the dark theme.*
6. **What A plays in A/B.** *Default: the untouched original audio, with an amber `A · ORIGINAL` badge; the spectrogram keeps showing the edit.*
7. **Tuning:** fixed A4 = 440 Hz, 12-TET. *Default: fixed* (the alternative is an adjustable 415–466 Hz field).
8. **Cursor readout.** *Default: on, toggled with `I`; the grid toggles with `K`.*
9. **Boost cursor colour.** *Default: warm white-orange (amber stays the warning colour).*
10. **Pen pressure.** *Default: defer until it can be tested on a tablet.*

### 9.11 Implementation notes (Round 2 build)
**As built, above the cut line.** Build steps 1–10, plus step 11 as static demo cards (the animation is below the cut per §9.9-7).
- **Icons (U1).** One `ICONS` table of 20×20 path data feeds both the inline SVG sprite (`buildSprite()`, built at init by parsing HTML so no namespace URL appears in the file, keeping AC20) and `Path2D` icons drawn beside the canvas cursor.
- **Sliders and value fields (U2).** Native ranges are styled with a teal fill through `--f0`/`--f1`; bipolar ranges fill from 0. Each value field is a fixed-width monospace span:
  - drag to scrub at 1 step/px (Shift ×0.1);
  - double-click to type, Enter commits, Esc restores;
  - arrows step (Shift ×10).
  Layer-opacity scrubbing is one undo entry. Values are formatted from the step size (step ≥ 0.1 gives 1 decimal); "dB/oct" is shortened to "dB/o" so the widest value fits.
- **Toasts (U4).** Bottom-right, at most 3 (oldest goes first). Info closes after 5 s, and hover pauses the timer. Warnings and errors stay until closed. The Canvas2D fallback also shows a persistent amber `Canvas2D` badge in the transport.
- **Cursor (U6).**
  - The ring colour shows intent: warm white-orange `#f6d2ae` for boost, teal for cut, text colour for draw, muted for erase. Alt flips it live.
  - A **centre crosshair is always drawn**, so a huge or transparent brush never hides the pointer. AC27 caught this case with size 400 and opacity 0.
  - The tool icon sits at the ring's top-right.
  - The Harmonic brush and Pen show tick marks where each harmonic will land.
  - Graft without a donor draws an amber slashed circle.
  - Readout: `t · f · note ±cents · dB`, with A4 = 440 Hz and silent cells shown as `−∞ dB`.
  - Grid: octave lines at C, plus time lines.
  - Toggles: readout `I`, grid `K`.
- **Time ruler and selection (U9, U10).**
  - A 16 px ruler runs along the top. Dragging on it selects a full-height time range with any tool, and the cursor there is `col-resize`.
  - Box select is `R`.
  - Lasso, box and range all take modifiers: Shift adds; Ctrl, Cmd or Alt subtracts.
  - Selections stay boolean (§9.9-7). Each part keeps its polygon for drawing (subtracted parts are drawn muted and dashed).
  - Edge bins use a 1e-9 tolerance, so a box edge exactly on a bin centre includes that bin (AC49 found the float round-trip loss).
- **Tone tools (§9.5, §9.9-2/3/5/6).** `toneFrame()` writes one frame of a harmonic stack.
  - **Draw mode:** the target is sine amplitude × N/4 × the Hann main lobe (±2 bins, normalised). Width > 0 takes the max with a Gaussian of that width, and the cells get **phase tag 3** (a deterministic hash-random phase that is never locked). Sound layers use `max(base, target)`. Multiply and Mask layers lerp to the target gain: the first version used max there and could never cut, which AC52 found.
  - **Gain mode:** a flat notch of ±(2 bins + width) with a one-bin cosine edge.
  - **Harmonic limits:** h·f < Nyquist − 2Δf, and f ≥ 2Δf.
  - **Pen:** a straight line in (t, log f), single-valued in time. Shift holds the start pitch. It is re-rendered from the stroke base on every move (`Stroke.resetFrames`), with raised-cosine attack and release.
  - **Harmonic brush:** per frame, f0 is the falloff-weighted mean of the pitches of nearby dabs, and the weight is their maximum falloff. Shift locks f0.
  - Esc during any stroke restores it (`Stroke.cancel`) and leaves no history entry.
  - Snap rounds to 12-TET.
  - A one-time warning suggests Tonal when harmonics are less than 4 bins apart.
- **Phase vocoder (§9.9-4).** Synthesised peaks advance by the trapezoid ½(ω_prev + ω_cur)·H. `lastW` holds the previous synthesised row's per-bin region frequency and is reset when rows are not consecutive. AC15 and AC18 were unchanged (0.00 Hz; 880.4 Hz).
- **Transport (U7).**
  - Icon buttons and an LCD time display (18 px, the flagged exception from §9.9-9).
  - A **pre-fader** meter: sources feed a bus that goes to master, and the analyser taps the bus. It shows RMS, peak and a 1.5 s hold. The clip light latches above 0 dBFS; click it to clear.
  - **A/B (`A`):** A returns `S.specSamples` sample-exactly, without the worker. Painting while on A switches to B.
  - The **play-all / loop job has its own slot** (`pendingAll`) that runs before scrub jobs.
  - A **generation counter** (bumped by Stop, load and A/B) drops stale renders, so an old file's render can no longer play after a load.
- **Swaps (a real bug that AC39 found).** P1 crossfaded with equal-power sin/cos curves. Every swap here is between nearly identical buffers (a re-render after an edit, or A/B), so equal-power gives up to +3 dB. Worse, a swap that landed mid-fade, or on a cold or busy audio context, could briefly play both sources at full gain (measured: up to +5 dB on a 0.9 sine). The fix has four parts:
  - **linear** fades, which sum to exactly 1 for correlated buffers;
  - two gain stages per source (fade-in, fade-out), each automated once and never cancelled;
  - a new swap waits until the previous crossfade ends, so at most two sources overlap;
  - a new source's intrinsic gain starts at 0, so if the audio thread runs ahead of the scheduled events the source is briefly silent rather than at the default gain of 1.

  Verified by AC39: 6 rapid A/B swaps of a 0.9 sine peak at −0.92 dBFS. A stall test (15–30 ms main-thread stalls) and cold-page runs measure a total gain of exactly 1.
- **Layer cards (U3, without thumbnails).** Eye and headphone icons, small-caps names, a blend badge select (BASE/ADD/MUL/MAX/MASK), a kind stripe (orange specimen, violet donor, teal paint), and an opacity value field.
- **Empty state (U5, static).** A dashed drop zone, Open file, and four demo cards: Door + whale, Harmonic, Vowel, Pink noise. Drag-over sets `dropEffect = copy` and the copy cursor. Busy states show `progress` on the stage.
- **Before/after screenshots:** `tests/capture.cjs <prefix>` writes `docs/screens/<prefix>-*.png`. `before-*` shows P1; `after-*` shows round 2, including the harmonic cursor, the pen while drawing, box select with A/B and toasts, and the playing transport.

**Tests (`node tests/acceptance.cjs`): 46/46 passed at this point** (see §9.12 for the current count). New checks:

| Check | Result |
|---|---|
| AC25 | 88 empty-stage points, none with `cursor:none`; cards `pointer` |
| AC26 | drag-over `dropEffect` copy and cursor copy; analysis `progress` |
| AC27 | all 10 tools: system `none` and the drawn cursor visible at size 400 / opacity 0; graft slashed circle |
| AC29 | ruler `col-resize`; toast `default` with the drawn cursor hidden; value field `ew-resize` |
| AC30 | export busy `progress` |
| AC31 | 171 value fields checked at both extremes at 1280×720 and 1920×1080; none wraps or overflows |
| AC32 | every control has a title; 31 icon uses all resolve to a symbol |
| AC33 | info toast closes in 5 ± 0.5 s; max 3 |
| AC34 | scrub +20 / Shift +2 / Esc; opacity scrub = 1 undo entry |
| AC36 | `A4 +0¢`, `A4 +25¢`, `C4 +0¢`; dB error 0.000 |
| AC38 | A sample-exact; switch moves 0.000 ms |
| AC39 | RMS −3.01, peak 0.00 dBFS; clip latch; swaps peak −0.92 dBFS |
| AC40 | play-all survives 20 scrub requests |
| AC44 | 1000.0 Hz, −20.01 dBFS, off-partial −138 dB, no end click |
| AC45 | glide within 0.05 % (default preset) |
| AC46 | rolloff max error 0.01 dB; odd-only even harmonics −172 dB |
| AC47 | de-hum −58.9 dB at the harmonics, 0.05 dB midway (harmonic tone over pink noise, Tonal) |
| AC48 | snap ≤ 0.17 ¢ |
| AC49 | box/add/sub/range cell sets exact; DOM drags with Shift/Ctrl |
| AC52 | new tools undo/redo bit-exact; Esc-cancel leaves data and history unchanged |
| AC53 | 50 Hz mains de-hum: −59.7 dB, noise unchanged |
| AC54 | no aliasing: top harmonic and its lobe below Nyquist; nothing below the fundamental |
| AC55 | Ctrl+Z mid-pen-drag ignored (one entry); Esc mid-drag cancels; Alt-drag box subtracts |

AC10 and AC11 still pass with all overlays on (AC42). AC21 now also exercises the pen, harmonic brush and box/range selections.

**Differences from the draft, and things not done:**
- AC28 (pending Bézier handle), AC35 (thumbnails), AC37 (animated empty state), AC41 (colour maps, overview) and AC50/AC51 (feather, Ramp) are **below the cut and not built**.
- The `Uint8` selection weight is not built (it goes with feather).
- AC43 is covered by the capture script; manual sign-off by the user is still pending.
- AC38's "[M] no click on switch" is not yet checked by ear.
- **Known limit: fast glides at Tonal (4096/1024).** A 2 oct/s glide drawn at Tonal has one zero-crossing period off by about 12 %, because frames two hops apart carry different fixed frequencies and beat against each other. It is accurate at Default (0.05 %) and Transient (0.02 %). AC45 is specified at the default preset. A fix would need a chirp-shaped kernel per frame.
- The pen and harmonic brush are pure only over quiet ground. Over existing content, the mixed phase sources can beat (§9.9-5), and the tool hints do not yet say so.

**Still open after round 2:** everything below the cut (colour maps and colour bar, overview strip, Ramp, feather, logo variants, Bézier handle, thumbnails, animated empty state); the deferred items in §9.3; the P1 open list in §8.

### 9.12 Review round 2 (reviewer subagent) and fixes
The reviewer read the code (it cannot run it) and reported 5 high, 6 medium and 6 low-severity bugs, 6 spec gaps and 9 tests that passed without checking their criterion.
- **All bugs are fixed.** Every fix has a check that fails on the pre-fix code. The one exception is the dropdown-Space case, which headless Chromium cannot reproduce: the select's picker swallows the keyup.

| # | Finding | Fix | Check (fails before, passes after) |
|---|---|---|---|
| 1 | Crossfade backlog: every swap waited for the previous fade, so while painting, starts drifted further and further ahead; Stop silenced only the current source | A swap that arrives before the current source has started **replaces it at the same start time**; Stop fades or kills every live source; AC10 latency is measured to the scheduled start | AC56: 60 rapid swaps. Before: 1064 ms ahead, 48 sources still live after Stop. After: ≤ 14 ms, 0 live |
| 2 | Draw mode lost harmonics whose lobes overlap: Stroke.write is first-write-wins at equal weight | `toneFrame` builds the column max first, then writes each bin once | AC57 |
| 2b | (found while testing 2) Harmonics 3–4 bins apart were also resynthesised off pitch (160 Hz came out near 165 Hz and cancelled), because the neighbour's lobe biased the power centroid | The phase vocoder uses the **exact two-point Hann estimate** δ = (2a−1)/(a+1) when the other neighbour confirms a Hann lobe; otherwise it keeps the centroid, so stretched clone lobes are unchanged (AC18 880.3 Hz) | AC57: 80 Hz at Default, 50 Hz at Tonal, harmonics within 0.6 dB. Under 3 bins nothing can resolve them, so Draw warns to use Tonal |
| 3 | A/B before the first buffer left a silent "playing" state; so did a failed render | setAB re-issues the dropped play/loop job; a failed render resets the transport | AC40 |
| 4 | Shift+Space hid the drawn cursor | Shift+Space no longer sets pan mode | AC58 |
| 5 | Pointer invisible after the element under a still mouse vanished (demo card, closed toast) | Window-level last pointer position plus `syncPointer()` each frame | AC58 |
| 6 | A vertical pen drag or a click drew nothing; very low pitches were dropped silently | One-frame tick; warning below 2 bins | AC59 |
| 7 | Harmonic-brush pitch was a running mean (painting back did not retune it); frames narrower than the brush were missed | The dab nearest each frame owns its pitch (ties go to the later dab); nearest-frame fallback | AC59 |
| 8 | Invert / modify / invert gave a stale span | The span is always computed from the cells | AC59 |
| 9 | Stop before the render arrived lost the resume point | Keep `startPos` unless play-all is really playing | AC60 |
| 10 | Esc did not cancel a lasso/box/ruler drag | Esc cancels the drag and keeps the old selection | AC60 |
| 11 | Space released in a dropdown or text field toggled playback | Keyup acts only on a Space whose keydown was handled | AC60 (regression guard only, see above) |
| low | Phase depended on edit history: the first recomputed row after a patch skipped the trapezoid | `pvRow(t, freqOnly)` rebuilds the previous row's frequencies | AC61: incremental render = from-scratch render, bit-exact (was 0.147 off) |
| low | Info toasts evicted warnings | Info is evicted first | AC33 |
| low | Value fields did not take focus on click; the Alt colour flipped mid-stroke; a running loop ignored a new selection; the playhead stayed after playback ended | Fixed (focus on pointerdown; stroke Alt; `Player.reloop()`; `Overlay.dirty` on end) | — |

**Spec and CLAUDE.md gaps fixed:**
- `K`, `I` and `A` are listed in the View hint.
- Pen, Harmonic and Box have panel hints; the pen hint carries the "pure only over quiet ground" caveat.
- The de-hum warning also covers the pen's Cut mode.
- The Floor value is a value field.
- Controls are now at least 11–12 px: tool labels 12 px, key badges 11 px.
- The clone and freeze markers use the boost colour (amber stays for warnings).
- The Play button shows Stop while a play-all is requested or playing, and never in a stuck state (bug 3). A queued play can be cancelled with the same button.

**Tests strengthened:**
- AC24: cursor pixels counted with grid and readout off.
- AC33: warnings persist and survive eviction; a stroke beside a toast paints.
- AC34: the input opens; Enter commits.
- AC38: the source really swaps; loop and scrub also switch.
- AC31: the Graft panel is included.
- AC32: transport and header shortcuts are named.
- AC40: early A/B and Play toggles.
- AC53: threshold −40 dB.

**Results:** 52/52 checks pass (AC1–AC61 minus the below-cut ones), in two consecutive full runs.

## 7. Change log
- v0.1 (2026-12-24): initial draft from brief. Not yet approved.
- v0.1a (2026-12-24): critic findings (§5b) and questions 10–15 added. Not yet approved.
- v1.0 (2026-12-24): approved by the user with all defaults; Prototype 1 built; §8 implementation notes added.
- v1.1 (2026-12-24): review round 1 fixes; tests AC7b and UI1 added; open items listed.
- v1.2 (2026-12-24): invisible-pointer bug fixed; AC24 added.
- v1.3-draft (2026-12-24): §9 Round 2 draft (UI polish, Partial pen, Harmonic brush, Box/Range select, Ramp; AC25–AC52). Awaiting approval.
- v1.3a-draft (2026-12-24): critic findings (§9.9) and consolidated questions (§9.10) added. Round 2 not yet approved.
- v1.4 (2026-12-24): round 2 approved with all §9.10 defaults and built above the cut line (§9.11). Crossfades changed from equal-power to linear with never-cancelled two-stage gains, and stale renders are dropped. AC25–AC55 added (above-cut ones automated).
- v1.4a (2026-12-24): review round 2 fixes (§9.12): crossfade backlog and Stop, overlapping harmonics (column max plus the two-point Hann estimate in the phase vocoder), two more invisible-pointer paths, and transport stuck states. AC56–AC61 added.
