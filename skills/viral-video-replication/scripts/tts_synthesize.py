#!/usr/bin/env python3
"""Qwen-Audio TTS, voice cloning, and reusable Wan voice anchors."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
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


def request_environment_input(error):
    if str(error).startswith("missing or empty environment variables:"):
        reason = str(error)
    else:
        reason = f"{type(error).__name__} during execution"
    print("ENV_INPUT_REQUIRED", file=sys.stderr)
    print(reason, file=sys.stderr)
    print(
        "Pause this step and ask the user in the current conversation to provide all: "
        + ", ".join(REQUIRED_ENV_VARS),
        file=sys.stderr,
    )
    return ENV_INPUT_REQUIRED_EXIT


def is_environment_error(error):
    message = f"{getattr(error, 'code', '')} {error}".lower()
    response = getattr(error, "response", None)
    status_code = getattr(response, "status_code", None)
    markers = (
        "missing or empty environment variables", "invalidapikey", "invalid api key",
        "invalidaccesskeyid", "signaturedoesnotmatch", "authentication", "unauthorized",
    )
    return status_code in {401, 403} or any(marker in message for marker in markers)


def report_execution_error(error):
    message = re.sub(r"https?://\S+", "<redacted-url>", str(error))
    message = re.sub(r"\bsk-[A-Za-z0-9._-]+", "sk-<redacted>", message)
    print("STEP_FAILED", file=sys.stderr)
    print(f"{type(error).__name__}: {message[:800]}", file=sys.stderr)
    return 1


DEFAULT_MODEL = "qwen-audio-3.0-tts-plus"


def clone_voice(audio_sample, output_json, credentials, prefix="clone", target_model=DEFAULT_MODEL):
    """从音频样本创建克隆音色"""
    import oss2
    import requests

    api_key = credentials["DASHSCOPE_API_KEY"]
    ak = credentials["OSS_ACCESS_KEY_ID"]
    sk = credentials["OSS_ACCESS_KEY_SECRET"]
    bucket_name = credentials["OSS_BUCKET"]
    endpoint = credentials["OSS_ENDPOINT"]
    
    auth = oss2.Auth(ak, sk)
    bucket = oss2.Bucket(auth, endpoint, bucket_name, is_path_style=True)
    clean_prefix = re.sub(r"[^A-Za-z0-9]", "", prefix)[:10]
    if not clean_prefix:
        raise ValueError("voice prefix must contain at least one ASCII letter or digit")
    suffix = Path(audio_sample).suffix.lower()
    obj_key = f"wan3-video/vc/{uuid.uuid4().hex}{suffix or '.wav'}"
    bucket.put_object_from_file(obj_key, audio_sample)
    signed_url = bucket.sign_url("GET", obj_key, 3600, slash_safe=True)
    
    url = "https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization"
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    payload = {"model": "voice-enrollment", "input": {
        "action": "create_voice", "target_model": target_model,
        "prefix": clean_prefix, "url": signed_url,
        "language_hints": ["zh"], "max_prompt_audio_length": 15.0,
        "enable_volume_normalization": "false"}}
    
    try:
        resp = requests.post(url, headers=headers, json=payload, timeout=60)
        resp.raise_for_status()
        result = resp.json()
    finally:
        bucket.delete_object(obj_key)
    
    if "output" in result and "voice_id" in result["output"]:
        voice_id = result["output"]["voice_id"]
        data = {
            "voice": voice_id,
            "voice_id": voice_id,
            "model": target_model,
            "source": "voice-enrollment",
            "tts": {"rate": 1.0, "pitch": 1.0, "seed": 0},
        }
        with open(output_json, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)
        print(f"Voice ID: {voice_id}")
        return data
    else:
        raise RuntimeError("DashScope voice cloning returned no voice ID")

def load_profile(voice_json):
    with open(voice_json, encoding="utf-8") as handle:
        profile = json.load(handle)
    profile.setdefault("model", DEFAULT_MODEL)
    profile["voice"] = profile.get("voice") or profile.get("voice_id")
    if not profile["voice"]:
        raise ValueError("voice profile contains no voice or voice_id")
    return profile


def media_duration(path):
    return float(
        subprocess.run(
            [
                "ffprobe", "-v", "quiet", "-show_entries", "format=duration",
                "-of", "csv=p=0", str(path),
            ],
            capture_output=True,
            text=True,
            check=True,
        ).stdout.strip()
    )


def synthesize_to_file(profile, text, output_path, credentials, rate=1.0):
    import requests
    from dashscope.audio.http_tts.http_speech_synthesizer import HttpSpeechSynthesizer

    suffix = Path(output_path).suffix.lower().lstrip(".")
    audio_format = suffix if suffix in {"mp3", "wav", "opus"} else "mp3"
    settings = profile.get("tts", {})
    kwargs = {
        "rate": rate,
        "pitch": float(settings.get("pitch", 1.0)),
        "seed": int(settings.get("seed", 0)),
        "language_hints": ["zh"],
    }
    if settings.get("instruction"):
        kwargs["instruction"] = settings["instruction"]
    result = HttpSpeechSynthesizer.call(
        model=profile["model"],
        text=text,
        voice=profile["voice"],
        audio_format=audio_format,
        sample_rate=24000,
        stream=False,
        api_key=credentials["DASHSCOPE_API_KEY"],
        **kwargs,
    )
    if not getattr(result, "audio_url", None):
        raise RuntimeError("Qwen-Audio TTS returned no audio URL")
    response = requests.get(result.audio_url, timeout=120)
    response.raise_for_status()
    Path(output_path).write_bytes(response.content)
    return media_duration(output_path)


def create_anchor(voice_json, text, output_audio, credentials):
    """Generate one immutable 5-15 second voice anchor and record its hash."""
    profile = load_profile(voice_json)
    duration = synthesize_to_file(profile, text, output_audio, credentials, rate=1.0)
    if not 5 <= duration <= 15:
        raise RuntimeError(
            f"voice anchor is {duration:.1f}s; revise the text so the anchor is 5-15 seconds"
        )
    digest = hashlib.sha256(Path(output_audio).read_bytes()).hexdigest()
    profile["reference_audio"] = str(Path(output_audio).expanduser().resolve())
    profile["reference_audio_sha256"] = digest
    profile["reference_audio_duration"] = round(duration, 3)
    Path(voice_json).write_text(json.dumps(profile, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Voice anchor: {output_audio} ({duration:.1f}s, sha256={digest})")
    return duration


def generate_tts(voice_json, text, video_duration, output_audio, credentials):
    """Generate narration once with the shared voice profile, then report its duration."""
    profile = load_profile(voice_json)
    target_speech_duration = max(0.5, video_duration - 1.0)
    rate = float(profile.get("tts", {}).get("rate", 1.0))
    if not 0.5 <= rate <= 2.0:
        raise ValueError("voice_profile.tts.rate must be in the range 0.5..2.0")
    final_duration = synthesize_to_file(
        profile, text, output_audio, credentials, rate=rate
    )

    diff = video_duration - final_duration
    print(
        f"TTS: {final_duration:.1f}s (video: {video_duration:.1f}s, "
        f"target speech: {target_speech_duration:.1f}s, rate: {rate:.2f})"
    )
    if diff < 0:
        print("⚠️  TTS longer than video; report this result and wait for explicit user instructions.")
    elif diff > 3:
        print("⚠️  TTS much shorter than video; report this result and wait for explicit user instructions.")
    return final_duration

def main():
    try:
        credentials = require_complete_environment()
    except Exception as error:
        if is_environment_error(error):
            return request_environment_input(error)
        return report_execution_error(error)

    if len(sys.argv) < 2:
        print("Usage: tts_synthesize.py clone <audio> <output_json> [prefix] [target_model]")
        print("       tts_synthesize.py anchor <voice_json> <text> <output_audio>")
        print("       tts_synthesize.py generate <voice_json> <text> <video_dur> <output_audio>")
        return 2
    
    cmd = sys.argv[1]
    try:
        if cmd == "clone":
            if len(sys.argv) < 4:
                print("Usage: tts_synthesize.py clone <audio> <output_json> [prefix] [target_model]")
                return 2
            clone_voice(
                sys.argv[2],
                sys.argv[3],
                credentials,
                sys.argv[4] if len(sys.argv) > 4 else "clone",
                sys.argv[5] if len(sys.argv) > 5 else DEFAULT_MODEL,
            )
        elif cmd == "anchor":
            if len(sys.argv) < 5:
                print("Usage: tts_synthesize.py anchor <voice_json> <text> <output_audio>")
                return 2
            create_anchor(sys.argv[2], sys.argv[3], sys.argv[4], credentials)
        elif cmd == "generate":
            if len(sys.argv) < 6:
                print("Usage: tts_synthesize.py generate <voice_json> <text> <video_dur> <output_audio>")
                return 2
            generate_tts(sys.argv[2], sys.argv[3], float(sys.argv[4]), sys.argv[5], credentials)
        else:
            print(f"Unknown command: {cmd}")
            return 2
        return 0
    except Exception as error:
        if is_environment_error(error):
            return request_environment_input(error)
        return report_execution_error(error)


if __name__ == "__main__":
    sys.exit(main())
