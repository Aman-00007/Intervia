from fastapi.testclient import TestClient
from intervia.domains.stage_e_reporting.session_store import (
    STORE_FILE,
    record_active_question,
    record_security_alert,
    record_shared_ai_message,
    record_test_run,
)
from intervia.main import app

client = TestClient(app)


def test_multi_question_reporting_and_role_isolated_pdfs():
    sid = "00000000-0000-4000-8000-000000000088"
    record_active_question(sid, "Merge overlapping intervals")
    record_test_run(sid, "Python 3.11", "def merge_intervals(x): return x", 6, 8, "sample", 10.0)
    record_active_question(sid, "Two Sum")
    record_test_run(sid, "C++ 17", "class Solution { public: vector<int> two_sum(vector<int>& n, int t) { return {}; } };", 3, 3, "submit", 42.0)
    record_security_alert(sid, "TAB_SWITCH", "Candidate switched tabs")
    record_shared_ai_message(sid, "CANDIDATE", "What is expected complexity?", "Aim for O(n) using a hash map.")

    r_fin = client.post(f"/v1/reports/{sid}/finalize", json={"duration_formatted": "15:20"})
    assert r_fin.status_code == 200

    r_eval = client.post("/v1/reports/human-evaluation", json={"session_id": sid, "evaluation": "HIRE", "notes": "Private note"})
    assert r_eval.status_code == 200

    # Student report must NEVER expose security_alerts, risk_flags, human_evaluation, or human_notes
    r_stu = client.get(f"/v1/reports/{sid}/student")
    assert r_stu.status_code == 200
    stu_json = r_stu.json()
    assert len(stu_json["questions_attempted"]) == 2
    assert "security_alerts" not in stu_json
    assert "human_evaluation" not in stu_json
    assert "human_notes" not in stu_json

    # Executive report includes full audit trail & private evaluation
    r_exec = client.get(f"/v1/reports/{sid}/executive")
    assert r_exec.status_code == 200
    exec_json = r_exec.json()
    assert len(exec_json["questions_attempted"]) == 2
    assert len(exec_json["security_alerts"]) >= 1
    assert exec_json["human_evaluation"] == "HIRE"
    assert exec_json["human_notes"] == "Private note"

    # Both PDFs render valid PDF bytes
    r_pdf_stu = client.get(f"/v1/reports/{sid}/download-pdf?role=student")
    r_pdf_exec = client.get(f"/v1/reports/{sid}/download-pdf?role=executive")
    assert r_pdf_stu.status_code == 200 and r_pdf_stu.content.startswith(b"%PDF-")
    assert r_pdf_exec.status_code == 200 and r_pdf_exec.content.startswith(b"%PDF-")
    assert r_pdf_stu.content != r_pdf_exec.content
