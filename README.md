<div align="center">

<img src="src/beatmarkers/web/icon.svg" width="72" alt="">

# Beatpin

**Drop in a track, get DaVinci Resolve timeline markers on every beat.**

[![Live](https://img.shields.io/badge/live-beatpin.vkarach.com-dc8f9c?style=flat-square)](https://beatpin.vkarach.com/)
![Python](https://img.shields.io/badge/python-3.11%20%7C%203.12-3776ab?style=flat-square&logo=python&logoColor=white)
![librosa](https://img.shields.io/badge/beat%20detection-librosa-4c566a?style=flat-square)
![Resolve](https://img.shields.io/badge/DaVinci%20Resolve-Free%20and%20Studio-233a51?style=flat-square&logo=davinciresolve&logoColor=white)

[Try it in the browser](https://beatpin.vkarach.com/) &nbsp;|&nbsp; [Install locally](#install) &nbsp;|&nbsp; [How it works](#how-it-works)

<img src="docs/media/markers.gif" width="900" alt="A track loaded into Beatpin, a range dragged over its loudest part, offbeats switched on, the waveform zoomed, playback and the marker file download">

</div>

## Why

Cutting video to music means tapping in a marker for every beat by hand. Beatpin reads the audio file, finds the beats and writes a marker EDL that Resolve imports onto your timeline.

Resolve Free blocks the scripting API, so a file is the way in - and it works in Studio too.

## Three steps

1. **Open** the track that is on your timeline, and set the frame rate and the timecode where the song starts.
2. **Pick** the part you want by dragging on the waveform. Press play: every marker clicks, so you check the timing by ear.
3. **Download EDL**, then in Resolve: `File > Import > Timeline Markers from EDL...`

## What you get

<img src="docs/media/layers.png" width="900" alt="A zoomed waveform with beats marked in blue and offbeats in cyan inside the selected range">

Each layer is toggled on its own and keeps its own marker color and name:

| Layer | Marks |
| --- | --- |
| **Beats** | the tempo grid |
| **Offbeats** | the hits between the beats |
| **Onsets** | every sound that starts |
| **Bass** | bass-guitar notes, separated with Demucs (local install only) |

And the controls to shape them:

- **Range** - only the part you selected gets markers
- **Every Nth beat**, phase and **split** into halves or smaller parts
- **Shift** all markers by frames, set a minimum gap or a maximum count
- **BPM hint**, tightness and onset sensitivity when detection needs a nudge
- **No doubles** - export your current markers from Resolve, load them under Advanced, and frames near them are skipped. Import only adds markers, your manual ones are never touched

## Shortcuts

| Key | Action |
| --- | --- |
| `Space` | play / pause |
| `Left` `Right` | seek 1 s (`Shift`: 10 s) |
| `,` `.` | previous / next marker |
| `I` `O` | range start / end at the playhead |
| `Up` `Down` | zoom in / out |
| `0` | fit the whole song |
| `M` | click on markers |
| `?` | all shortcuts |

## Install

The [hosted version](https://beatpin.vkarach.com/) needs nothing. Install locally for the bass layer or to keep your audio on your machine.

Windows, with [uv](https://docs.astral.sh/uv/):

```powershell
./install.ps1
```

This creates the environment and a Start menu shortcut **Beatpin**. It starts a server on `127.0.0.1`, opens the page, and exits a few seconds after you close the tab.

For the bass layer (a GPU is recommended, ffmpeg must be on `PATH`):

```powershell
uv sync --extra bass
```

## How it works

```mermaid
flowchart LR
    A[Audio or video file] --> B[Browser<br>decodes, draws, plays]
    B -- mono 22.05 kHz PCM --> C[Python server<br>librosa beat detection]
    C -- beat times --> B
    B --> D[Marker EDL] --> E[DaVinci Resolve timeline]
```

The browser does everything except detection: it decodes the audio, draws the waveform, plays it, plans the markers and builds the EDL. Changing the range, step or shift is instant because nothing goes back to the server.

That keeps the hosted instance light: uploads are capped at 64 MB, at most two analyses run at once, and files are deleted after 24 hours. Locally, settings and the last opened file persist in the browser, and analysis is cached in `%LOCALAPPDATA%\ResolveBeatMarkers`.

## Development

```powershell
uv run pytest
node --test tests/js/plan.test.mjs
uv run python -m beatmarkers.server
```

Host it yourself with `python -m beatmarkers.server --serve --port N`; the systemd unit and web server config are in [`deploy/`](deploy/). A push to `main` runs the tests and deploys.

## License

[Apache-2.0](LICENSE)
