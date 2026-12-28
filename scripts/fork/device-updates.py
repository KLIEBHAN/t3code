"""Publish the fork updater's local, non-sensitive build metadata for T3 Code."""

import datetime
import functools
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path


def local_git(*args, stdin=None):
    # A receiving Mac may have only a shallow, blobless checkout. Never fetch to fill gaps.
    try:
        return subprocess.check_output(
            ["git", *args],
            env={**os.environ, "GIT_NO_LAZY_FETCH": "1", "GIT_ALLOW_PROTOCOL": ""},
            input=stdin, stderr=subprocess.DEVNULL, timeout=3, encoding="utf-8", errors="replace",
        )
    except (OSError, subprocess.SubprocessError):
        return ""


@functools.lru_cache(maxsize=4)
def pull_requests(commit):
    history = local_git("log", "--first-parent", "-128", "--no-show-signature", "--format=%H %s", commit, "--")
    candidates = {}
    for line in history.split("\n"):
        sha, _, title = line.partition(" ")
        match = re.search(r" \(#([1-9][0-9]{0,9})\)$", title) or re.match(
            r"^Merge pull request #([1-9][0-9]{0,9}) from KLIEBHAN/", title
        )
        if match:
            candidates.setdefault(int(match[1]), sha)
            if len(candidates) == 12:
                break
    if not candidates:
        return []
    # Squashes can have any scope. Check for the fork tree in one batch, even in a blobless clone.
    trees = "".join(f"{sha}:scripts/fork\n" for sha in candidates.values())
    kinds = local_git("cat-file", "--batch-check=%(objecttype)", stdin=trees)
    return [number for number, kind in zip(candidates, kinds.splitlines()) if kind == "tree"]


def iso_utc(epoch):
    if not epoch or not epoch.isdecimal():
        return None
    seconds = int(epoch)
    if seconds <= 0:
        return None
    return datetime.datetime.fromtimestamp(seconds, datetime.timezone.utc).isoformat(
        timespec="seconds"
    )


def build(commit, version, profile_expires=""):
    if not re.fullmatch(r"[a-f0-9]{40}", commit):
        return None
    if not re.fullmatch(r"[0-9][a-zA-Z0-9.+_-]{0,99}", version):
        version = ""
    result = {"commit": commit, "version": version, "pullRequests": pull_requests(commit)}
    expires_at = iso_utc(profile_expires)
    if expires_at:
        result["profileExpiresAt"] = expires_at
    return result


def device(commit, version, staged, staged_version, expires="", staged_expires=""):
    renewed = staged_expires.isdecimal() and (
        not expires or expires.isdecimal() and int(staged_expires) > int(expires)
    )
    return {
        "installed": build(commit, version, expires),
        "staged": build(staged, staged_version, staged_expires)
        if staged != commit or renewed
        else None,
    }


def report(state, mac, iphone):
    data = {
        "reportedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "mac": mac,
        "iphone": iphone if any(iphone.values()) else None,
    }
    target = state / "device-updates.json"
    output = tempfile.NamedTemporaryFile(dir=state, mode="w", delete=False)
    try:
        with output:
            json.dump(data, output)
        os.replace(output.name, target)
    finally:
        Path(output.name).unlink(missing_ok=True)


if __name__ == "__main__":
    report(Path(sys.argv[1]), device(*sys.argv[2:6]), device(*sys.argv[6:]))
