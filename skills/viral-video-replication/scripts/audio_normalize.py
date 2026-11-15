#!/usr/bin/env python3
"""音频统一：loudnorm + 44100Hz stereo AAC"""
import os, sys, subprocess

def normalize(input_dir, output_dir):
    os.makedirs(output_dir, exist_ok=True)
    files = sorted([f for f in os.listdir(input_dir) if f.endswith(".mp4")])
    
    for f in files:
        src = os.path.join(input_dir, f)
        dst = os.path.join(output_dir, f)
        subprocess.run([
            "ffmpeg", "-y", "-i", src,
            "-af", "loudnorm=I=-14:TP=-1:LRA=11",
            "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
            "-ar", "44100", "-ac", "2",
            dst
        ], capture_output=True)
        
        info = subprocess.run(
            ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_streams", dst],
            capture_output=True, text=True)
        import json
        streams = json.loads(info.stdout).get("streams", [])
        audio = next((s for s in streams if s["codec_type"] == "audio"), {})
        print(f"  {f}: {audio.get('sample_rate')}Hz, {audio.get('channels')}ch")

if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("Usage: audio_normalize.py <input_dir> <output_dir>")
        sys.exit(1)
    normalize(sys.argv[1], sys.argv[2])
