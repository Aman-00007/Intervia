"""Persistent session activity store and real report compiler for Stage E."""

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List

import httpx

from intervia.core.config import get_settings

settings = get_settings()
STORE_FILE = Path(__file__).resolve().parents[4] / ".session_reports.json"


def _load_all() -> Dict[str, Dict[str, Any]]:
    if not STORE_FILE.exists():
        return {}
    try:
        data = json.loads(STORE_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_all(data: Dict[str, Dict[str, Any]]) -> None:
    STORE_FILE.write_text(json.dumps(data, indent=2), encoding="utf-8")


def _default_session(session_id: str) -> Dict[str, Any]:
    return {
        "session_id": session_id,
        "question_title": "Merge overlapping intervals",
        "language": "Python 3.11",
        "latest_code": "",
        "duration_formatted": "00:00",
        "questions_attempted": [],
        "test_runs": [],
        "passed_count": 0,
        "total_count": 0,
        "security_alerts": [],
        "shared_ai_messages": [],
        "human_evaluation": None,
        "human_notes": "",
        "ai_assessment": None,
        "ended_at": None,
    }


def get_session_record(session_id: str) -> Dict[str, Any]:
    all_data = _load_all()
    return all_data.get(session_id, _default_session(session_id))


def update_session_record(session_id: str, updater) -> Dict[str, Any]:
    all_data = _load_all()
    rec = all_data.get(session_id, _default_session(session_id))
    updater(rec)
    all_data[session_id] = rec
    _save_all(all_data)
    return rec


def _upsert_question_entry(rec: Dict[str, Any], title: str) -> Dict[str, Any]:
    clean_title = title.replace("Title:", "").strip() or "Coding Question"
    q_list: List[Dict[str, Any]] = rec.setdefault("questions_attempted", [])
    existing = next((q for q in q_list if q.get("title") == clean_title), None)
    if existing is None:
        existing = {
            "title": clean_title,
            "language": rec.get("language", "Python 3.11"),
            "latest_code": "",
            "passed_count": 0,
            "total_count": 0,
            "runs_count": 0,
        }
        q_list.append(existing)
    return existing


def record_test_run(
    session_id: str,
    language: str,
    code: str,
    passed_count: int,
    total_count: int,
    mode: str,
    execution_time_ms: float,
) -> None:
    def _upd(rec: Dict[str, Any]) -> None:
        rec["language"] = language
        rec["latest_code"] = code
        rec["passed_count"] = passed_count
        rec["total_count"] = total_count
        q_entry = _upsert_question_entry(rec, rec.get("question_title", "Coding Question"))
        q_entry["language"] = language
        q_entry["latest_code"] = code
        q_entry["passed_count"] = passed_count
        q_entry["total_count"] = total_count
        q_entry["runs_count"] = q_entry.get("runs_count", 0) + 1
        rec["test_runs"].append({
            "run_number": len(rec["test_runs"]) + 1,
            "question_title": q_entry["title"],
            "mode": mode,
            "passed_count": passed_count,
            "total_count": total_count,
            "execution_time_ms": execution_time_ms,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        })
        rec["test_runs"] = rec["test_runs"][-25:]

    update_session_record(session_id, _upd)


def record_security_alert(session_id: str, event_type: str, detail: str, timestamp: str = "") -> None:
    def _upd(rec: Dict[str, Any]) -> None:
        rec["security_alerts"].append({
            "event_type": event_type,
            "detail": detail,
            "timestamp": timestamp or datetime.now(timezone.utc).isoformat(),
        })
        rec["security_alerts"] = rec["security_alerts"][-50:]

    update_session_record(session_id, _upd)


def record_shared_ai_message(session_id: str, sender: str, prompt: str, response: str) -> None:
    def _upd(rec: Dict[str, Any]) -> None:
        rec["shared_ai_messages"].append({
            "sender": sender,
            "prompt": prompt,
            "response": response,
            "timestamp": datetime.now(timezone.utc).isoformat(),
        })
        rec["shared_ai_messages"] = rec["shared_ai_messages"][-30:]

    update_session_record(session_id, _upd)


def record_active_question(session_id: str, title: str) -> None:
    def _upd(rec: Dict[str, Any]) -> None:
        clean_title = title.replace("Title:", "").strip() or "Coding Question"
        rec["question_title"] = clean_title
        _upsert_question_entry(rec, clean_title)

    update_session_record(session_id, _upd)


def record_human_evaluation(session_id: str, evaluation: str, notes: str) -> Dict[str, Any]:
    def _upd(rec: Dict[str, Any]) -> None:
        rec["human_evaluation"] = evaluation
        rec["human_notes"] = notes

    return update_session_record(session_id, _upd)


async def compile_session_report(session_id: str, overrides: Dict[str, Any] | None = None) -> Dict[str, Any]:
    """Finalizes a session record and generates a real Nemotron AI assessment from interview evidence."""
    def _apply_overrides(rec: Dict[str, Any]) -> None:
        if overrides:
            if overrides.get("question_title"):
                rec["question_title"] = overrides["question_title"]
            if overrides.get("language"):
                rec["language"] = overrides["language"]
            if overrides.get("duration_formatted"):
                rec["duration_formatted"] = overrides["duration_formatted"]
            if overrides.get("latest_code"):
                rec["latest_code"] = overrides["latest_code"]
            if overrides.get("passed_count") is not None:
                rec["passed_count"] = overrides["passed_count"]
            if overrides.get("total_count") is not None:
                rec["total_count"] = overrides["total_count"]
            q_entry = _upsert_question_entry(rec, rec.get("question_title", "Coding Question"))
            q_entry["language"] = rec.get("language", q_entry["language"])
            if rec.get("latest_code"):
                q_entry["latest_code"] = rec["latest_code"]
            if overrides.get("passed_count") is not None:
                q_entry["passed_count"] = overrides["passed_count"]
            if overrides.get("total_count") is not None:
                q_entry["total_count"] = overrides["total_count"]
        rec["ended_at"] = datetime.now(timezone.utc).isoformat()

    rec = update_session_record(session_id, _apply_overrides)

    passed = rec.get("passed_count", 0)
    total = rec.get("total_count", 0)
    alerts: List[Dict[str, Any]] = rec.get("security_alerts", [])
    ai_msgs: List[Dict[str, Any]] = rec.get("shared_ai_messages", [])
    runs: List[Dict[str, Any]] = rec.get("test_runs", [])

    # Deterministic baseline derived from real telemetry
    ratio = (passed / total) if total > 0 else 0.0
    score_num = round(ratio * 9.0 + (1.0 if len(alerts) == 0 and total > 0 else 0.0), 1)
    default_rec = "HIRE" if ratio >= 0.85 and len(alerts) <= 2 else ("MAYBE" if ratio >= 0.5 else "NO HIRE")

    fallback_assessment = {
        "composite_score": f"{score_num}/10",
        "hiring_recommendation": rec.get("human_evaluation") or default_rec,
        "transcript_summary": (
            f"Candidate worked on '{rec['question_title']}' in {rec['language']} for {rec['duration_formatted']}. "
            f"Executed {len(runs)} test run(s) with final score {passed}/{total}. "
            f"Recorded {len(alerts)} proctor security alert(s) and {len(ai_msgs)} Shared AI interaction(s)."
        ),
        "strengths": [
            f"Completed {passed}/{total} test cases in {rec['language']}" if total > 0 else "Participated in live technical discussion",
            "Maintained clean proctor integrity" if len(alerts) == 0 else f"Completed session with {len(alerts)} proctor alert(s) logged",
        ],
        "weaknesses": [
            f"{total - passed} test case(s) remaining" if total > passed else "No failing test cases on final run",
        ],
        "risk_flags": [f"{a['event_type']}: {a['detail']}" for a in alerts[:5]] or ["None"],
    }

    # Try real Nemotron evaluation if API key is configured
    if settings.NEBIUS_API_KEY:
        try:
            prompt = (
                "Summarize this completed technical interview into strict JSON with keys: "
                "composite_score (e.g. '8.5/10'), hiring_recommendation ('HIRE'|'MAYBE'|'NO HIRE'), "
                "transcript_summary (2-3 concise sentences, NO PII), strengths (list of 2-3 strings), "
                "weaknesses (list of 1-2 strings).\n\n"
                f"Question: {rec['question_title']}\n"
                f"Language: {rec['language']}\n"
                f"Duration: {rec['duration_formatted']}\n"
                f"Final Test Score: {passed}/{total} across {len(runs)} run(s)\n"
                f"Proctor Alerts: {len(alerts)}\n"
                f"Shared AI Questions Asked: {len(ai_msgs)}\n"
                f"Code:\n```\n{(rec.get('latest_code') or '')[:2000]}\n```"
            )
            url = f"{settings.NEBIUS_BASE_URL.rstrip('/')}/chat/completions"
            headers = {"Authorization": f"Bearer {settings.NEBIUS_API_KEY}", "Content-Type": "application/json"}
            body = {
                "model": settings.NEMOTRON_SUPER_MODEL,
                "messages": [
                    {"role": "system", "content": "Return ONLY valid JSON. Never include personal names, emails, or PII."},
                    {"role": "user", "content": prompt},
                ],
                "temperature": 0.2,
                "max_tokens": 500,
            }
            async with httpx.AsyncClient(timeout=20.0) as client:
                resp = await client.post(url, headers=headers, json=body)
            if resp.status_code == 200:
                txt = resp.json()["choices"][0]["message"]["content"].strip()
                txt = txt.removeprefix("```json").removeprefix("```").removesuffix("```").strip()
                parsed = json.loads(txt)
                fallback_assessment.update({k: v for k, v in parsed.items() if v})
                fallback_assessment["risk_flags"] = [f"{a['event_type']}: {a['detail']}" for a in alerts[:5]] or ["None"]
        except Exception:
            pass

    def _save_ai(r: Dict[str, Any]) -> None:
        r["ai_assessment"] = fallback_assessment

    return update_session_record(session_id, _save_ai)
