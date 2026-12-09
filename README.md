# ResolveBeatMarkers

Detects beats in an audio file and writes a marker EDL that DaVinci Resolve imports as timeline markers, only inside the range you choose. Resolve Free blocks the scripting API, so this runs as a local web app and hands markers over as a file.

## Install

    ./install.ps1

Needs `uv` and `ffmpeg` on PATH. Creates a venv (librosa) and a Start menu shortcut "Downbeat". The shortcut starts a local server on 127.0.0.1 and opens the page in your browser; the server exits a few seconds after the tab is closed.

## Use

1. Open or drop the audio file (the same track that is on your timeline).
2. Set the timeline frame rate and the timecode where the song's 0:00 sits on the timeline.
3. Drag on the waveform to pick the range (wheel zooms, Play previews with clicks on every marker).
4. Tune "every Nth beat", split, shift. The waveform shows the markers live.
5. Download EDL, then in Resolve: File > Import > Timeline Markers from EDL...

Import only adds markers, manual ones are never touched. To avoid doubles, export your current markers (File > Export > Timeline Markers to EDL...) and pick that file under Advanced > Existing markers; frames near them are skipped.

## Options

- Detect: beats (tempo grid), offbeats, bass (beats + bass-guitar notes) or onsets (every hit); BPM hint, tightness, onset sensitivity
- Bass mode separates the bass stem with demucs (GPU recommended); install with `uv sync --extra bass`
- Every Nth beat, phase, split each beat (half-beats etc.), frame shift
- Min gap, max markers, marker color, name template (`{n}`)
- Skip frames that already have a marker (with tolerance)

Settings persist in the browser. Analysis is cached in `%LOCALAPPDATA%\ResolveBeatMarkers`.

## Dev

    uv run pytest
    uv run python -m beatmarkers.server
