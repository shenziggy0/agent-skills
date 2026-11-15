#!/usr/bin/env python3
"""Resume polling already-submitted Wan tasks without creating duplicates."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import sys
import time


REQUIRED_ENV_VARS = (
    "DASHSCOPE_API_KEY",
    "OSS_ACCESS_KEY_ID",
    "OSS_ACCESS_KEY_SECRET",
    "OSS_BUCKET",
    "OSS_ENDPOINT",
)
TERMINAL_STATUSES = {"SUCCEEDED", "FAILED", "CANCELED", "UNKNOWN"}


def require_complete_environment() -> dict[str, str]:
    values = {name: os.environ.get(name, "").strip() for name in REQUIRED_ENV_VARS}
    missing = [name for name, value in values.items() if not value]
    if missing:
        raise RuntimeError("missing or empty environment variables: " + ", ".join(missing))
    return values


def response_value(response, name: str, default=None):
    output = getattr(response, "output", None)
    if isinstance(output, dict):
        return output.get(name, default)
    return getattr(output, name, default)


def save_json(path: Path, data) -> None:
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)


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


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("state", type=Path)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--poll-interval", type=float, default=15.0)
    args = parser.parse_args()

    credentials = require_complete_environment()
    state = json.loads(args.state.read_text(encoding="utf-8"))
    if not isinstance(state, list) or not state:
        raise ValueError("state must be a non-empty task list")

    from dashscope import VideoSynthesis

    pending = {
        item["task_id"]
        for item in state
        if item.get("status") not in TERMINAL_STATUSES
        or (item.get("status") == "SUCCEEDED" and not item.get("local_output"))
    }
    print(f"Resuming {len(pending)} existing task(s); submitting 0 new task(s).", flush=True)

    while pending:
        for item in state:
            task_id = item.get("task_id")
            if task_id not in pending:
                continue
            try:
                response = VideoSynthesis.fetch(task_id, api_key=credentials["DASHSCOPE_API_KEY"])
            except Exception as error:
                print(
                    f"  {item.get('name', task_id)}: transient poll error: {type(error).__name__}",
                    flush=True,
                )
                continue
            status = response_value(response, "task_status", "UNKNOWN")
            item["status"] = status
            print(f"  {item.get('name', task_id)}: {status}", flush=True)
            if status in TERMINAL_STATUSES:
                pending.remove(task_id)
                if status == "SUCCEEDED":
                    video_url = response_value(response, "video_url", "")
                    if not video_url:
                        raise RuntimeError(f"task {task_id} succeeded without video URL")
                    output_path = args.output_dir / item.get(
                        "output", f"{item.get('name', task_id)}.mp4"
                    )
                    download_result(video_url, output_path)
                    item["local_output"] = str(output_path.resolve())
                else:
                    item["error"] = {
                        "code": response_value(response, "code", "unknown"),
                        "message": response_value(response, "message", "no message"),
                    }
            save_json(args.state, state)
        if pending:
            time.sleep(args.poll_interval)

    failed = [item for item in state if item.get("status") != "SUCCEEDED"]
    return 1 if failed else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:
        message = re.sub(r"https?://\S+", "<redacted-url>", str(error))
        print(f"STEP_FAILED\n{type(error).__name__}: {message[:800]}", file=sys.stderr)
        sys.exit(1)
