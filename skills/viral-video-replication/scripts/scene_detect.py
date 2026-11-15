#!/usr/bin/env python3
"""场景检测 + 帧级精确切割"""
import os, sys, json, subprocess

def detect_scenes(input_video, threshold=0.25):
    """ffmpeg scene detection, 返回切换时间戳列表"""
    cmd = ["ffmpeg", "-i", input_video, "-vf",
           f"select='gt(scene,{threshold})',showinfo", "-vsync", "vfr", "-f", "null", "-"]
    result = subprocess.run(cmd, capture_output=True, text=True)
    times = []
    for line in result.stderr.split("\n"):
        if "pts_time:" in line:
            t = float(line.split("pts_time:")[1].split()[0])
            times.append(round(t, 1))
    return times

def precise_cut(input_video, start, duration, output):
    """帧级精确切割：-ss 在 -i 后 + 重编码"""
    cmd = ["ffmpeg", "-y", "-i", input_video,
           "-ss", str(start), "-t", str(duration),
           "-c:v", "libx264", "-preset", "fast", "-crf", "18",
           "-c:a", "aac", output]
    subprocess.run(cmd, capture_output=True)

def segment_video(input_video, output_dir, threshold=0.25, max_seg=14.5):
    os.makedirs(output_dir, exist_ok=True)
    
    # Detect scenes
    scenes = detect_scenes(input_video, threshold)
    total_dur = float(subprocess.run(
        ["ffprobe", "-v", "quiet", "-show_entries", "format=duration", "-of", "csv=p=0", input_video],
        capture_output=True, text=True).stdout.strip())
    
    print(f"Total: {total_dur:.1f}s, Scene changes at: {scenes}")
    print("⚠️  请用逐秒抽帧验证每个边界，必要时手动调整")
    
    # Build segments
    boundaries = [0.0] + scenes + [total_dur]
    segments = []
    for i in range(len(boundaries)-1):
        start = boundaries[i]
        end = boundaries[i+1]
        dur = end - start
        if dur > max_seg and len(segments) > 0:
            # Merge with previous if too short, or split
            print(f"  Warning: seg at {start:.1f}s is {dur:.1f}s (>{max_seg}s), may need sub-splitting")
        if dur > 0.5:  # skip very short fragments
            segments.append({"start": start, "duration": dur, "end": end})
    
    # Cut
    meta = []
    for i, seg in enumerate(segments, 1):
        out_path = os.path.join(output_dir, f"seg{i}.mp4")
        precise_cut(input_video, seg["start"], seg["duration"], out_path)
        actual = float(subprocess.run(
            ["ffprobe", "-v", "quiet", "-show_entries", "format=duration", "-of", "csv=p=0", out_path],
            capture_output=True, text=True).stdout.strip())
        meta.append({"id": i, "start": seg["start"], "duration": actual, "file": out_path})
        print(f"  Seg{i}: {seg['start']:.1f}s → {seg['end']:.1f}s ({actual:.1f}s)")
    
    # Save metadata
    meta_path = os.path.join(output_dir, "segments.json")
    with open(meta_path, "w") as f:
        json.dump(meta, f, indent=2, ensure_ascii=False)
    print(f"Metadata: {meta_path}")
    return meta

if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("Usage: scene_detect.py <input_video> <output_dir> [threshold]")
        sys.exit(1)
    threshold = float(sys.argv[3]) if len(sys.argv) > 3 else 0.25
    segment_video(sys.argv[1], sys.argv[2], threshold)
