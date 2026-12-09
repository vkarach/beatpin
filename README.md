# ResolveBeatMarkers

Detects beats in an audio file and writes a marker EDL that DaVinci Resolve imports as timeline markers, only inside the range you choose. Resolve Free blocks the scripting API, so this runs as a local web app and hands markers over as a file.

## Install

    ./install.ps1

Needs `uv`. Creates a venv (librosa) and a Start menu shortcut "Beatpin". The shortcut starts a local server on 127.0.0.1 and opens the page in your browser; the server exits a few seconds after the tab is closed.

## Use

1. Open or drop the audio file (the same track that is on your timeline).
2. Set the timeline frame rate and the timecode where the song's 0:00 sits on the timeline.
3. Drag on the waveform to pick the range (wheel zooms, Play previews with clicks on every marker).
4. Tune "every Nth beat", split, shift. The waveform shows the markers live.
5. Download EDL, then in Resolve: File > Import > Timeline Markers from EDL...

Import only adds markers, manual ones are never touched. To avoid doubles, export your current markers (File > Export > Timeline Markers to EDL...) and pick that file under Advanced > Existing markers; frames near them are skipped.

## Options

- Layers, each toggled on its own with its own marker color and name: beats (tempo grid), offbeats (hits between beats), bass (bass-guitar notes) and onsets (every hit); BPM hint, tightness, onset sensitivity
- The bass layer separates the bass stem with demucs (GPU recommended); install with `uv sync --extra bass`
- Every Nth beat, phase, split each beat (half-beats etc.), frame shift
- Min gap, max markers, marker color, name template (`{n}`)
- Skip frames that already have a marker (with tolerance)

Settings and the last opened file persist in the browser. Analysis is cached in `%LOCALAPPDATA%\ResolveBeatMarkers`.

## Architecture

The browser decodes the audio, draws the waveform, plays it, plans markers and builds the EDL. The server only runs beat detection (librosa) on the mono 22.05 kHz PCM the browser uploads, so a hosted instance (`python -m beatmarkers.server --serve --port N`, no bass layer, 64 MB upload cap, files purged after 24 h) stays light.

## Dev

    uv run pytest
    node --test tests/js/plan.test.mjs
    uv run python -m beatmarkers.server
