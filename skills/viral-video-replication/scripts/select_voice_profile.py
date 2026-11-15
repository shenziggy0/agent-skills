#!/usr/bin/env python3
"""Select one reusable Qwen-Audio voice profile from the official catalog."""

import argparse
import json
from pathlib import Path
import re


import os

# 基础音色表路径：用 --catalog 传入，或设置环境变量 QWEN_VOICE_CATALOG
DEFAULT_CATALOG = os.environ.get("QWEN_VOICE_CATALOG")
DEFAULT_MODEL = "qwen-audio-3.0-tts-plus"


def normalized_tokens(value):
    return [token.strip().lower() for token in re.split(r"[,，、;；\s]+", value or "") if token.strip()]


def load_rows(path):
    from openpyxl import load_workbook

    worksheet = load_workbook(path, read_only=True, data_only=True).active
    iterator = worksheet.iter_rows(values_only=True)
    headers = [str(value).strip() if value is not None else "" for value in next(iterator)]
    rows = []
    for values in iterator:
        row = dict(zip(headers, values))
        if row.get("voice参数"):
            rows.append(row)
    return rows


def score_row(row, gender, age, traits, scene, language):
    score = 0.0
    gender_value = str(row.get("性别") or "").strip()
    if gender:
        score += 30 if gender_value == gender else -100
    if age is not None and isinstance(row.get("年龄"), (int, float)):
        score += max(0, 20 - abs(float(row["年龄"]) - age))
    if language:
        score += 10 if language.lower() in str(row.get("语种") or "").lower() else -20
    haystack = " ".join(
        str(row.get(column) or "").lower() for column in ("名称", "特质", "适用场景", "语种")
    )
    for token in normalized_tokens(traits):
        if token in haystack:
            score += 8
    for token in normalized_tokens(scene):
        if token in haystack:
            score += 6
    return score


def select(args):
    if not args.catalog:
        raise SystemExit("请用 --catalog 指定基础音色表（xlsx），或设置环境变量 QWEN_VOICE_CATALOG")
    catalog = Path(args.catalog).expanduser().resolve()
    if not catalog.is_file():
        raise FileNotFoundError(catalog)
    rows = load_rows(catalog)
    ranked = sorted(
        (
            (score_row(row, args.gender, args.age, args.traits, args.scene, args.language), row)
            for row in rows
        ),
        key=lambda item: item[0],
        reverse=True,
    )
    if not ranked or ranked[0][0] < -50:
        raise RuntimeError("no catalog voice matches the requested gender/language")

    selected_score, selected = ranked[0]
    profile = {
        "model": DEFAULT_MODEL,
        "voice": selected["voice参数"],
        "display_name": selected.get("名称"),
        "gender": selected.get("性别"),
        "age": selected.get("年龄"),
        "traits": selected.get("特质"),
        "use_case": selected.get("适用场景"),
        "language": selected.get("语种"),
        "preview_audio": selected.get("预览音频文件名"),
        "source_catalog": str(catalog),
        "selection": {
            "requested_gender": args.gender,
            "requested_age": args.age,
            "requested_traits": args.traits,
            "requested_scene": args.scene,
            "requested_language": args.language,
            "score": selected_score,
        },
        "tts": {"rate": 1.0, "pitch": 1.0, "seed": 0, "instruction": args.instruction},
        "alternatives": [
            {
                "voice": row["voice参数"],
                "display_name": row.get("名称"),
                "score": score,
                "gender": row.get("性别"),
                "age": row.get("年龄"),
                "traits": row.get("特质"),
                "use_case": row.get("适用场景"),
            }
            for score, row in ranked[1:4]
        ],
    }
    output = Path(args.output).expanduser().resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(profile, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Selected: {profile['display_name']} ({profile['voice']})")
    print(f"Profile: {output}")


def build_parser():
    parser = argparse.ArgumentParser(description="Select one Qwen-Audio voice for a target person")
    parser.add_argument("--output", required=True)
    parser.add_argument("--catalog", default=DEFAULT_CATALOG)
    parser.add_argument("--gender", choices=("男", "女"))
    parser.add_argument("--age", type=float)
    parser.add_argument("--traits", default="自然,可信")
    parser.add_argument("--scene", default="日常对话")
    parser.add_argument("--language", default="中文")
    parser.add_argument("--instruction", default="自然、可信、清晰的普通话表达")
    return parser


def main():
    args = build_parser().parse_args()
    select(args)


if __name__ == "__main__":
    main()
