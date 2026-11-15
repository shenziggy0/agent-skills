#!/usr/bin/env python3
"""Densely sample segment frames and classify them with qwen3-vl-plus."""

import argparse
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import uuid


REQUIRED_ENV_VARS = (
    "DASHSCOPE_API_KEY",
    "OSS_ACCESS_KEY_ID",
    "OSS_ACCESS_KEY_SECRET",
    "OSS_BUCKET",
    "OSS_ENDPOINT",
)
ENV_INPUT_REQUIRED_EXIT = 78


def require_complete_environment():
    values = {name: os.environ.get(name, "").strip() for name in REQUIRED_ENV_VARS}
    missing = [name for name, value in values.items() if not value]
    if missing:
        raise RuntimeError("missing or empty environment variables: " + ", ".join(missing))
    return values


def is_environment_error(error):
    message = f"{getattr(error, 'code', '')} {error}".lower()
    response = getattr(error, "response", None)
    status_code = getattr(response, "status_code", None)
    markers = (
        "missing or empty environment variables",
        "invalidapikey",
        "invalid api key",
        "invalidaccesskeyid",
        "signaturedoesnotmatch",
        "authentication",
        "unauthorized",
    )
    return status_code in {401, 403} or any(marker in message for marker in markers)


def request_environment_input(error):
    reason = (
        str(error)
        if str(error).startswith("missing or empty environment variables:")
        else f"{type(error).__name__} during execution"
    )
    print("ENV_INPUT_REQUIRED", file=sys.stderr)
    print(reason, file=sys.stderr)
    print(
        "Pause this step and ask the user in the current conversation to provide all: "
        + ", ".join(REQUIRED_ENV_VARS),
        file=sys.stderr,
    )
    return ENV_INPUT_REQUIRED_EXIT


def report_execution_error(error):
    message = re.sub(r"https?://\S+", "<redacted-url>", str(error))
    message = re.sub(r"\bsk-[A-Za-z0-9._-]+", "sk-<redacted>", message)
    print("STEP_FAILED", file=sys.stderr)
    print(f"{type(error).__name__}: {message[:800]}", file=sys.stderr)
    return 1


def probe_duration(video_path):
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(video_path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return float(result.stdout.strip())


def sample_times(duration, frame_count):
    if duration <= 0:
        raise ValueError("segment duration must be positive")
    frame_count = max(4, min(20, frame_count))
    start = min(0.1, duration * 0.05)
    end = max(start, duration - min(0.1, duration * 0.05))
    if frame_count == 1 or math.isclose(start, end):
        return [duration / 2]
    step = (end - start) / (frame_count - 1)
    return [start + step * index for index in range(frame_count)]


def extract_frames(video_path, frame_dir, frame_count):
    duration = probe_duration(video_path)
    frames = []
    for index, timestamp in enumerate(sample_times(duration, frame_count), 1):
        output = frame_dir / f"frame-{index:02d}.jpg"
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-ss",
                f"{timestamp:.3f}",
                "-i",
                str(video_path),
                "-frames:v",
                "1",
                "-q:v",
                "2",
                str(output),
            ],
            capture_output=True,
            check=True,
        )
        frames.append({"index": index, "timestamp": round(timestamp, 3), "path": output})
    return duration, frames


def transcript_for(segment, transcript_data):
    if not transcript_data:
        return ""
    keys = (segment.name, segment.stem, str(segment))
    for key in keys:
        value = transcript_data.get(key)
        if isinstance(value, str):
            return value
        if isinstance(value, dict):
            return str(value.get("text", ""))
    return ""


def parse_json_response(text):
    cleaned = text.strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s*```$", "", cleaned)
    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", cleaned, flags=re.DOTALL)
        if not match:
            return {"type": "mixed", "confidence": 0, "reason": "model did not return JSON", "raw": text}
        try:
            data = json.loads(match.group(0))
        except json.JSONDecodeError:
            return {"type": "mixed", "confidence": 0, "reason": "invalid model JSON", "raw": text}
    if data.get("type") not in {"talking_head", "narration", "mixed"}:
        data["type"] = "mixed"
        data["confidence"] = 0
        data["reason"] = "invalid type; conservatively routed as mixed"
    confidence = data.get("confidence")
    visible_speaking = data.get("visible_speaking_frames") or []
    if data["type"] == "narration" and (
        not isinstance(confidence, (int, float))
        or confidence < 0.85
        or visible_speaking
    ):
        data["type"] = "mixed"
        data["reason"] = (
            "narration was not supported by high-confidence unanimous evidence; "
            "conservatively routed as mixed"
        )
    return data


def response_text(response):
    if getattr(response, "status_code", 200) != 200:
        raise RuntimeError(
            f"qwen3-vl-plus failed: {getattr(response, 'code', '')} "
            f"{getattr(response, 'message', '')}"
        )
    choices = response.output.choices
    content = choices[0].message.content
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, dict) and item.get("text"):
                parts.append(item["text"])
        if parts:
            return "\n".join(parts)
    raise RuntimeError("qwen3-vl-plus returned no text content")


def classify_segment(segment, frames, transcript, bucket, credentials, model):
    from dashscope import MultiModalConversation

    uploaded_keys = []
    content = []
    try:
        for frame in frames:
            key = f"wan3-video/segment-analysis/{uuid.uuid4().hex}.jpg"
            bucket.put_object_from_file(key, str(frame["path"]))
            uploaded_keys.append(key)
            url = bucket.sign_url("GET", key, 3600, slash_safe=True)
            content.append({"text": f"抽样帧 {frame['index']}，时间 {frame['timestamp']:.3f} 秒"})
            content.append({"image": url})

        prompt = f"""
你正在判断一个短视频片段应走哪条生成路线。片段文件名：{segment.name}。
ASR文本：{transcript or '未提供'}

请按所有抽样帧的时间顺序判断，不要只看单帧。只输出一个JSON对象：
{{
  "type": "talking_head|narration|mixed",
  "confidence": 0到1,
  "visible_speaking_frames": [帧编号],
  "non_speaking_or_offscreen_frames": [帧编号],
  "subshots": [{{"frames": [帧编号], "description": "人物、动作、商品、机位"}}],
  "reason": "简短理由"
}}

判定规则：
1. talking_head：画面中明确可见人物持续或主要在说话。
2. narration：只有当全部抽样证据一致表明没有露脸说话，声音明确来自画外时才能使用。
3. mixed：同段同时包含露脸说话和旁白/非说话画面，或者证据存在任何疑问。
4. 不确定时必须输出 mixed。不要尝试做声纹识别，也不要仅凭嘴巴张开的一帧断定正在说话。
""".strip()
        content.append({"text": prompt})
        response = MultiModalConversation.call(
            api_key=credentials["DASHSCOPE_API_KEY"],
            model=model,
            messages=[{"role": "user", "content": content}],
            result_format="message",
            enable_thinking=False,
        )
        return parse_json_response(response_text(response))
    finally:
        for key in uploaded_keys:
            bucket.delete_object(key)


def find_segments(path):
    target = Path(path).expanduser().resolve()
    if target.is_file():
        return [target]
    if not target.is_dir():
        raise FileNotFoundError(target)
    segments = sorted(target.glob("seg*.mp4"))
    if not segments:
        raise FileNotFoundError(f"no seg*.mp4 files found in {target}")
    return segments


def analyze(args, credentials):
    import oss2

    transcript_data = None
    if args.transcript_json:
        transcript_data = json.loads(Path(args.transcript_json).read_text(encoding="utf-8"))
    auth = oss2.Auth(credentials["OSS_ACCESS_KEY_ID"], credentials["OSS_ACCESS_KEY_SECRET"])
    bucket = oss2.Bucket(auth, credentials["OSS_ENDPOINT"], credentials["OSS_BUCKET"], is_path_style=True)

    results = []
    for segment in find_segments(args.input):
        with tempfile.TemporaryDirectory(prefix="segment-frames-") as temp_dir:
            duration, frames = extract_frames(segment, Path(temp_dir), args.frames)
            transcript = transcript_for(segment, transcript_data)
            analysis = classify_segment(
                segment, frames, transcript, bucket, credentials, args.model
            )
            results.append(
                {
                    "segment": str(segment),
                    "duration": round(duration, 3),
                    "model": args.model,
                    "sampled_frames": [
                        {"index": item["index"], "timestamp": item["timestamp"]}
                        for item in frames
                    ],
                    "transcript": transcript,
                    "analysis": analysis,
                    "route": "tts" if analysis["type"] == "narration" else "wan_direct",
                }
            )
            print(f"{segment.name}: {analysis['type']} -> {results[-1]['route']}")

    output = Path(args.output).expanduser().resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Analysis: {output}")


def build_parser():
    parser = argparse.ArgumentParser(
        description="Sample 8 frames per segment and classify with qwen3-vl-plus"
    )
    parser.add_argument("input", help="a segment MP4 or a directory containing seg*.mp4")
    parser.add_argument("output", help="analysis JSON")
    parser.add_argument("--frames", type=int, default=8, help="uniform samples per segment (4-20)")
    parser.add_argument("--model", default="qwen3-vl-plus")
    parser.add_argument("--transcript-json", help="optional mapping of segment name to ASR text")
    return parser


def main():
    try:
        credentials = require_complete_environment()
    except Exception as error:
        if is_environment_error(error):
            return request_environment_input(error)
        return report_execution_error(error)

    args = build_parser().parse_args()
    try:
        if not 4 <= args.frames <= 20:
            raise ValueError("--frames must be between 4 and 20")
        analyze(args, credentials)
        return 0
    except Exception as error:
        if is_environment_error(error):
            return request_environment_input(error)
        return report_execution_error(error)


if __name__ == "__main__":
    sys.exit(main())
