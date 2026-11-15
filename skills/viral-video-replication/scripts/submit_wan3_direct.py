#!/usr/bin/env python3
"""Submit Wan 3.0 video jobs directly through DashScope.

This runner intentionally does not depend on wan3-video-studio. Local media is
uploaded to the configured OSS bucket, converted to signed HTTPS URLs, and
passed to ``dashscope.VideoSynthesis``. Task IDs are persisted before polling
so an interrupted process can resume without paying for duplicate jobs.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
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
TERMINAL_STATUSES = {"SUCCEEDED", "FAILED", "CANCELED", "UNKNOWN"}


def require_complete_environment() -> dict[str, str]:
    values = {name: os.environ.get(name, "").strip() for name in REQUIRED_ENV_VARS}
    missing = [name for name, value in values.items() if not value]
    if missing:
        raise RuntimeError("missing or empty environment variables: " + ", ".join(missing))
    return values


def is_environment_error(error: Exception) -> bool:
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


def request_environment_input(error: Exception) -> int:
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


def report_execution_error(error: Exception) -> int:
    message = str(error)
    message = re.sub(r"https?://\S+", "<redacted-url>", message)
    message = re.sub(r"\bsk-[A-Za-z0-9._-]+", "sk-<redacted>", message)
    print("STEP_FAILED", file=sys.stderr)
    print(f"{type(error).__name__}: {message[:800]}", file=sys.stderr)
    return 1


def response_value(response, name: str, default=None):
    output = getattr(response, "output", None)
    if isinstance(output, dict):
        return output.get(name, default)
    return getattr(output, name, default)


def save_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)


def upload_local_media(bucket, local_path: Path, ttl: int = 86400) -> tuple[str, str]:
    suffix = local_path.suffix.lower() or ".bin"
    object_key = f"wan3-video/direct/{uuid.uuid4().hex}{suffix}"
    bucket.put_object_from_file(object_key, str(local_path))
    signed_url = bucket.sign_url("GET", object_key, ttl, slash_safe=True)
    return signed_url, object_key


def prepare_media(task: dict, bucket, uploaded_keys: list[str]) -> list[dict]:
    prepared = []
    for index, item in enumerate(task.get("media", []), start=1):
        media_type = item.get("type")
        if not media_type:
            raise ValueError(f"media item {index} is missing type")

        if item.get("url"):
            media_url = item["url"]
        elif item.get("path"):
            local_path = Path(item["path"]).expanduser().resolve()
            if not local_path.is_file():
                raise FileNotFoundError(f"media file not found: {local_path}")
            media_url, object_key = upload_local_media(bucket, local_path)
            uploaded_keys.append(object_key)
        else:
            raise ValueError(f"media item {index} needs path or url")
        prepared.append({"type": media_type, "url": media_url})
    return prepared


def validate_task(task: dict, index: int) -> None:
    if not task.get("prompt") and not task.get("media"):
        raise ValueError(f"task {index} needs prompt or media")
    media = task.get("media", [])
    reference_videos = [item for item in media if item.get("type") == "reference_video"]
    reference_images = [item for item in media if item.get("type") == "reference_image"]
    if len(reference_videos) > 5:
        raise ValueError(f"task {index} has more than 5 reference videos")
    if len(reference_images) > 10:
        raise ValueError(f"task {index} has more than 10 reference images")
    if task.get("resolution", "720P") not in {"480P", "720P", "1080P"}:
        raise ValueError(f"task {index} has unsupported resolution")


def submit_one(task: dict, media: list[dict], api_key: str):
    from dashscope import VideoSynthesis

    return VideoSynthesis.async_call(
        api_key=api_key,
        model=task.get("model", "wan3.0-video"),
        prompt=task.get("prompt"),
        media=media,
        resolution=task.get("resolution", "720P"),
        ratio=task.get("ratio", "adaptive"),
        duration=task.get("duration", -1),
        audio=task.get("audio", True),
        prompt_extend=task.get("prompt_extend", False),
        watermark=task.get("watermark", False),
        seed=task.get("seed"),
    )


def poll_one(task_id: str, api_key: str):
    from dashscope import VideoSynthesis

    return VideoSynthesis.fetch(task_id, api_key=api_key)


def download_result(url: str, output_path: Path) -> None:
    import requests

    output_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = output_path.with_suffix(output_path.suffix + ".part")
    with requests.get(url, stream=True, timeout=(30, 300)) as response:
        response.raise_for_status()
        with temporary.open("wb") as handle:
            for chunk in response.iter_content(chunk_size=1024 * 1024):
                if chunk:
                    handle.write(chunk)
    temporary.replace(output_path)


def load_config(path: Path) -> list[dict]:
    data = json.loads(path.read_text(encoding="utf-8"))
    tasks = data.get("tasks") if isinstance(data, dict) else data
    if not isinstance(tasks, list) or not tasks:
        raise ValueError("config must contain a non-empty task list")
    for index, task in enumerate(tasks, start=1):
        if not isinstance(task, dict):
            raise ValueError(f"task {index} must be an object")
        validate_task(task, index)
    seen_reference_videos: dict[str, str] = {}
    for index, task in enumerate(tasks, start=1):
        name = task.get("name", f"task{index}")
        for item in task.get("media", []):
            if item.get("type") != "reference_video":
                continue
            if item.get("path"):
                key = "path:" + str(Path(item["path"]).expanduser().resolve())
            elif item.get("url"):
                key = "url:" + str(item["url"])
            else:
                continue
            previous = seen_reference_videos.get(key)
            if previous:
                raise ValueError(
                    "one-shot workflow allows only one Wan task per reference_video; "
                    f"{previous} and {name} reuse the same video"
                )
            seen_reference_videos[key] = name
    return tasks


def dry_run(tasks: list[dict]) -> None:
    summary = []
    for index, task in enumerate(tasks, start=1):
        local_media = []
        for item in task.get("media", []):
            entry = {"type": item.get("type")}
            if item.get("path"):
                path = Path(item["path"]).expanduser().resolve()
                entry.update(path=str(path), exists=path.is_file())
            else:
                entry.update(url_provided=bool(item.get("url")))
            local_media.append(entry)
        summary.append(
            {
                "index": index,
                "name": task.get("name", f"task{index}"),
                "model": task.get("model", "wan3.0-video"),
                "resolution": task.get("resolution", "720P"),
                "duration": task.get("duration", -1),
                "audio": task.get("audio", True),
                "media": local_media,
            }
        )
    print(json.dumps(summary, ensure_ascii=False, indent=2))


def run(config_path: Path, state_path: Path, output_dir: Path, submit_gap: float, poll_interval: float) -> None:
    import oss2

    credentials = require_complete_environment()
    tasks = load_config(config_path)
    state_path = state_path.expanduser().resolve()
    if state_path.exists():
        raise RuntimeError(
            f"state file already exists: {state_path}; do not submit again, "
            "continue the recorded task IDs with resume_wan3_tasks.py"
        )
    auth = oss2.Auth(credentials["OSS_ACCESS_KEY_ID"], credentials["OSS_ACCESS_KEY_SECRET"])
    bucket = oss2.Bucket(auth, credentials["OSS_ENDPOINT"], credentials["OSS_BUCKET"], is_path_style=True)
    uploaded_keys: list[str] = []
    state: list[dict] = []

    try:
        for index, task in enumerate(tasks, start=1):
            name = task.get("name", f"task{index}")
            print(f"Submitting {index}/{len(tasks)}: {name}", flush=True)
            media = prepare_media(task, bucket, uploaded_keys)
            response = submit_one(task, media, credentials["DASHSCOPE_API_KEY"])
            task_id = response_value(response, "task_id", "")
            if not task_id:
                code = getattr(response, "code", "unknown")
                message = getattr(response, "message", "no task ID")
                raise RuntimeError(f"Wan submission failed ({code}): {message}")
            record = {
                "name": name,
                "task_id": task_id,
                "status": response_value(response, "task_status", "PENDING"),
                "output": task.get("output", f"{name}.mp4"),
            }
            state.append(record)
            save_json(state_path, state)
            print(f"  task_id={task_id}", flush=True)
            if index < len(tasks):
                time.sleep(submit_gap)

        pending = {record["task_id"] for record in state}
        while pending:
            for record in state:
                if record["task_id"] not in pending:
                    continue
                response = poll_one(record["task_id"], credentials["DASHSCOPE_API_KEY"])
                status = response_value(response, "task_status", "UNKNOWN")
                record["status"] = status
                print(f"  {record['name']}: {status}", flush=True)
                if status in TERMINAL_STATUSES:
                    pending.remove(record["task_id"])
                    if status != "SUCCEEDED":
                        code = response_value(response, "code", "unknown")
                        message = response_value(response, "message", "no message")
                        record["error"] = {"code": code, "message": message}
                    else:
                        video_url = response_value(response, "video_url", "")
                        if not video_url:
                            raise RuntimeError(f"task {record['task_id']} succeeded without video URL")
                        output_path = output_dir / record["output"]
                        download_result(video_url, output_path)
                        record["local_output"] = str(output_path.resolve())
                save_json(state_path, state)
            if pending:
                time.sleep(poll_interval)

        failed = [record for record in state if record["status"] != "SUCCEEDED"]
        if failed:
            raise RuntimeError(f"{len(failed)} Wan task(s) did not succeed")
    finally:
        for object_key in uploaded_keys:
            try:
                bucket.delete_object(object_key)
            except Exception:
                pass


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config", type=Path)
    parser.add_argument("--state", type=Path, default=Path("wan3_tasks.json"))
    parser.add_argument("--output-dir", type=Path, default=Path("."))
    parser.add_argument("--submit-gap", type=float, default=5.0)
    parser.add_argument("--poll-interval", type=float, default=15.0)
    parser.add_argument("--dry-run", action="store_true")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    try:
        tasks = load_config(args.config)
        require_complete_environment()
        if args.dry_run:
            dry_run(tasks)
            return 0
        run(args.config, args.state, args.output_dir, args.submit_gap, args.poll_interval)
        return 0
    except Exception as error:
        if is_environment_error(error):
            return request_environment_input(error)
        return report_execution_error(error)


if __name__ == "__main__":
    sys.exit(main())
