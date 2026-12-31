#!/usr/bin/env python3
"""Read-only exact GitHub Actions combined-gate proof, no raw API data or tokens logged."""
import json
import os
import re
import sys
import urllib.error
import urllib.request

REPO = "ZencorZ/sirius-life"
API = "https://api.github.com/repos/" + REPO
WORKFLOW_ID = 475065700
WORKFLOW_PATH = ".github/workflows/production-candidate.yml"
BRANCH = "feature/11-production-preview"
JOB_NAMES = {"staging", "production-shape", "production-data"}
EXPECTED_JOB_IDS = {"staging": 163789620356, "production-shape": 163791502474, "production-data": 163795187807}


def require(ok):
    if not ok:
        raise ValueError("exact combined proof unavailable or mismatched")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError("unexpected API redirect")


def read_json(path, token):
    url = API + path
    req = urllib.request.Request(url, headers={
        "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
        "Authorization": "Bearer " + token, "User-Agent": "Sirius-Life-release-proof",
    })
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=15) as result:
        require(result.geturl() == url)
        raw = result.read(2*1024*1024+1)
        require(len(raw) <= 2*1024*1024)
        return json.loads(raw)


def verify(run, jobs, ref, expected_sha, expected_tree, run_id, attempt):
    require(isinstance(run, dict) and isinstance(jobs, dict) and isinstance(ref, dict))
    require(run.get("id") == run_id and run.get("run_attempt") == attempt)
    require(run.get("head_sha") == expected_sha and run.get("head_branch") == BRANCH)
    require(run.get("status") == "completed" and run.get("conclusion") == "success")
    require(run.get("event") == "push" and run.get("workflow_id") == WORKFLOW_ID)
    require(run.get("path") in (WORKFLOW_PATH, WORKFLOW_PATH+"@"+BRANCH, WORKFLOW_PATH+"@refs/heads/"+BRANCH))
    require(run.get("head_commit", {}).get("id") == expected_sha and run.get("head_commit", {}).get("tree_id") == expected_tree)
    require(run.get("repository", {}).get("full_name") == REPO)
    require(run.get("head_repository", {}).get("full_name") == REPO)
    rows = jobs.get("jobs", [])
    require(jobs.get("total_count") == len(rows) == 3 and {j.get("name") for j in rows} == JOB_NAMES)
    out = {}
    for job in rows:
        name = job["name"]
        require(job.get("status") == "completed" and job.get("conclusion") == "success")
        require(job.get("run_id") == run_id and job.get("run_attempt", attempt) == attempt)
        # The REST attempt-specific jobs endpoint identifies the attempt; the
        # documented job payload may omit its redundant run_attempt field.
        require(job.get("head_sha") == expected_sha)
        require(type(job.get("id")) is int and job["id"] > 0)
        require(name not in out and job["id"] not in out.values())
        out[name] = job["id"]
    require(out == EXPECTED_JOB_IDS)
    require(ref.get("ref") == "refs/heads/" + BRANCH)
    require(ref.get("object", {}).get("type") == "commit" and ref["object"].get("sha") == expected_sha)
    return {"head_sha": expected_sha, "head_tree": expected_tree, "head_branch": BRANCH, "run_id": run_id,
            "run_attempt": attempt, "workflow_id": WORKFLOW_ID, "jobs": out, "conclusion": "success"}


def main():
    sha, tree, rid, attempt = sys.argv[1:]
    require(re.fullmatch(r"[a-f0-9]{40}", sha) and re.fullmatch(r"[a-f0-9]{40}", tree) and re.fullmatch(r"[1-9][0-9]{0,15}", rid) and re.fullmatch(r"[1-9][0-9]{0,5}", attempt))
    rid, attempt = int(rid), int(attempt)
    token = os.environ.get("GITHUB_TOKEN", "")
    require(bool(token) and not any(c.isspace() for c in token))
    prefix = f"/actions/runs/{rid}"
    run = read_json(prefix, token)
    jobs = read_json(prefix + f"/attempts/{attempt}/jobs?per_page=100", token)
    ref = read_json("/git/ref/heads/" + BRANCH, token)
    receipt = verify(run, jobs, ref, sha, tree, rid, attempt)
    print(json.dumps(receipt, sort_keys=True, separators=(",", ":")))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, TypeError, AttributeError, OSError, urllib.error.URLError):
        print("Combined run proof failed (raw API response withheld)", file=sys.stderr)
        raise SystemExit(1)
