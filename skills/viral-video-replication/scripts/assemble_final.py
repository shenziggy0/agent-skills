#!/usr/bin/env python3
"""最终拼接"""
import os, sys, subprocess, json

def assemble(segments_dir, output_video):
    segments_dir = os.path.abspath(segments_dir)
    output_video = os.path.abspath(output_video)
    files = sorted([f for f in os.listdir(segments_dir) if f.endswith(".mp4")])
    if not files:
        raise ValueError(f"no MP4 segments found in {segments_dir}")
    concat_file = os.path.join(segments_dir, "concat.txt")
    
    with open(concat_file, "w") as f:
        for name in files:
            f.write(f"file '{os.path.join(segments_dir, name)}'\n")
    
    subprocess.run([
        "ffmpeg", "-y", "-f", "concat", "-safe", "0",
        "-i", concat_file, "-c", "copy", output_video
    ], capture_output=True, check=True)
    
    dur = float(subprocess.run(
        ["ffprobe", "-v", "quiet", "-show_entries", "format=duration", "-of", "csv=p=0", output_video],
        capture_output=True, text=True, check=True).stdout.strip())
    sz = os.path.getsize(output_video) / 1024 / 1024
    print(f"Final: {output_video} ({dur:.1f}s, {sz:.1f}MB)")
    print(f"Segments: {len(files)}")

if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("Usage: assemble_final.py <segments_dir> <output_video>")
        sys.exit(1)
    assemble(sys.argv[1], sys.argv[2])
