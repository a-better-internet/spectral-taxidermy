# Spectral Taxidermy — agent rules

**Read `SPEC.md` before any work. Update it after any work** (decisions, reasons, changed acceptance criteria, open questions). The original product brief is transcribed in `docs/BRIEF.md`.

## Workflow
1. Spec first: one subagent drafts/questions `SPEC.md`, another critiques it without editing.
2. Open questions go to the user; no building until the user approves the spec.
3. One builder only while the app is a single file (agents editing one file overwrite each other).
4. After building, the `reviewer` subagent (`.claude/agents/reviewer.md`) checks against `SPEC.md`. Fix findings, then report what changed and what is still open.
5. Parallel builders only after the code is split into separate files, and only with the user's approval. Editing subagents use `isolation: worktree`. No agent teams without approval.
6. UI changes: show before/after screenshots (headless Chromium + Playwright is available in the cloud session).

## Code rules
- Deliverable is **one self-contained HTML file**: `index.html`. No external requests, no CDNs, no build step. Must work opened from `file://` offline.
- Plain modern JavaScript (ES2020+), no frameworks. Workers and AudioWorklets are created from inline source via `Blob` URLs.
- Do not rely on `SharedArrayBuffer`; use `postMessage` with transferables. Use SAB only behind a `crossOriginIsolated` check.
- Heavy DSP (STFT, Griffin-Lim, analysis) runs off the main thread.
- Keep code organised in clearly labelled sections inside the file (`// ==== AUDIO ENGINE ====`, `// ==== RENDERER ====`, `// ==== UI ====`) so it can be split later.
- Handle failure visibly: unsupported features (WebGL2 float textures, AudioWorklet) show a clear message and fall back where feasible.
- No silent data loss: destructive operations are undoable.

## Visual rules
- Dark, instrument-like UI; the spectrogram is the hero and fills the screen.
- Palette: near-black ground `#121a18`, panels `#1a2421`, teal accent `#3aa892`, text `#e6ece9`, muted text `#8a9a95`. Warning amber `#e0a040`.
- Spectrogram uses a perceptual colour map (magma/inferno-like), log-frequency axis with a ruler.
- Typography: system UI sans for chrome, a monospace for numeric readouts. Small, dense, legible (12–13px controls).
- Left toolbar (tools), right panel (layers, blend modes, STFT settings), bottom transport. Brush size, hardness, opacity visible in the cursor.
- Every control has a tooltip and, where sensible, a keyboard shortcut shown in it.
