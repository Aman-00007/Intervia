import io
from fastapi.testclient import TestClient
from intervia.main import app

client = TestClient(app)


def test_question_bank_crud_and_1000_case_submit():
    r_list = client.get("/v1/workspace/questions")
    assert r_list.status_code == 200
    assert len(r_list.json()["questions"]) >= 1

    bulk_tests = [{"id": i + 1, "name": f"case {i + 1}", "input": i, "expected": i * 2} for i in range(1000)]
    r_save = client.post(
        "/v1/workspace/questions",
        json={
            "title": "Double Value (Pytest)",
            "description": "Return x * 2",
            "examples": ["2 -> 4"],
            "function_name": "dbl",
            "starter_python": "def dbl(x):\n    pass\n",
            "starter_js": "function dbl(x) { return null; }",
            "source": "custom",
            "test_cases": bulk_tests,
        },
    )
    assert r_save.status_code == 200
    qid = r_save.json()["question"]["id"]

    try:
        r_sample = client.post(
            "/v1/workspace/run-tests",
            json={
                "session_id": "00000000-0000-4000-8000-000000000000",
                "language": "python",
                "source_code": "def dbl(x):\n    return x * 2",
                "question_id": qid,
                "mode": "sample",
            },
        )
        assert r_sample.status_code == 200
        assert r_sample.json()["total_count"] == 3
        assert r_sample.json()["total_available"] == 1000

        r_submit = client.post(
            "/v1/workspace/run-tests",
            json={
                "session_id": "00000000-0000-4000-8000-000000000000",
                "language": "python",
                "source_code": "def dbl(x):\n    return x * 2",
                "question_id": qid,
                "mode": "submit",
            },
        )
        assert r_submit.status_code == 200
        assert r_submit.json()["passed_count"] == 1000
        assert r_submit.json()["total_count"] == 1000
    finally:
        r_del = client.delete(f"/v1/workspace/questions/{qid}")
        assert r_del.status_code == 200


def test_parse_txt_problem_file():
    txt = b"Valid Palindrome\nGiven a string s, return true if it is a palindrome.\nExample 1:\nInput: s = \"aba\"\nOutput: true"
    res = client.post("/v1/workspace/questions/parse-pdf", files={"file": ("pal.txt", io.BytesIO(txt), "text/plain")})
    assert res.status_code == 200
    q = res.json()["question"]
    assert q["source"] == "txt"
    assert q["title"]
