# openEHR demonstrator introduction video

Source of the 53-second video at the top of `/#/openehr`
(`src/assets/openehr/video/openehr-demonstrator-intro.mp4`).
It is built with [videos-snomed](https://github.com/alopezo/videos-snomed): HTML scenes rendered with
Playwright, narration by Kokoro TTS, background music mixed with ffmpeg.

## Files

| File | What it is |
|------|------------|
| `narration.md` | The spoken script, one row per scene. Edit this to change what is said. |
| `index.base.html` | The six scenes, on a 960×540 canvas (rendered at 1920×1080). Edit this to change what is shown. |
| `video.json` | Voice, speed, canvas size, music track and output name. |
| `capture.js` | Takes the screenshots of the running demonstrator that the scenes show. |
| `videos-snomed.patch` | Two small changes to videos-snomed: a canvas size per video (it only makes vertical videos) and how to pronounce "openEHR". |
| `build.sh` | Runs everything and copies the result into `src/assets/openehr/video/`. |

Generated files (screenshots, audio, renders) are not committed.

## Rebuild

1. Set up videos-snomed once, as its README describes (Node 18+, Python 3.10–3.12, ffmpeg, espeak-ng):

   ```bash
   git clone https://github.com/alopezo/videos-snomed.git
   cd videos-snomed
   npm install && npx playwright install chromium
   python3.12 -m venv .venv && .venv/bin/pip install -r requirements.txt pip
   ```

   The first narration run downloads the Kokoro model (about 350 MB) and a small spaCy English model.

2. Start the demonstrator: `npm start` (http://localhost:4200).

3. From this repository:

   ```bash
   scripts/videos/openehr-demonstrator/build.sh ../videos-snomed
   ```

The screenshots hide the app's start-up dialogs; they do not accept or decline them.
Each screenshot opens its own tab, because moving on inside one tab closes the licence dialog, which the app treats as declining it.

## Music and licences

- Music: “Corporate Background” by Kulakovka, https://pixabay.com/music/corporate-corporate-background-609167/
  (Pixabay Content License). `build.sh` in videos-snomed downloads it. Use it only inside the video; never commit the audio file on its own.
- videos-snomed is Apache License 2.0.
- Content follows the practical guide SNOMED CT and Information Models (docs.snomed.org).
