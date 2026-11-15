#!/usr/bin/env python3
"""Use Alibaba Cloud IMS Smart Erase for subtitles and/or known logos."""

import argparse
import hashlib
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
SUPPORTED_DELOGO_REGIONS = {"cn-shanghai", "cn-beijing", "ap-southeast-1"}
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


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def infer_region(endpoint):
    match = re.search(r"oss-([a-z0-9-]+)(?:-internal)?\.aliyuncs\.com", endpoint)
    return match.group(1) if match else None


def parse_boxes(raw):
    if not raw:
        return None
    boxes = json.loads(raw)
    if not isinstance(boxes, list) or len(boxes) > 2:
        raise ValueError("--boxes must be a JSON list containing at most two boxes")
    for box in boxes:
        if not isinstance(box, list) or len(box) != 4:
            raise ValueError("each box must be [xmin, ymin, width, height]")
        if any(not isinstance(value, (int, float)) or value < 0 or value > 1 for value in box):
            raise ValueError("box values must be numbers in the range 0..1")
    return boxes


def save_state(path, state):
    temp_path = Path(str(path) + ".tmp")
    temp_path.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    temp_path.replace(path)


def create_ims_client(credentials, region):
    from alibabacloud_ice20201109.client import Client
    from alibabacloud_tea_openapi import models as open_api_models

    config = open_api_models.Config(
        access_key_id=credentials["OSS_ACCESS_KEY_ID"],
        access_key_secret=credentials["OSS_ACCESS_KEY_SECRET"],
        endpoint=f"ice.{region}.aliyuncs.com",
    )
    return Client(config)


def submit_stage(client, stage, input_uri, output_uri, logo_model, boxes, subtitle_region):
    from alibabacloud_ice20201109 import models as ice_models

    if stage == "subtitle":
        function_name = "VideoDetext"
        params = {}
        if subtitle_region:
            params["LimitRegion"] = json.loads(subtitle_region)
    else:
        function_name = "VideoDelogo"
        params = {"LogoModel": logo_model}
        if boxes:
            # IMS expects Boxes itself to be a JSON-encoded string.
            params["Boxes"] = json.dumps(boxes, separators=(",", ":"))

    request = ice_models.SubmitIProductionJobRequest(
        name=f"viral-replication-{stage}-{uuid.uuid4().hex[:8]}",
        function_name=function_name,
        input=ice_models.SubmitIProductionJobRequestInput(type="OSS", media=input_uri),
        output=ice_models.SubmitIProductionJobRequestOutput(type="OSS", media=output_uri),
        job_params=json.dumps(params, ensure_ascii=False, separators=(",", ":")),
    )
    response = client.submit_iproduction_job(request)
    job_id = response.body.job_id
    if not job_id:
        raise RuntimeError(f"IMS {function_name} submission returned no job ID")
    return job_id


def poll_stage(client, job_id, timeout_seconds, poll_seconds):
    from alibabacloud_ice20201109 import models as ice_models

    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        response = client.query_iproduction_job(
            ice_models.QueryIProductionJobRequest(job_id=job_id)
        )
        body = response.body
        status = body.status
        print(f"IMS job {job_id}: {status}")
        if status == "Success":
            return body
        if status == "Fail":
            raise RuntimeError(f"IMS job {job_id} failed: {body.result or 'no result detail'}")
        if status not in {"Queuing", "Analysing", "Analyzing"}:
            raise RuntimeError(f"IMS job {job_id} returned unexpected status: {status}")
        time.sleep(poll_seconds)
    raise RuntimeError(f"IMS job {job_id} polling timed out")


def stage_sequence(mode):
    if mode == "both":
        return ["subtitle", "logo"]
    return [mode]


def erase_video(args, credentials):
    import oss2

    input_path = Path(args.input_video).expanduser().resolve()
    output_path = Path(args.output_video).expanduser().resolve()
    if input_path.suffix.lower() != ".mp4":
        raise ValueError("IMS Smart Erase accepts MP4 input only")
    if not input_path.is_file():
        raise FileNotFoundError(input_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    region = args.region or infer_region(credentials["OSS_ENDPOINT"])
    if not region:
        raise ValueError("cannot infer IMS region from OSS_ENDPOINT; pass --region explicitly")
    if "logo" in stage_sequence(args.mode) and region not in SUPPORTED_DELOGO_REGIONS:
        raise ValueError(
            "IMS VideoDelogo is documented only in cn-shanghai, cn-beijing, and "
            f"ap-southeast-1; current region is {region}"
        )

    state_path = Path(args.state or f"{output_path}.ims-job.json")
    input_hash = sha256_file(input_path)
    boxes = parse_boxes(args.boxes)
    stages = stage_sequence(args.mode)

    auth = oss2.Auth(credentials["OSS_ACCESS_KEY_ID"], credentials["OSS_ACCESS_KEY_SECRET"])
    # Path-style addressing keeps the bucket in the URL path and works with
    # S3-compatible endpoints that do not provide bucket DNS names.
    bucket = oss2.Bucket(auth, credentials["OSS_ENDPOINT"], credentials["OSS_BUCKET"], is_path_style=True)
    client = create_ims_client(credentials, region)

    if state_path.exists():
        state = json.loads(state_path.read_text(encoding="utf-8"))
        if state.get("input_sha256") != input_hash or state.get("mode") != args.mode:
            raise RuntimeError("existing IMS state belongs to a different input or mode")
        if state.get("downloaded") and output_path.is_file():
            if state.get("output_sha256") == sha256_file(output_path):
                print(f"Already complete: {output_path}")
                return
            raise RuntimeError("local IMS output no longer matches the completed job state")
    else:
        run_id = uuid.uuid4().hex
        input_key = f"wan3-video/ims-erase/{run_id}/input.mp4"
        bucket.put_object_from_file(input_key, str(input_path))
        state = {
            "version": 1,
            "input_sha256": input_hash,
            "input_path": str(input_path),
            "output_path": str(output_path),
            "mode": args.mode,
            "region": region,
            "input_key": input_key,
            "stages": {},
        }
        save_state(state_path, state)

    current_key = state["input_key"]
    for index, stage in enumerate(stages, 1):
        stage_state = state["stages"].setdefault(stage, {})
        output_key = stage_state.get("output_key") or (
            f"wan3-video/ims-erase/{Path(state['input_key']).parent.name}/"
            f"{index:02d}-{stage}.mp4"
        )
        stage_state["output_key"] = output_key
        if stage_state.get("status") != "Success":
            if not stage_state.get("job_id"):
                stage_state["job_id"] = submit_stage(
                    client,
                    stage,
                    f"oss://{credentials['OSS_BUCKET']}/{current_key}",
                    f"oss://{credentials['OSS_BUCKET']}/{output_key}",
                    args.logo_model,
                    boxes,
                    args.subtitle_region,
                )
                stage_state["status"] = "Submitted"
                save_state(state_path, state)
                print(f"Submitted IMS {stage}: {stage_state['job_id']}")
            poll_stage(client, stage_state["job_id"], args.timeout, args.poll_seconds)
            stage_state["status"] = "Success"
            save_state(state_path, state)
        current_key = output_key

    bucket.get_object_to_file(current_key, str(output_path))
    if not output_path.is_file() or output_path.stat().st_size == 0:
        raise RuntimeError("IMS output download produced an empty file")
    state["downloaded"] = True
    state["output_sha256"] = sha256_file(output_path)
    save_state(state_path, state)

    if not args.keep_oss:
        keys = [state["input_key"]] + [item["output_key"] for item in state["stages"].values()]
        for key in keys:
            bucket.delete_object(key)
        state["oss_temp_deleted"] = True
        save_state(state_path, state)
    print(f"Done: {output_path}")


def build_parser():
    parser = argparse.ArgumentParser(
        description="Alibaba Cloud IMS Smart Erase with resumable job state"
    )
    parser.add_argument("input_video")
    parser.add_argument("output_video")
    parser.add_argument("--mode", choices=("subtitle", "logo", "both"), default="both")
    parser.add_argument("--region", help="IMS region; defaults to region parsed from OSS_ENDPOINT")
    parser.add_argument("--logo-model", default="internet", choices=("internet", "tv", "internet,tv"))
    parser.add_argument("--boxes", help='optional JSON, e.g. "[[0,0,0.2,0.2]]"')
    parser.add_argument("--subtitle-region", help="optional LimitRegion JSON for VideoDetext")
    parser.add_argument("--state", help="job-state JSON path")
    parser.add_argument("--poll-seconds", type=float, default=15.0)
    parser.add_argument("--timeout", type=float, default=3600.0)
    parser.add_argument("--keep-oss", action="store_true", help="retain temporary OSS objects")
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
        erase_video(args, credentials)
        return 0
    except Exception as error:
        if is_environment_error(error):
            return request_environment_input(error)
        return report_execution_error(error)


if __name__ == "__main__":
    sys.exit(main())
