#!/usr/bin/env python3
"""Backward-compatible IMS VideoDetext entrypoint."""

import sys

from erase_video_ims import main


if __name__ == "__main__":
    if "--mode" not in sys.argv:
        sys.argv.extend(["--mode", "subtitle"])
    sys.exit(main())
