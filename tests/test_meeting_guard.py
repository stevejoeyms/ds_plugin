#!/usr/bin/env python3
"""
DSH Meeting Workspace 确定性单测、Golden 回放与对抗负例测试套件
覆盖: SC-MS-01, SC-MS-02, SC-MS-03 及 archive-check 拒绝测试
"""

from __future__ import annotations

import copy
import hashlib
import json
import os
import sys
import unittest
from contextlib import contextmanager
from tempfile import TemporaryDirectory
from uuid import uuid4
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR / "scripts"))

from meeting_guard import (  # noqa: E402
    GuardError,
    chunk_transcript,
    normalize_with_glossary,
    parse_glossary,
    validate_artifact,
    validate_prototype_html,
    validate_skills,
    validate_transcript,
)
from run_gate import archive_check, compute_tree_digest  # noqa: E402


GOLDEN_TX = ROOT_DIR / "tests" / "golden" / "requirements_review_transcript.txt"
GOLDEN_ART = ROOT_DIR / "tests" / "golden" / "requirements_review_expected.json"


@contextmanager
def fixture_directory():
    # Keep Windows test files inside the project and inherit workspace ACLs.
    # Python 3.13+ mkdtemp applies a restricted ACL to its newly created directory.
    if os.name != "nt":
        with TemporaryDirectory() as directory:
            yield directory
        return
    import shutil

    directory = ROOT_DIR / ".gate" / f"test-fixture-{uuid4().hex}"
    directory.mkdir(parents=True)
    try:
        yield directory
    finally:
        shutil.rmtree(directory)


class TestMeetingGuard(unittest.TestCase):
    # --- SC-MS-01: Skill 元数据与 SSOT 引用合规 ---
    def test_sc_ms_01_skills_valid(self) -> None:
        res = validate_skills()
        self.assertEqual(res["status"], "PASS")
        self.assertEqual(len(res["validated_skills"]), 6)

    def test_sc_ms_01_reject_dangling_rule_ref_and_mismatch_name(self) -> None:
        with fixture_directory() as tmp:
            skills_dir = Path(tmp) / "skills"
            for name in [
                "meeting-workspace",
                "meeting-minutes",
                "meeting-requirements-review",
                "meeting-client-discovery",
                "meeting-project-sync",
                "meeting-tech-design",
            ]:
                d = skills_dir / name
                d.mkdir(parents=True)
                (d / "SKILL.md").write_text(
                    f"---\nname: {name}\ndescription: ok\n---\nR-FACT-01 R-FACT-02 R-FACT-03 R-FACT-04 R-FACT-05\n",
                    encoding="utf-8",
                )
            # 1) 制造悬空规则 ID
            bad = skills_dir / "meeting-minutes" / "SKILL.md"
            bad.write_text(
                "---\nname: meeting-minutes\ndescription: ok\n---\nR-FACT-01 R-FACT-02 R-FACT-03 R-FACT-04 R-FACT-05 R-FACT-99\n",
                encoding="utf-8",
            )
            with self.assertRaises(GuardError) as ctx:
                validate_skills(skills_dir=skills_dir)
            self.assertEqual(ctx.exception.code, "ERR_SSOT_DRIFT")

            # 2) 制造 name 与目录名不匹配
            bad.write_text(
                "---\nname: wrong-name\ndescription: ok\n---\nR-FACT-01 R-FACT-02 R-FACT-03 R-FACT-04 R-FACT-05\n",
                encoding="utf-8",
            )
            with self.assertRaises(GuardError) as ctx2:
                validate_skills(skills_dir=skills_dir)
            self.assertEqual(ctx2.exception.code, "ERR_SSOT_DRIFT")

            # 3) 缺失已注册规则 R-FACT-05
            bad.write_text(
                "---\nname: meeting-minutes\ndescription: ok\n---\nR-FACT-01 R-FACT-02 R-FACT-03 R-FACT-04\n",
                encoding="utf-8",
            )
            with self.assertRaises(GuardError) as ctx3:
                validate_skills(skills_dir=skills_dir)
            self.assertEqual(ctx3.exception.code, "ERR_SSOT_DRIFT")

    # --- SC-MS-02: Golden 正例与防空载/防幻觉反例 ---
    def test_sc_ms_02_golden_artifact_pass(self) -> None:
        tx = GOLDEN_TX.read_text(encoding="utf-8")
        art = json.loads(GOLDEN_ART.read_text(encoding="utf-8"))
        res = validate_artifact(art, transcript_text=tx)
        self.assertEqual(res["status"], "PASS")

    def test_sc_ms_02_reject_vacuous_pass_and_hallucinations(self) -> None:
        tx = GOLDEN_TX.read_text(encoding="utf-8")
        base = json.loads(GOLDEN_ART.read_text(encoding="utf-8"))

        # 反例 1: 空负载 (Vacuous Pass) 必须拒绝
        empty_art = copy.deepcopy(base)
        empty_art["decisions"] = []
        empty_art["action_items"] = []
        with self.assertRaises(GuardError) as ctx_empty:
            validate_artifact(empty_art, transcript_text=tx)
        self.assertEqual(ctx_empty.exception.code, "ERR_NO_EXTRACTABLE_ITEMS")

        # 反例 2: 缺失时间戳证据 (R-FACT-03)
        no_ts = copy.deepcopy(base)
        no_ts["decisions"][0]["evidence_timestamp"] = "无"
        with self.assertRaises(GuardError) as ctx_ts:
            validate_artifact(no_ts, transcript_text=tx)
        self.assertEqual(ctx_ts.exception.code, "ERR_MISSING_EVIDENCE")

        # 反例 3: 编造未在原文出现的负责人 (R-FACT-02/04)
        fake_owner = copy.deepcopy(base)
        fake_owner["action_items"][0]["owner"] = "张三"
        with self.assertRaises(GuardError) as ctx_owner:
            validate_artifact(fake_owner, transcript_text=tx)
        self.assertEqual(ctx_owner.exception.code, "ERR_UNCONFIRMED_FABRICATION")

        # 反例 4: 缺失 SSOT 规则声明
        no_refs = copy.deepcopy(base)
        no_refs["ssot_rule_refs"] = ["R-FACT-01"]
        with self.assertRaises(GuardError) as ctx_refs:
            validate_artifact(no_refs, transcript_text=tx)
        self.assertEqual(ctx_refs.exception.code, "ERR_SSOT_DRIFT")

    def test_transcript_evidence_must_resolve(self) -> None:
        tx = GOLDEN_TX.read_text(encoding="utf-8")
        base = json.loads(GOLDEN_ART.read_text(encoding="utf-8"))
        for stamp in ("09:59", "02:18-09:59", "02:45-02:18", "约 02:18", "02:65"):
            with self.subTest(stamp=stamp):
                art = copy.deepcopy(base)
                art["decisions"][0]["evidence_timestamp"] = stamp
                with self.assertRaises(GuardError) as err:
                    validate_artifact(art, transcript_text=tx)
                self.assertEqual(err.exception.code, "ERR_MISSING_EVIDENCE")

    # --- SC-MS-03: 术语表、原文只读 SHA-256、脏输入拦截与阈值注入 ---
    def test_sc_ms_03_glossary_and_readonly_transcript(self) -> None:
        before_sha = hashlib.sha256(GOLDEN_TX.read_bytes()).hexdigest()
        entries = parse_glossary()
        tx_text = GOLDEN_TX.read_text(encoding="utf-8")
        normalized = normalize_with_glossary(tx_text, entries)

        self.assertIn("BRD", normalized)
        self.assertIn("UAT", normalized)
        self.assertIn("C++", normalized)
        self.assertIn("HTTP/2", normalized)
        self.assertIn("AI-Agent", normalized)

        after_sha = hashlib.sha256(GOLDEN_TX.read_bytes()).hexdigest()
        self.assertEqual(before_sha, after_sha, "原始转写文件哈希必须保持绝对不变")

    def test_sc_ms_03_reject_dirty_inputs_fail_closed(self) -> None:
        # 1) 空与纯空白
        for blank in ["", "   \n\t  "]:
            with self.assertRaises(GuardError) as ctx:
                validate_transcript(blank)
            self.assertEqual(ctx.exception.code, "ERR_EMPTY_TRANSCRIPT")

        # 2) 纯标点伪非空
        with self.assertRaises(GuardError) as ctx_punct:
            validate_transcript("... --- !!! 。。。")
        self.assertEqual(ctx_punct.exception.code, "ERR_INVALID_TRANSCRIPT")

        # 3) 损坏术语表 (缺少 => 或多个 =>)
        with fixture_directory() as tmp:
            bad_gl = Path(tmp) / "glossary.txt"
            bad_gl.write_text("C++: cpp\n", encoding="utf-8")
            with self.assertRaises(GuardError) as ctx_gl:
                parse_glossary(bad_gl)
            self.assertEqual(ctx_gl.exception.code, "ERR_INVALID_GLOSSARY")

            bad_gl.write_text("A => B => C\n", encoding="utf-8")
            with self.assertRaises(GuardError) as ctx_gl2:
                parse_glossary(bad_gl)
            self.assertEqual(ctx_gl2.exception.code, "ERR_INVALID_GLOSSARY")

    def test_sc_ms_03_progressive_threshold_injection(self) -> None:
        tx = GOLDEN_TX.read_text(encoding="utf-8")
        old_env = os.environ.get("DSH_MEETING_CHUNK_THRESHOLD")
        try:
            os.environ["DSH_MEETING_CHUNK_THRESHOLD"] = "180"
            res = chunk_transcript(tx)
            self.assertEqual(res["mode"], "progressive_indexed")
            self.assertEqual(res["threshold"], 180)
            self.assertGreater(len(res["chunks"]), 1)
            self.assertIn("chunk_id", res["chunks"][0])
            self.assertIn("time_range", res["chunks"][0])
        finally:
            if old_env is None:
                os.environ.pop("DSH_MEETING_CHUNK_THRESHOLD", None)
            else:
                os.environ["DSH_MEETING_CHUNK_THRESHOLD"] = old_env

    def test_archive_check_rejects_drift_and_incomplete(self) -> None:
        with fixture_directory() as tmp:
            rep_path = Path(tmp) / "report.json"
            # 1) 指纹漂移拒绝
            rep_path.write_text(
                json.dumps(
                    {
                        "schema": "openspec-gate-report-v1",
                        "runId": "test-run",
                        "treeDigest": "deadbeef",
                        "complete": True,
                        "scenarios": {"SC-MS-01": "PASS", "SC-MS-02": "PASS", "SC-MS-03": "PASS", "SC-MS-04": "PASS"},
                    }
                ),
                encoding="utf-8",
            )
            with self.assertRaises(GuardError) as ctx_drift:
                archive_check(rep_path)
            self.assertEqual(ctx_drift.exception.code, "ERR_SSOT_DRIFT")

            # 2) 未完成报告拒绝
            rep_path.write_text(
                json.dumps(
                    {
                        "schema": "openspec-gate-report-v1",
                        "runId": "test-run",
                        "treeDigest": compute_tree_digest(),
                        "complete": False,
                        "scenarios": {"SC-MS-01": "PASS", "SC-MS-02": "FAIL", "SC-MS-03": "PASS", "SC-MS-04": "PASS"},
                    }
                ),
                encoding="utf-8",
            )
            with self.assertRaises(GuardError) as ctx_inc:
                archive_check(rep_path)
            self.assertEqual(ctx_inc.exception.code, "ERR_SCHEMA_VIOLATION")

    # --- v1.1 增强与 SC-MS-04 原型校验测试 ---
    def test_sc_ms_02_custom_template_and_user_speaker_map(self) -> None:
        tx = GOLDEN_TX.read_text(encoding="utf-8")
        base = json.loads(GOLDEN_ART.read_text(encoding="utf-8"))

        # 正例: custom 模板 + manual 纠偏 + 真实出现在原文中的 Speaker A 映射
        custom_art = copy.deepcopy(base)
        custom_art["scene_type"] = "custom"
        custom_art["template_id"] = "tpl-weekly-exec"
        custom_art["template_name"] = "高管周报精简模板"
        custom_art["template_source"] = "manual"
        custom_art["user_speaker_map"] = {"Speaker A": "张伟"}
        custom_art["action_items"][0]["owner"] = "张伟"
        res = validate_artifact(custom_art, transcript_text=tx)
        self.assertEqual(res["status"], "PASS")

        # 反例: 伪造原文不存在的 Speaker X 试图洗白负责人
        forged = copy.deepcopy(custom_art)
        forged["user_speaker_map"] = {"Speaker X": "张伟"}
        with self.assertRaises(GuardError) as ctx_forged:
            validate_artifact(forged, transcript_text=tx)
        self.assertEqual(ctx_forged.exception.code, "ERR_UNCONFIRMED_FABRICATION")

    def test_sc_ms_02_v1_1_nested_minlength_and_explicit_empty_reason(self) -> None:
        tx = GOLDEN_TX.read_text(encoding="utf-8")
        base = json.loads(GOLDEN_ART.read_text(encoding="utf-8"))

        # 1) 空白 title / 非字符串 summary
        bad_title = copy.deepcopy(base)
        bad_title["title"] = "   "
        with self.assertRaises(GuardError) as ctx1:
            validate_artifact(bad_title, transcript_text=tx)
        self.assertEqual(ctx1.exception.code, "ERR_SCHEMA_VIOLATION")

        bad_sum = copy.deepcopy(base)
        bad_sum["executive_summary"] = [123]
        with self.assertRaises(GuardError) as ctx2:
            validate_artifact(bad_sum, transcript_text=tx)
        self.assertEqual(ctx2.exception.code, "ERR_SCHEMA_VIOLATION")

        # 2) 空负载写随意思路但未包含 ERR_NO_EXTRACTABLE_ITEMS 字面量
        bad_empty = copy.deepcopy(base)
        bad_empty["decisions"] = []
        bad_empty["action_items"] = []
        bad_empty["explicit_empty_reason"] = "这场会只是闲聊"
        with self.assertRaises(GuardError) as ctx3:
            validate_artifact(bad_empty, transcript_text=tx)
        self.assertEqual(ctx3.exception.code, "ERR_NO_EXTRACTABLE_ITEMS")

        # 合法显式空声明应放行
        ok_empty = copy.deepcopy(bad_empty)
        ok_empty["explicit_empty_reason"] = "ERR_NO_EXTRACTABLE_ITEMS: 日常寒暄无结论"
        self.assertEqual(validate_artifact(ok_empty, transcript_text=tx)["status"], "PASS")

    def test_sc_ms_03_reject_non_positive_env_threshold(self) -> None:
        tx = GOLDEN_TX.read_text(encoding="utf-8")
        old_env = os.environ.get("DSH_MEETING_CHUNK_THRESHOLD")
        try:
            for bad_val in ("0", "-5", "abc"):
                os.environ["DSH_MEETING_CHUNK_THRESHOLD"] = bad_val
                with self.assertRaises(GuardError) as ctx:
                    chunk_transcript(tx)
                self.assertEqual(ctx.exception.code, "ERR_SCHEMA_VIOLATION")
        finally:
            if old_env is None:
                os.environ.pop("DSH_MEETING_CHUNK_THRESHOLD", None)
            else:
                os.environ["DSH_MEETING_CHUNK_THRESHOLD"] = old_env

    def test_sc_ms_04_prototype_valid_and_rejects_gate_badge_or_bad_js(self) -> None:
        res = validate_prototype_html()
        self.assertEqual(res["status"], "PASS")

        with fixture_directory() as tmp:
            bad_html = Path(tmp) / "bad.html"
            markers_stub = (
                "function openMeetingSettings(){} function openTemplateModal(){} "
                "function buildCleanOutputs(){} function toggleRecording(){} "
                "function triggerOrbTeamsAlert(){} function openNotePad(){} "
                "function minimizeNotePad(){} function foldNotesIntoMeetingSummary(){} "
                "function completeMeetingGeneration(){} function syncRailRecordBtn(){} "
                "function initNotePadResize(){} const x='snav-templates tab-handnotes note-pad';"
            )
            # 1) 违规暴露 Gate 徽章
            bad_html.write_text(
                f"<html><body><span>Gate 已校验</span></body><script>{markers_stub}</script></html>",
                encoding="utf-8",
            )
            with self.assertRaises(GuardError) as ctx_badge:
                validate_prototype_html(bad_html)
            self.assertEqual(ctx_badge.exception.code, "ERR_SCHEMA_VIOLATION")
            self.assertIn("工程状态标签", ctx_badge.exception.message)

            # 2) JS 语法错误
            bad_html.write_text(
                f"<html><body></body><script>{markers_stub} const broken = (;</script></html>",
                encoding="utf-8",
            )
            with self.assertRaises(GuardError) as ctx_js:
                validate_prototype_html(bad_html)
            self.assertEqual(ctx_js.exception.code, "ERR_SCHEMA_VIOLATION")
            self.assertIn("语法校验失败", ctx_js.exception.message)

    def test_sc_ms_02_user_notes_fusion_and_adversarial(self) -> None:
        tx = GOLDEN_TX.read_text(encoding="utf-8")
        base = json.loads(GOLDEN_ART.read_text(encoding="utf-8"))

        # 正例: user_notes 含手记人名 "陈明" 且允许 evidence_source="user_note" 使用 "会后"
        fused = copy.deepcopy(base)
        fused["user_notes"] = [
            {"id": "un-1", "ts": "会后", "text": "跟进：找陈明拿测试库脱敏数据申请流程"}
        ]
        fused["action_items"].append(
            {
                "task": "找陈明拿测试库脱敏数据申请流程",
                "owner": "陈明",
                "due_date": "待确认",
                "evidence_source": "user_note",
                "evidence_timestamp": "会后",
            }
        )
        self.assertEqual(validate_artifact(fused, transcript_text=tx)["status"], "PASS")

        # 反例 1: 无 user_notes 时伪造 evidence_source="user_note"
        spoof_empty = copy.deepcopy(fused)
        del spoof_empty["user_notes"]
        with self.assertRaises(GuardError) as ctx_spoof:
            validate_artifact(spoof_empty, transcript_text=tx)
        self.assertEqual(ctx_spoof.exception.code, "ERR_MISSING_EVIDENCE")

        # 反例 2: transcript 来源写 "会后"
        bad_tx_ts = copy.deepcopy(fused)
        bad_tx_ts["action_items"][-1]["evidence_source"] = "transcript"
        with self.assertRaises(GuardError) as ctx_tx_ts:
            validate_artifact(bad_tx_ts, transcript_text=tx)
        self.assertEqual(ctx_tx_ts.exception.code, "ERR_MISSING_EVIDENCE")

        # 反例 3: 非法 evidence_source 枚举
        bad_src = copy.deepcopy(fused)
        bad_src["action_items"][-1]["evidence_source"] = "guess"
        with self.assertRaises(GuardError) as ctx_src:
            validate_artifact(bad_src, transcript_text=tx)
        self.assertEqual(ctx_src.exception.code, "ERR_SCHEMA_VIOLATION")

        # 反例 4: 畸形 user_notes（空 text）
        bad_note = copy.deepcopy(fused)
        bad_note["user_notes"][0]["text"] = "   "
        with self.assertRaises(GuardError) as ctx_note:
            validate_artifact(bad_note, transcript_text=tx)
        self.assertEqual(ctx_note.exception.code, "ERR_SCHEMA_VIOLATION")

        # 反例 5: 编造既不在转写也不在手记中的 owner
        bad_owner = copy.deepcopy(fused)
        bad_owner["action_items"][-1]["owner"] = "王五"
        with self.assertRaises(GuardError) as ctx_owner:
            validate_artifact(bad_owner, transcript_text=tx)
        self.assertEqual(ctx_owner.exception.code, "ERR_UNCONFIRMED_FABRICATION")

        # 反例 6: user_note 宽松模糊时间戳字符串 ("会后大概") 必须拒绝
        fuzzy_ts = copy.deepcopy(fused)
        fuzzy_ts["action_items"][-1]["evidence_timestamp"] = "会后大概"
        with self.assertRaises(GuardError) as ctx_fuzzy:
            validate_artifact(fuzzy_ts, transcript_text=tx)
        self.assertEqual(ctx_fuzzy.exception.code, "ERR_MISSING_EVIDENCE")


if __name__ == "__main__":
    unittest.main()
