#!/usr/bin/env python3
"""
OpenSpec 双门禁执行器与 archive-check 校验器
生成固定 runId 的 .gate/<runId>/report.json 供 verification.md 绑定核验。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR / "scripts"))

from meeting_guard import GuardError, parse_glossary, validate_prototype_html, validate_skills  # noqa: E402


TRACKED_DIRS = ["contracts", ".dsh/skills", "scripts", "tests"]
TRACKED_FILES = ["docs/dsh-windows-flow.html"]


def compute_tree_digest(root: Path = ROOT_DIR) -> str:
    h = hashlib.sha256()
    for rel_dir in TRACKED_DIRS:
        base = root / rel_dir
        if not base.exists():
            continue
        for p in sorted(base.rglob("*")):
            if p.is_file() and "__pycache__" not in p.parts:
                rel = p.relative_to(root).as_posix()
                h.update(rel.encode("utf-8"))
                h.update(p.read_bytes())
    for rel_file in TRACKED_FILES:
        fp = root / rel_file
        if fp.is_file():
            h.update(rel_file.encode("utf-8"))
            h.update(fp.read_bytes())
    return h.hexdigest()


def get_git_head(root: Path = ROOT_DIR) -> str:
    try:
        out = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, stderr=subprocess.DEVNULL, text=True)
        return out.strip()
    except subprocess.CalledProcessError:
        return "UNCOMMITTED"


def run_gate(run_id: Optional[str] = None) -> Dict[str, Any]:
    rid = run_id or datetime.now(timezone.utc).strftime("gate-%Y%m%dT%H%M%SZ")
    gate_dir = ROOT_DIR / ".gate" / rid
    gate_dir.mkdir(parents=True, exist_ok=True)

    steps: List[Dict[str, Any]] = []
    scenarios: Dict[str, str] = {"SC-MS-01": "FAIL", "SC-MS-02": "FAIL", "SC-MS-03": "FAIL", "SC-MS-04": "FAIL"}

    # Step 1: Validate Skills
    try:
        skill_res = validate_skills()
        steps.append({"name": "validate-skills", "status": "PASS", "detail": skill_res})
        sc1_ok = True
    except GuardError as err:
        steps.append({"name": "validate-skills", "status": "FAIL", "error": err.code, "message": err.message})
        sc1_ok = False

    # Step 2: Validate Glossary
    try:
        entries = parse_glossary()
        steps.append({"name": "validate-glossary", "status": "PASS", "entries": len(entries)})
        gl_ok = True
    except GuardError as err:
        steps.append({"name": "validate-glossary", "status": "FAIL", "error": err.code, "message": err.message})
        gl_ok = False

    # Step 2.5: Validate Prototype HTML (SC-MS-04)
    try:
        proto_res = validate_prototype_html()
        steps.append({"name": "validate-prototype-html", "status": "PASS", "detail": proto_res})
        proto_ok = True
    except GuardError as err:
        steps.append({"name": "validate-prototype-html", "status": "FAIL", "error": err.code, "message": err.message})
        proto_ok = False

    # Step 3: Run unittest suite
    loader = unittest.TestLoader()
    suite = loader.discover(str(ROOT_DIR / "tests"), pattern="test_*.py")
    runner = unittest.TextTestRunner(verbosity=1)
    result = runner.run(suite)
    tests_ok = result.wasSuccessful() and result.testsRun > 0
    steps.append(
        {
            "name": "unittest-golden-and-adversarial",
            "status": "PASS" if tests_ok else "FAIL",
            "tests_run": result.testsRun,
            "failures": len(result.failures),
            "errors": len(result.errors),
        }
    )

    if sc1_ok and tests_ok:
        scenarios["SC-MS-01"] = "PASS"
    if tests_ok:
        scenarios["SC-MS-02"] = "PASS"
    if gl_ok and tests_ok:
        scenarios["SC-MS-03"] = "PASS"
    if proto_ok and tests_ok:
        scenarios["SC-MS-04"] = "PASS"

    complete = all(v == "PASS" for v in scenarios.values()) and all(s["status"] == "PASS" for s in steps)
    report = {
        "schema": "openspec-gate-report-v1",
        "runId": rid,
        "head": get_git_head(),
        "treeDigest": compute_tree_digest(),
        "complete": complete,
        "steps": steps,
        "scenarios": scenarios,
    }
    report_path = gate_dir / "report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return report


def archive_check(report_path: Path, required_scenarios: Optional[List[str]] = None) -> Dict[str, Any]:
    if not report_path.exists():
        raise GuardError("ERR_SCHEMA_VIOLATION", f"Gate 报告不存在: {report_path}")
    data = json.loads(report_path.read_text(encoding="utf-8"))
    if data.get("schema") != "openspec-gate-report-v1":
        raise GuardError("ERR_SCHEMA_VIOLATION", "Gate 报告 schema 不匹配")
    if not data.get("complete", False):
        raise GuardError("ERR_SCHEMA_VIOLATION", "Gate 报告未完成 (complete != true)")

    current_digest = compute_tree_digest()
    if data.get("treeDigest") != current_digest:
        raise GuardError(
            "ERR_SSOT_DRIFT",
            f"工作区指纹漂移: 报告={data.get('treeDigest')} 当前={current_digest}",
        )

    reqs = required_scenarios or ["SC-MS-01", "SC-MS-02", "SC-MS-03", "SC-MS-04"]
    scenarios = data.get("scenarios", {})
    for sc in reqs:
        if scenarios.get(sc) != "PASS":
            raise GuardError("ERR_SCHEMA_VIOLATION", f"必测场景未通过: {sc}={scenarios.get(sc)}")

    return {"status": "PASS", "runId": data["runId"], "treeDigest": current_digest}


def main() -> int:
    parser = argparse.ArgumentParser(description="OpenSpec Gate & Archive-Check CLI")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_run = sub.add_parser("run", help="执行全量门禁并生成报告")
    p_run.add_argument("--run-id", default=None)

    p_chk = sub.add_parser("archive-check", help="核验固定 Gate 报告与防漂移指纹")
    p_chk.add_argument("--report", type=Path, required=True)

    args = parser.parse_args()
    try:
        if args.cmd == "run":
            rep = run_gate(run_id=args.run_id)
            print(json.dumps(rep, ensure_ascii=False, indent=2))
            return 0 if rep["complete"] else 1
        if args.cmd == "archive-check":
            res = archive_check(args.report)
            print(json.dumps(res, ensure_ascii=False, indent=2))
            return 0
    except GuardError as err:
        print(json.dumps({"status": "FAIL", "code": err.code, "message": err.message}, ensure_ascii=False, indent=2), file=sys.stderr)
        return 1
    return 1


if __name__ == "__main__":
    sys.exit(main())
