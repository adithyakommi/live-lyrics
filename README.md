# Live Lyrics: The Chainsmokers

An iPhone web app that listens to the concert, works out which song is playing and where in the song the band is, and shows karaoke-style scrolling lyrics. It works **with no internet** at the show.

## Before the concert (on WiFi)

1. **Add the songs.** Put audio files of their songs (mp3/m4a/wav/flac/…) into the `songs/` folder. Bought or ripped files you own work; Spotify and Apple Music downloads don't, because they're locked. Name them `Artist - Title.mp3` or make sure the files have title tags.
   - All 101 songs are listed in the app's song list. Any you skip can still be picked by hand.
   - Other artists' songs they play live can go in too. The app looks up their lyrics automatically.
2. **Publish:** run `./publish.sh`. It builds the song database and uploads the app. Your audio files are never uploaded.
3. **On the iPhone**, open the app link in **Safari**, then tap **Share → Add to Home Screen**.
4. Open it from the home screen and wait until every item in the **Ready for the show?** list is green (it downloads the lyrics).
5. **Test it:** turn on airplane mode, open the app, tap **Start**, and play a few songs loudly from a speaker.

## At the concert

- Tap **Start** and allow the microphone. Keep the app open with the screen on; the app keeps it awake.
- Point the bottom of the phone (the mic) toward the stage.
- It usually locks on within 8–16 s of a song starting, a bit longer when the crowd is very loud.
- **Lyrics early or late?** Use the **−½s / +½s** buttons. It remembers the setting per song.
- **Out of sync?** Tap the line that's being sung.
- **Wrong song, or a song it doesn't know?** Tap the list button (top right) and pick it.

## How it works

- `app/fp.js` is Shazam-style audio fingerprinting (spectrogram peaks → hashed peak pairs → offset voting). The same code builds the database on the Mac and matches live on the phone.
- `app/tracker.js` turns noisy matches into a stable song + position. Two weak matches that agree on the song **and** the timeline lock it in; a single strong one locks instantly.
- Lyrics come from [LRCLIB](https://lrclib.net) (time-synced, free). They're stored on the phone, not in this repo.

## Test results (tools/test-track.mjs, real music, simulated concert)

Crowd noise, phone-mic distortion, big-room echo and 2% faster tempo, listening continuously:

| crowd vs music | locks on within 16 s | within 30 s | lyrics timing right when shown | wrong song shown |
|---|---|---|---|---|
| music 5 dB louder | 100% | 100% | ~90% | 0% |
| equal loudness | 78% | 100% | ~91% | 0% |
| crowd 5 dB louder | 25% | 67% | ~82% | 0% |

It never locked onto a song that wasn't in its database (0 of 74 tries). These tests used Creative Commons songs, not Chainsmokers tracks, so test again once the real songs are in.

## Tools

- `node tools/build-catalog.mjs tools/catalog_raw.json`: rebuild the song list and lyrics lookup
- `node tools/index-songs.mjs songs`: build the fingerprint database
- `node tools/test-track.mjs <songsDir> <unknownSongsDir>`: concert simulation test
