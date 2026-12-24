# Spectral Taxidermy — Design Brief (transcribed, December 2026)

*A spectrogram you can operate on. Freeze any sound into an image, then paint, cut, smear and graft it back to life.*

Spectral editors exist for repair: removing a cough or a hum. Spectral Taxidermy is for creation: stitching new creatures out of the anatomy of old sounds.

## 1. Goals
- **Image-editor fluency.** Brushes, layers, blend modes and a clone stamp. If you can use Photoshop, you can design sound here.
- **Hear every stroke.** Playback loops under the cursor while you paint, so edits are judged by ear, not by eye.
- **Cross-species grafting.** The signature feature: transplant one sound's spectral material onto another's shape in time.
- **One HTML file**, working offline, using drag-and-drop audio files.

## 2. Who it is for
Sound designers building creature vocals, magic and sci-fi effects, and impossible textures; experimental musicians; and teachers who want to show what a spectrum actually is.

Typical jobs:
- Graft the harmonics of a whale call onto the envelope of a slamming door.
- Erase everything but the partials of a bell, then smear them into a 20-second drone.
- Paint a rising formant by hand over pink noise for a riser.
- Clone-stamp a single breath into a rhythmic texture.

## 3. Core experience
**Freeze.** The user drops in a file of up to 60 seconds. It is analysed into a full-screen spectrogram (log-frequency, perceptual colour map) that becomes the base layer, the "specimen". A second file can be loaded as a "donor" layer.

**Operate.**

| Tool | Effect on the spectrum | Sound result |
|---|---|---|
| Gain brush | Boost or cut magnitude under the brush (soft, hard or textured tips) | Paint-in filtering, drawn tones, erased noise |
| Eraser / lasso | Remove a region, or keep only the selection | Isolate a partial, remove a transient |
| Smear | Blur along time (sustain), along frequency (diffuse) or both | Drones from hits, washed-out ghosts |
| Freeze | Hold a single frame and extend it over time | Infinite sustain of any instant |
| Clone stamp | Copy a region to the cursor, with optional pitch shift on vertical offset | Rhythmic repeats, harmonised copies |
| Graft | Donor fine structure × specimen spectral envelope (cross-synthesis), inside the brush | Talking doors, singing wind, creature hybrids |
| Partial picker | Detect sinusoidal tracks and select them as lines | Pull out harmonics to edit or retune them |
| Warp | Liquify-style push of time or frequency | Pitch bends and time stretches drawn by hand |

**Layers.** Each layer is a magnitude field with its own blend mode. Add mixes. Multiply acts as a filter, so a layer painted grey becomes a hand-drawn EQ curve over time. Max keeps whichever is louder per bin. Mask lets one layer gate another. Layers can be muted, soloed and have opacity, and are non-destructive throughout.

## 4. Audio engine
**Analysis**
- STFT with a 2048-sample Hann window and a hop of 512 (75% overlap) by default. A "transient" preset uses 1024/256 and a "tonal" preset 4096/1024.
- Store magnitude and phase per frame. 60 s at 48 kHz ≈ 5,600 frames × 1,025 bins ≈ 46 MB for magnitude + phase in Float32. Acceptable, but undo uses tiles.
- The FFT runs in a Web Worker, using a small radix-2 implementation inlined in the file.

**Resynthesis**
- Live loop: an AudioWorklet does inverse FFT and overlap-add on the frames under the playhead. Frames are sent from the main thread by postMessage transfer. SharedArrayBuffer only when cross-origin isolated.
- Phase handling: unedited bins keep original phase. Painted, smeared or frozen bins use phase-vocoder phase advance with identity phase locking around peaks.
- Final render: optional Griffin-Lim refinement (8–32 iterations) in the worker for heavily edited regions, then export as WAV.

**Graft (cross-synthesis).** Specimen's spectral envelope per frame (cepstral smoothing, adjustable lifter order) × donor's whitened fine structure. Brush opacity blends original and grafted. Donor can be time-aligned, stretched to fit, or looped under the brush.

## 5. Interface layout
- Main canvas: WebGL spectrogram (Float32 texture + colour-map shader) with zoom, pan, frequency ruler. Brush strokes write into a texture, so painting stays at 60 fps.
- Left toolbar: tools, with brush size, hardness and opacity shown in the cursor.
- Right panel: layer stack, blend modes, STFT settings (re-analysis with a warning).
- Transport: play all, loop selection, "scrub under cursor" (while painting, a short loop follows the brush).
- History: undo stack of dirty 64×64 tiles.

## 6. Scope and milestones
| Milestone | Deliverable | Done when |
|---|---|---|
| M1 Specimen | File load, STFT worker, WebGL display, clean resynthesis | An unedited file round-trips with no audible difference. |
| M2 Scalpel | Gain brush, eraser, lasso, live loop under cursor, tiled undo | Painting is smooth at 60 fps and audible within 100 ms. |
| M3 Layers | Layer stack, blend modes, donor file, freeze and smear | A hit can be smeared into a stable drone with no warble. |
| M4 Graft | Cross-synthesis brush, clone stamp, WAV export with Griffin-Lim | Whale-onto-door graft is intelligible as both sources. |
| M5 Anatomy | Partial tracker, warp tool, project save (JSON + compressed fields) | Harmonics can be selected and retuned individually. |

## 7. Risks and open questions
- Phase artefacts: mitigate with phase locking live and Griffin-Lim on export; A/B early.
- Time vs frequency resolution: consider dual-resolution view later (M5+).
- Memory on long files: cap MVP at 60 s; later page frames from IndexedDB.
- Live latency: queue ~8 frames ahead of the playhead and degrade gracefully.

## 8. Stretch ideas
Microphone capture; import an image as a layer; specimen jars (library of saved fragments); export frozen frames as single-cycle wavetables.
