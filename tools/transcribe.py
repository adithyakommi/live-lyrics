# Transcribes each song with word timestamps (mlx-whisper) so tools/align-lyrics.mjs can
# line the synced lyrics up with the exact recording that was fingerprinted.
# usage: <venv>/bin/python tools/transcribe.py songs out_dir
import sys, os, json, mlx_whisper

src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
for name in sorted(os.listdir(src)):
    dst = os.path.join(out, os.path.splitext(name)[0] + '.json')
    if os.path.exists(dst):
        continue
    r = mlx_whisper.transcribe(os.path.join(src, name), path_or_hf_repo='mlx-community/whisper-large-v3-turbo',
                               word_timestamps=True, language='en', condition_on_previous_text=False)
    words = [{'w': w['word'], 's': round(w['start'], 2), 'e': round(w['end'], 2)} for seg in r['segments'] for w in seg.get('words', [])]
    json.dump(words, open(dst, 'w'))
    print(name, len(words), 'words', flush=True)
