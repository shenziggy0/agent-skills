#!/usr/bin/env python3
"""ASR 转写（sensevoice-v1）。"""
import json
import os
import re
import sys
import time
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


def transcribe(audio_file, credentials, output_json=None):
    import oss2
    import requests

    ak = credentials["OSS_ACCESS_KEY_ID"]
    sk = credentials["OSS_ACCESS_KEY_SECRET"]
    bucket_name = credentials["OSS_BUCKET"]
    endpoint = credentials["OSS_ENDPOINT"]
    api_key = credentials["DASHSCOPE_API_KEY"]
    
    # Upload to OSS
    auth = oss2.Auth(ak, sk)
    # Keep bucket addressing compatible with S3-style endpoints.  This changes
    # only the request URL shape; IMS still uses its own ICE/RAM credentials.
    bucket = oss2.Bucket(auth, endpoint, bucket_name, is_path_style=True)
    obj_key = f"wan3-video/asr/{uuid.uuid4().hex}.wav"
    bucket.put_object_from_file(obj_key, audio_file)
    signed_url = bucket.sign_url("GET", obj_key, 3600, slash_safe=True)
    
    # Submit
    url = "https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription"
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json",
               "X-DashScope-Async": "enable"}
    payload = {"model": "sensevoice-v1", "input": {"file_urls": [signed_url]},
               "parameters": {"language_hints": ["zh"]}}
    resp = requests.post(url, headers=headers, json=payload, timeout=60)
    resp.raise_for_status()
    task_id = resp.json().get("output", {}).get("task_id", "")
    if not task_id:
        raise RuntimeError("DashScope did not return a task ID")
    print(f"Task: {task_id}")
    
    # Poll
    sentences = []
    for i in range(30):
        time.sleep(3)
        poll = requests.get(f"https://dashscope.aliyuncs.com/api/v1/tasks/{task_id}",
                            headers={"Authorization": f"Bearer {api_key}"}, timeout=30)
        poll.raise_for_status()
        r = poll.json()
        status = r.get("output", {}).get("task_status", "")
        if status == "SUCCEEDED":
            for res in r.get("output", {}).get("results", []):
                tu = res.get("transcription_url", "")
                if tu:
                    transcript = requests.get(tu, timeout=30)
                    transcript.raise_for_status()
                    td = transcript.json()
                    for t in td.get("transcripts", []):
                        for s in t.get("sentences", []):
                            b = s.get("begin_time", 0) / 1000
                            e = s.get("end_time", 0) / 1000
                            txt = s.get("text", "").replace("<|Speech|>", "").replace("<|/Speech|>", "")
                            sentences.append({"begin": b, "end": e, "text": txt})
                            print(f"  [{b:.1f}s-{e:.1f}s] {txt[:60]}")
            break
        elif status == "FAILED":
            raise RuntimeError("DashScope ASR task failed")
    else:
        raise RuntimeError("DashScope ASR polling timed out")
    
    bucket.delete_object(obj_key)
    
    if output_json:
        with open(output_json, "w") as f:
            json.dump(sentences, f, indent=2, ensure_ascii=False)
    return sentences

def main():
    try:
        credentials = require_complete_environment()
    except Exception as error:
        if is_environment_error(error):
            return request_environment_input(error)
        return report_execution_error(error)

    if len(sys.argv) < 2:
        print("Usage: asr_transcribe.py <audio_file> [output_json]")
        return 2

    try:
        out = sys.argv[2] if len(sys.argv) > 2 else None
        transcribe(sys.argv[1], credentials, out)
        return 0
    except Exception as error:
        if is_environment_error(error):
            return request_environment_input(error)
        return report_execution_error(error)


if __name__ == "__main__":
    sys.exit(main())
