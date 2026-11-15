#!/usr/bin/env python3
"""Validate that every talking-head or mixed Wan task uses one voice anchor."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_tasks(config_path: Path) -> list[dict]:
    data = json.loads(config_path.read_text(encoding="utf-8"))
    tasks = data.get("tasks") if isinstance(data, dict) else data
    if not isinstance(tasks, list) or not tasks:
        raise ValueError(f"{config_path}: config must contain a non-empty task list")
    return tasks


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("configs", nargs="+", type=Path)
    parser.add_argument("--expected-audio", required=True, type=Path)
    parser.add_argument("--manifest", type=Path)
    args = parser.parse_args()

    expected_path = args.expected_audio.expanduser().resolve()
    if not expected_path.is_file():
        raise FileNotFoundError(f"expected voice anchor not found: {expected_path}")
    expected_hash = sha256(expected_path)

    records: list[dict[str, str]] = []
    errors: list[str] = []
    for config in args.configs:
        config_path = config.expanduser().resolve()
        for index, task in enumerate(load_tasks(config_path), start=1):
            if task.get("scene_type") not in {"talking_head", "mixed"}:
                continue
            name = task.get("name", f"task{index}")
            anchors = [
                item for item in task.get("media", [])
                if item.get("type") == "reference_audio"
            ]
            if len(anchors) != 1 or not anchors[0].get("path"):
                errors.append(f"{config_path}:{name}: expected exactly one local reference_audio")
                continue
            anchor_path = Path(anchors[0]["path"]).expanduser().resolve()
            if not anchor_path.is_file():
                errors.append(f"{config_path}:{name}: reference_audio not found: {anchor_path}")
                continue
            anchor_hash = sha256(anchor_path)
            if anchor_hash != expected_hash:
                errors.append(f"{config_path}:{name}: reference_audio SHA-256 differs from expected anchor")
            records.append(
                {
                    "config": str(config_path),
                    "task": name,
                    "reference_audio": str(anchor_path),
                    "sha256": anchor_hash,
                }
            )

    if not records:
        errors.append("no talking_head or mixed tasks were found")
    if errors:
        raise ValueError("voice anchor validation failed:\n- " + "\n- ".join(errors))

    manifest = {
        "expected_audio": str(expected_path),
        "sha256": expected_hash,
        "wan_direct_tasks": records,
    }
    payload = json.dumps(manifest, ensure_ascii=False, indent=2)
    if args.manifest:
        manifest_path = args.manifest.expanduser().resolve()
        manifest_path.parent.mkdir(parents=True, exist_ok=True)
        manifest_path.write_text(payload + "\n", encoding="utf-8")
    print(payload)


if __name__ == "__main__":
    main()
