#!/usr/bin/env python3
"""
DSH Meeting Workspace 确定性校验与切片引擎 (0 第三方依赖，跨平台 Mac/Windows 通用)
SSOT 依赖: contracts/meeting-rules.json, contracts/meeting-artifact.schema.json
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple


ROOT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_RULES_PATH = ROOT_DIR / "contracts" / "meeting-rules.json"
DEFAULT_SCHEMA_PATH = ROOT_DIR / "contracts" / "meeting-artifact.schema.json"
DEFAULT_GLOSSARY_PATH = ROOT_DIR / "contracts" / "glossary.txt"
DEFAULT_SKILLS_DIR = ROOT_DIR / ".dsh" / "skills"
DEFAULT_PROTOTYPE_PATH = ROOT_DIR / "docs" / "dsh-windows-flow.html"

REQUIRED_MEETING_SKILLS = {
    "meeting-workspace",
    "meeting-minutes",
    "meeting-requirements-review",
    "meeting-client-discovery",
    "meeting-project-sync",
    "meeting-tech-design",
}

TIMESTAMP_RE = re.compile(r"\b\d{1,2}:\d{2}\b")
STAMP = r"(?:[0-9]{1,2}:)?[0-9]{1,2}:[0-5][0-9]"
USER_NOTE_TS_RE = re.compile(rf"^(?:{STAMP}(?:-{STAMP})?|会前|会后)$")

def _stamp_seconds(stamp: str) -> int:
    total = 0
    for part in stamp.split(":"):
        total = total * 60 + int(part)
    return total
MEANINGFUL_TEXT_RE = re.compile(r"[A-Za-z0-9\u4e00-\u9fff]")


class GuardError(Exception):
    """Fail-Closed 业务校验异常，携带 SSOT 标准错误码。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"[{code}] {message}")
        self.code = code
        self.message = message


def load_rules(rules_path: Path = DEFAULT_RULES_PATH) -> Dict[str, Any]:
    with rules_path.open("r", encoding="utf-8") as f:
        return json.load(f)


def load_schema(schema_path: Path = DEFAULT_SCHEMA_PATH) -> Dict[str, Any]:
    with schema_path.open("r", encoding="utf-8") as f:
        return json.load(f)


def _parse_frontmatter(md_text: str) -> Dict[str, str]:
    lines = md_text.splitlines()
    if len(lines) < 3 or lines[0].strip() != "---":
        raise GuardError("ERR_SSOT_DRIFT", "SKILL.md 缺少合法的 YAML Frontmatter 起始标记 ---")
    end_idx = None
    for i in range(1, len(lines)):
        if lines[i].strip() == "---":
            end_idx = i
            break
    if end_idx is None:
        raise GuardError("ERR_SSOT_DRIFT", "SKILL.md 缺少 YAML Frontmatter 结束标记 ---")

    meta: Dict[str, str] = {}
    for line in lines[1:end_idx]:
        if ":" in line and not line.startswith(" ") and not line.startswith("\t"):
            key, val = line.split(":", 1)
            meta[key.strip()] = val.strip().strip('"').strip("'")
    return meta


def validate_skills(
    skills_dir: Path = DEFAULT_SKILLS_DIR,
    rules_path: Path = DEFAULT_RULES_PATH,
) -> Dict[str, Any]:
    rules_data = load_rules(rules_path)
    registered_rule_ids = set(rules_data.get("rules", {}).keys())
    found_skills: List[str] = []

    if not skills_dir.exists():
        raise GuardError("ERR_SSOT_DRIFT", f"Skills 目录不存在: {skills_dir}")

    for skill_path in sorted(skills_dir.glob("meeting-*")):
        if not skill_path.is_dir():
            continue
        skill_md = skill_path / "SKILL.md"
        if not skill_md.exists():
            raise GuardError("ERR_SSOT_DRIFT", f"Skill 目录缺少 SKILL.md: {skill_path.name}")

        content = skill_md.read_text(encoding="utf-8")
        meta = _parse_frontmatter(content)
        name = meta.get("name", "")
        desc = meta.get("description", "")

        if not name or not desc:
            raise GuardError("ERR_SSOT_DRIFT", f"{skill_path.name}/SKILL.md 缺少 name 或 description")
        if name != skill_path.name:
            raise GuardError(
                "ERR_SSOT_DRIFT",
                f"{skill_path.name}/SKILL.md 中 name='{name}' 与目录名不一致",
            )

        referenced_ids = set(re.findall(r"\bR-FACT-\d+\b", content))
        unknown_ids = referenced_ids - registered_rule_ids
        if unknown_ids:
            raise GuardError(
                "ERR_SSOT_DRIFT",
                f"{skill_path.name}/SKILL.md 引用了未注册的 SSOT 规则 ID: {sorted(unknown_ids)}",
            )
        if not registered_rule_ids.issubset(referenced_ids):
            missing = registered_rule_ids - referenced_ids
            raise GuardError(
                "ERR_SSOT_DRIFT",
                f"{skill_path.name}/SKILL.md 未完整声明 SSOT 规则引用，缺失: {sorted(missing)}",
            )

        found_skills.append(name)

    missing_skills = REQUIRED_MEETING_SKILLS - set(found_skills)
    if missing_skills:
        raise GuardError("ERR_SSOT_DRIFT", f"缺少必需的会议 Skill: {sorted(missing_skills)}")

    return {"status": "PASS", "validated_skills": sorted(found_skills)}


def parse_glossary(glossary_path: Path = DEFAULT_GLOSSARY_PATH) -> List[Tuple[str, List[str]]]:
    if not glossary_path.exists():
        raise GuardError("ERR_INVALID_GLOSSARY", f"术语表文件不存在: {glossary_path}")

    entries: List[Tuple[str, List[str]]] = []
    lines = glossary_path.read_text(encoding="utf-8").splitlines()
    for line_no, raw_line in enumerate(lines, start=1):
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if stripped.count("=>") != 1:
            raise GuardError(
                "ERR_INVALID_GLOSSARY",
                f"第 {line_no} 行格式错误（必须包含且仅包含一个 '=>'）: {raw_line}",
            )
        canonical, aliases_raw = stripped.split("=>", 1)
        canonical = canonical.strip()
        aliases = [a.strip() for a in aliases_raw.split(",") if a.strip()]
        if not canonical or not aliases:
            raise GuardError(
                "ERR_INVALID_GLOSSARY",
                f"第 {line_no} 行规范词或别名为空: {raw_line}",
            )
        entries.append((canonical, aliases))
    return entries


def normalize_with_glossary(text: str, entries: List[Tuple[str, List[str]]]) -> str:
    """仅返回规范化后的新文本副本，绝不修改任何源文件。"""
    normalized = text
    for canonical, aliases in entries:
        for alias in sorted(aliases, key=len, reverse=True):
            # 对纯 ASCII 字母数字别名使用词边界，避免局部子串误伤
            if re.fullmatch(r"[A-Za-z0-9_.\- ]+", alias):
                pattern = re.compile(rf"(?<![A-Za-z0-9_]){re.escape(alias)}(?![A-Za-z0-9_])", re.IGNORECASE)
            else:
                pattern = re.compile(re.escape(alias))
            normalized = pattern.sub(canonical, normalized)
    return normalized


def validate_transcript(text: str) -> str:
    if not text or not text.strip():
        raise GuardError("ERR_EMPTY_TRANSCRIPT", "转写输入为空或仅包含空白字符")
    if not MEANINGFUL_TEXT_RE.search(text):
        raise GuardError("ERR_INVALID_TRANSCRIPT", "转写输入仅包含标点或无有效文字内容")
    return text


def resolve_chunk_threshold(
    cli_threshold: Optional[int] = None,
    rules_path: Path = DEFAULT_RULES_PATH,
) -> int:
    if cli_threshold is not None:
        if cli_threshold <= 0:
            raise GuardError("ERR_SCHEMA_VIOLATION", "阈值必须为正整数")
        return cli_threshold
    env_val = os.environ.get("DSH_MEETING_CHUNK_THRESHOLD")
    if env_val is not None:
        try:
            parsed = int(env_val)
        except ValueError as exc:
            raise GuardError("ERR_SCHEMA_VIOLATION", f"无效的环境变量阈值: {env_val}") from exc
        if parsed <= 0:
            raise GuardError("ERR_SCHEMA_VIOLATION", f"环境变量阈值必须为正整数: {env_val}")
        return parsed
    rules = load_rules(rules_path)
    return int(rules.get("progressive_char_threshold", 12000))


def chunk_transcript(
    text: str,
    threshold: Optional[int] = None,
    chunk_size: Optional[int] = None,
    rules_path: Path = DEFAULT_RULES_PATH,
) -> Dict[str, Any]:
    validate_transcript(text)
    effective_threshold = resolve_chunk_threshold(threshold, rules_path)
    rules = load_rules(rules_path)
    effective_chunk_size = chunk_size or min(int(rules.get("chunk_size_chars", 4000)), effective_threshold)
    if effective_chunk_size <= 0:
        effective_chunk_size = effective_threshold

    total_chars = len(text)
    if total_chars <= effective_threshold:
        timestamps = TIMESTAMP_RE.findall(text)
        return {
            "mode": "direct",
            "total_chars": total_chars,
            "threshold": effective_threshold,
            "chunks": [
                {
                    "chunk_id": "chunk-001",
                    "start_offset": 0,
                    "end_offset": total_chars,
                    "char_count": total_chars,
                    "time_range": f"{timestamps[0]}..{timestamps[-1]}" if timestamps else "N/A",
                    "preview": text[:80].replace("\n", " "),
                }
            ],
        }

    chunks: List[Dict[str, Any]] = []
    start = 0
    idx = 1
    while start < total_chars:
        end = min(start + effective_chunk_size, total_chars)
        # 尽量在换行处对齐切片边界，避免截断发言行
        if end < total_chars:
            newline_pos = text.rfind("\n", start, end)
            if newline_pos > start + effective_chunk_size // 2:
                end = newline_pos + 1
        segment = text[start:end]
        timestamps = TIMESTAMP_RE.findall(segment)
        chunks.append(
            {
                "chunk_id": f"chunk-{idx:03d}",
                "start_offset": start,
                "end_offset": end,
                "char_count": len(segment),
                "time_range": f"{timestamps[0]}..{timestamps[-1]}" if timestamps else "N/A",
                "preview": segment[:80].replace("\n", " "),
            }
        )
        start = end
        idx += 1

    return {
        "mode": "progressive_indexed",
        "total_chars": total_chars,
        "threshold": effective_threshold,
        "chunks": chunks,
    }


def _require_non_empty_str(val: Any, field_name: str, code: str = "ERR_SCHEMA_VIOLATION") -> str:
    if not isinstance(val, str) or not val.strip():
        raise GuardError(code, f"字段 {field_name} 必须为非空字符串")
    return val.strip()


def _validate_evidence(
    item: Dict[str, Any], idx: int, kind: str, has_user_notes: bool, anchors: Optional[Set[int]]
) -> None:
    raw_source = item.get("evidence_source")
    if raw_source is None:
        source = "transcript"
    elif raw_source not in {"transcript", "user_note"}:
        raise GuardError("ERR_SCHEMA_VIOLATION", f"{kind}[{idx}].evidence_source 必须为 'transcript' 或 'user_note'")
    else:
        source = raw_source

    if source == "user_note" and not has_user_notes:
        raise GuardError(
            "ERR_MISSING_EVIDENCE",
            f"{kind}[{idx}] 声明 evidence_source='user_note' 但产物缺少有效 user_notes (R-FACT-05)",
        )

    ts = _require_non_empty_str(item.get("evidence_timestamp"), f"{kind}[{idx}].evidence_timestamp", "ERR_MISSING_EVIDENCE")
    if source == "user_note":
        if not USER_NOTE_TS_RE.fullmatch(ts):
            raise GuardError(
                "ERR_MISSING_EVIDENCE",
                f"{kind}[{idx}] 的手记时间戳仅允许 MM:SS、MM:SS-MM:SS、'会前' 或 '会后' (R-FACT-03/05)",
            )
    elif not re.fullmatch(rf"{STAMP}(?:-{STAMP})?", ts):
        raise GuardError("ERR_MISSING_EVIDENCE", f"{kind}[{idx}] 缺少有效时间戳证据 (R-FACT-03)")
    elif anchors is not None:
        times = [_stamp_seconds(stamp) for stamp in ts.split("-")]
        if not set(times).issubset(anchors) or times[0] > times[-1]:
            raise GuardError("ERR_MISSING_EVIDENCE", f"{kind}[{idx}] 时间戳无法在原文定位: {ts} (R-FACT-03)")


def validate_artifact(
    artifact: Dict[str, Any],
    transcript_text: Optional[str] = None,
    rules_path: Path = DEFAULT_RULES_PATH,
    schema_path: Path = DEFAULT_SCHEMA_PATH,
) -> Dict[str, Any]:
    rules = load_rules(rules_path)
    schema = load_schema(schema_path)
    required_fields = schema.get("required", [])
    supported_scenes = set(rules.get("supported_scenes", []))
    builtin_scenes = supported_scenes - {"custom"}
    registered_rule_ids = set(rules.get("rules", {}).keys())

    for field in required_fields:
        if field not in artifact:
            raise GuardError("ERR_SCHEMA_VIOLATION", f"产物缺少必填字段: {field}")

    _require_non_empty_str(artifact["meeting_id"], "meeting_id")
    _require_non_empty_str(artifact["title"], "title")
    _require_non_empty_str(artifact["date"], "date")

    if artifact["scene_type"] not in supported_scenes:
        raise GuardError("ERR_SCHEMA_VIOLATION", f"不支持的 scene_type: {artifact['scene_type']}")

    if "secondary_scenes" in artifact:
        sec_scenes = artifact["secondary_scenes"]
        if not isinstance(sec_scenes, list):
            raise GuardError("ERR_SCHEMA_VIOLATION", "secondary_scenes 必须为列表")
        for idx, sc in enumerate(sec_scenes):
            if not isinstance(sc, str) or sc not in builtin_scenes:
                raise GuardError("ERR_SCHEMA_VIOLATION", f"secondary_scenes[{idx}] 非法或不允许 custom: {sc}")

    for opt_str in ("template_id", "template_name"):
        if opt_str in artifact:
            _require_non_empty_str(artifact[opt_str], opt_str)

    if "template_source" in artifact:
        if artifact["template_source"] not in {"auto", "manual"}:
            raise GuardError("ERR_SCHEMA_VIOLATION", f"template_source 必须为 'auto' 或 'manual': {artifact['template_source']}")

    allowed_mapped_owners: Set[str] = set()
    if "user_speaker_map" in artifact:
        speaker_map = artifact["user_speaker_map"]
        if not isinstance(speaker_map, dict):
            raise GuardError("ERR_SCHEMA_VIOLATION", "user_speaker_map 必须为对象映射")
        for raw_k, raw_v in speaker_map.items():
            k = _require_non_empty_str(raw_k, "user_speaker_map.<key>")
            v = _require_non_empty_str(raw_v, f"user_speaker_map[{k}]")
            if transcript_text and k not in transcript_text:
                raise GuardError(
                    "ERR_UNCONFIRMED_FABRICATION",
                    f"user_speaker_map 键 '{k}' 未在转写原文中出现，禁止绕过 R-FACT-04",
                )
            allowed_mapped_owners.add(v)

    exec_summary = artifact.get("executive_summary", [])
    if not isinstance(exec_summary, list) or not (1 <= len(exec_summary) <= 5):
        raise GuardError("ERR_SCHEMA_VIOLATION", "executive_summary 必须为 1~5 条非空列表")
    for idx, line in enumerate(exec_summary):
        _require_non_empty_str(line, f"executive_summary[{idx}]")

    refs = artifact.get("ssot_rule_refs", [])
    if not isinstance(refs, list):
        raise GuardError("ERR_SCHEMA_VIOLATION", "ssot_rule_refs 必须为列表")
    ref_set = set(refs)
    if not registered_rule_ids.issubset(ref_set):
        missing_refs = registered_rule_ids - ref_set
        raise GuardError("ERR_SSOT_DRIFT", f"产物缺失 SSOT 规则声明: {sorted(missing_refs)}")

    decisions = artifact.get("decisions", [])
    action_items = artifact.get("action_items", [])
    open_questions = artifact.get("open_questions", [])
    if not isinstance(decisions, list) or not isinstance(action_items, list) or not isinstance(open_questions, list):
        raise GuardError("ERR_SCHEMA_VIOLATION", "decisions/action_items/open_questions 必须为列表")

    raw_empty_reason = artifact.get("explicit_empty_reason")
    explicit_empty_reason = raw_empty_reason.strip() if isinstance(raw_empty_reason, str) else ""

    # 防空负载 (Vacuous Pass) 拦截：必须显式包含错误码字面量
    if len(decisions) == 0 and len(action_items) == 0:
        if not explicit_empty_reason or "ERR_NO_EXTRACTABLE_ITEMS" not in explicit_empty_reason:
            raise GuardError(
                "ERR_NO_EXTRACTABLE_ITEMS",
                "decisions 与 action_items 同时为空且未在 explicit_empty_reason 中显式声明 ERR_NO_EXTRACTABLE_ITEMS",
            )

    user_notes_texts: List[str] = []
    if "user_notes" in artifact:
        raw_notes = artifact["user_notes"]
        if not isinstance(raw_notes, list):
            raise GuardError("ERR_SCHEMA_VIOLATION", "user_notes 必须为列表")
        for idx, note in enumerate(raw_notes):
            if not isinstance(note, dict):
                raise GuardError("ERR_SCHEMA_VIOLATION", f"user_notes[{idx}] 必须为对象")
            _require_non_empty_str(note.get("id"), f"user_notes[{idx}].id")
            _require_non_empty_str(note.get("ts"), f"user_notes[{idx}].ts")
            note_text = _require_non_empty_str(note.get("text"), f"user_notes[{idx}].text")
            if "line_id" in note and note["line_id"] is not None:
                _require_non_empty_str(note["line_id"], f"user_notes[{idx}].line_id")
            user_notes_texts.append(note_text)
    combined_user_notes_text = "\n".join(user_notes_texts)
    has_user_notes = bool(user_notes_texts)
    # Only line-start markers count, not clock times mentioned in dialogue.
    anchors = None if transcript_text is None else {
        _stamp_seconds(stamp)
        for pair in re.findall(rf"(?m)^[ \t]*(?:\[({STAMP})\]|({STAMP})(?=[ \t]))", transcript_text) for stamp in pair if stamp
    }

    for idx, dec in enumerate(decisions):
        if not isinstance(dec, dict):
            raise GuardError("ERR_SCHEMA_VIOLATION", f"decisions[{idx}] 必须为对象")
        _require_non_empty_str(dec.get("statement"), f"decisions[{idx}].statement")
        if dec.get("status") != "已确认":
            raise GuardError("ERR_SCHEMA_VIOLATION", f"decisions[{idx}].status 必须为 '已确认' (R-FACT-01)")
        _validate_evidence(dec, idx, "decisions", has_user_notes, anchors)

    for idx, item in enumerate(action_items):
        if not isinstance(item, dict):
            raise GuardError("ERR_SCHEMA_VIOLATION", f"action_items[{idx}] 必须为对象")
        _require_non_empty_str(item.get("task"), f"action_items[{idx}].task")
        raw_owner = item.get("owner")
        raw_due = item.get("due_date")
        if not isinstance(raw_owner, str) or not raw_owner.strip() or not isinstance(raw_due, str) or not raw_due.strip():
            raise GuardError(
                "ERR_UNCONFIRMED_FABRICATION",
                f"action_items[{idx}] 的 owner/due_date 不能为空，未明确必须标为 '待确认' (R-FACT-02)",
            )
        owner = raw_owner.strip()
        _validate_evidence(item, idx, "action_items", has_user_notes, anchors)
        if transcript_text and owner != "待确认":
            if owner not in transcript_text and owner not in allowed_mapped_owners and owner not in combined_user_notes_text:
                raise GuardError(
                    "ERR_UNCONFIRMED_FABRICATION",
                    f"action_items[{idx}].owner='{owner}' 未在转写原文、user_speaker_map 或 user_notes 中出现，疑似编造 (R-FACT-02/04/05)",
                )

    for idx, q in enumerate(open_questions):
        if not isinstance(q, dict):
            raise GuardError("ERR_SCHEMA_VIOLATION", f"open_questions[{idx}] 必须为对象")
        _require_non_empty_str(q.get("question"), f"open_questions[{idx}].question")
        if not isinstance(q.get("context"), str):
            raise GuardError("ERR_SCHEMA_VIOLATION", f"open_questions[{idx}].context 必须为字符串")

    return {"status": "PASS", "meeting_id": artifact["meeting_id"], "scene_type": artifact["scene_type"]}


def validate_prototype_html(html_path: Path = DEFAULT_PROTOTYPE_PATH) -> Dict[str, Any]:
    """SC-MS-04: 校验 Figma 极简原型 JS 语法、核心交互与端侧无 Gate 标签解耦。"""
    if not html_path.exists():
        raise GuardError("ERR_SCHEMA_VIOLATION", f"原型文件不存在: {html_path}")
    html_text = html_path.read_text(encoding="utf-8")

    forbidden_ui_markers = ["Gate 已校验", "Gate已校验"]
    for marker in forbidden_ui_markers:
        if marker in html_text:
            raise GuardError("ERR_SCHEMA_VIOLATION", f"端侧原型违规暴露工程状态标签: {marker}")

    required_markers = [
        "openMeetingSettings",
        "openTemplateModal",
        "buildCleanOutputs",
        "toggleRecording",
        "triggerOrbTeamsAlert",
        "snav-templates",
        "openNotePad",
        "minimizeNotePad",
        "foldNotesIntoMeetingSummary",
        "completeMeetingGeneration",
        "syncRailRecordBtn",
        "initNotePadResize",
        "tab-handnotes",
        "note-pad",
    ]
    missing = [m for m in required_markers if m not in html_text]
    if missing:
        raise GuardError("ERR_SCHEMA_VIOLATION", f"原型缺失核心交互元素或函数: {missing}")

    script_match = re.search(r"<script>([\s\S]*?)</script>", html_text)
    if not script_match:
        raise GuardError("ERR_SCHEMA_VIOLATION", "原型缺少内联 <script> 代码块")

    js_code = script_match.group(1)
    proc = subprocess.run(
        ["node", "-e", "const fs=require('fs'); new Function(fs.readFileSync(0,'utf8'));"],
        input=js_code,
        encoding="utf-8",
        timeout=15,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        raise GuardError("ERR_SCHEMA_VIOLATION", f"原型内联 JS 语法校验失败: {proc.stderr.strip()}")

    return {"status": "PASS", "prototype": html_path.name, "js_bytes": len(js_code)}


def main() -> int:
    parser = argparse.ArgumentParser(description="DSH Meeting Workspace Guard CLI")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("validate-skills", help="校验 .dsh/skills/ 下的会议 Skills")

    p_glossary = sub.add_parser("validate-glossary", help="校验术语表语法")
    p_glossary.add_argument("--glossary", type=Path, default=DEFAULT_GLOSSARY_PATH)

    p_chunk = sub.add_parser("chunk", help="执行脏输入校验与渐进式切片")
    p_chunk.add_argument("--input", type=Path, required=True)
    p_chunk.add_argument("--threshold", type=int, default=None)

    p_art = sub.add_parser("validate-artifact", help="校验结构化会议产物")
    p_art.add_argument("--artifact", type=Path, required=True)
    p_art.add_argument("--transcript", type=Path, default=None)

    args = parser.parse_args()
    try:
        if args.cmd == "validate-skills":
            res = validate_skills()
        elif args.cmd == "validate-glossary":
            entries = parse_glossary(args.glossary)
            res = {"status": "PASS", "entries": len(entries)}
        elif args.cmd == "chunk":
            raw = args.input.read_text(encoding="utf-8")
            res = chunk_transcript(raw, threshold=args.threshold)
        elif args.cmd == "validate-artifact":
            art = json.loads(args.artifact.read_text(encoding="utf-8"))
            tx = args.transcript.read_text(encoding="utf-8") if args.transcript else None
            res = validate_artifact(art, transcript_text=tx)
        else:
            raise GuardError("ERR_SCHEMA_VIOLATION", f"未知命令: {args.cmd}")
        print(json.dumps(res, ensure_ascii=False, indent=2))
        return 0
    except GuardError as err:
        print(json.dumps({"status": "FAIL", "code": err.code, "message": err.message}, ensure_ascii=False, indent=2), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
