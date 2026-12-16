"""Question bank storage and auto-extraction from PDFs and coding platform URLs."""

import json
import re
import uuid
from pathlib import Path
from typing import Any, Dict, List

import fitz  # PyMuPDF
import httpx

from intervia.core.config import get_settings

settings = get_settings()

BANK_FILE = Path(__file__).resolve().parents[4] / ".question_bank.json"

DEFAULT_MERGE_INTERVALS: Dict[str, Any] = {
    "id": "default-merge-intervals",
    "title": "Merge overlapping intervals",
    "description": "Merge closed intervals, including touching endpoints. Return a new list sorted by start without mutating the input.",
    "examples": [
        "[[1,3],[2,6],[8,10]] -> [[1,6],[8,10]]",
        "[[1,3],[3,5]] -> [[1,5]]",
    ],
    "function_name": "merge_intervals",
    "starter_python": (
        "def merge_intervals(intervals: list[list[int]]) -> list[list[int]]:\n"
        "    # Write your solution here\n"
        "    pass\n"
    ),
    "starter_js": (
        "function merge_intervals(intervals) {\n"
        "  // Write your solution here\n"
        "  return [];\n"
        "}\n"
    ),
    "source": "built-in",
    "source_url": "",
    "test_cases": [
        {"id": 1, "name": "empty", "input": [], "expected": [], "note": "Empty list handled gracefully without mutation"},
        {"id": 2, "name": "single", "input": [[1, 4]], "expected": [[1, 4]], "note": "Single interval preserved as new list"},
        {"id": 3, "name": "disjoint", "input": [[1, 2], [5, 8]], "expected": [[1, 2], [5, 8]], "note": "Non-overlapping intervals remain distinct"},
        {"id": 4, "name": "overlap", "input": [[1, 3], [2, 6]], "expected": [[1, 6]], "note": "Overlapping ranges correctly merged"},
        {"id": 5, "name": "nested", "input": [[1, 10], [2, 5]], "expected": [[1, 10]], "note": "Enclosed interval absorbed into larger range"},
        {"id": 6, "name": "unsorted/non-mutating", "input": [[8, 10], [1, 3]], "expected": [[1, 3], [8, 10]], "note": "Sorted by start without changing caller input"},
        {"id": 7, "name": "touching endpoints", "input": [[1, 3], [3, 5]], "expected": [[1, 5]], "note": "Touching endpoints: [1,3] and [3,5] should merge into [1,5]"},
        {"id": 8, "name": "chained touching", "input": [[1, 2], [2, 3], [3, 4]], "expected": [[1, 4]], "note": "Chained boundary equality: expected [[1, 4]]"},
    ],
}


def load_questions() -> List[Dict[str, Any]]:
    if not BANK_FILE.exists():
        save_questions([DEFAULT_MERGE_INTERVALS])
        return [DEFAULT_MERGE_INTERVALS]
    try:
        data = json.loads(BANK_FILE.read_text(encoding="utf-8"))
        if isinstance(data, list) and data:
            return data
    except Exception:
        pass
    return [DEFAULT_MERGE_INTERVALS]


def save_questions(questions: List[Dict[str, Any]]) -> None:
    BANK_FILE.write_text(json.dumps(questions, indent=2), encoding="utf-8")


def add_or_update_question(question: Dict[str, Any]) -> Dict[str, Any]:
    questions = load_questions()
    q_id = question.get("id") or f"q-{uuid.uuid4().hex[:8]}"
    normalized = {
        "id": q_id,
        "title": (question.get("title") or "Untitled Question").strip(),
        "description": (question.get("description") or "").strip(),
        "examples": question.get("examples") or [],
        "function_name": (question.get("function_name") or "solve").strip(),
        "starter_python": question.get("starter_python") or f"def {(question.get('function_name') or 'solve').strip()}(data):\n    pass\n",
        "starter_js": question.get("starter_js") or f"function {(question.get('function_name') or 'solve').strip()}(data) {{\n  return null;\n}}\n",
        "starter_cpp": question.get("starter_cpp") or "",
        "starters": question.get("starters") or {},
        "source": question.get("source") or "custom",
        "source_url": question.get("source_url") or "",
        "test_cases": question.get("test_cases") or [],
    }
    for i, tc in enumerate(normalized["test_cases"], start=1):
        tc.setdefault("id", i)
        tc.setdefault("name", f"case {i}")

    idx = next((i for i, q in enumerate(questions) if q.get("id") == q_id), -1)
    if idx >= 0:
        questions[idx] = normalized
    else:
        questions.insert(0, normalized)
    save_questions(questions)
    return normalized


def delete_question(question_id: str) -> bool:
    questions = load_questions()
    filtered = [q for q in questions if q.get("id") != question_id]
    if len(filtered) == len(questions):
        return False
    if not filtered:
        filtered = [DEFAULT_MERGE_INTERVALS]
    save_questions(filtered)
    return True


def extract_text_from_pdf(pdf_bytes: bytes) -> str:
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    text = "\n".join(page.get_text("text") for page in doc)
    doc.close()
    return text.strip()


def _strip_html(html: str) -> str:
    text = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", html, flags=re.DOTALL | re.IGNORECASE)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"</(p|div|li|h[1-6]|pre)>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"&nbsp;", " ", text)
    text = re.sub(r"&lt;", "<", text)
    text = re.sub(r"&gt;", ">", text)
    text = re.sub(r"&amp;", "&", text)
    text = re.sub(r"&quot;", '"', text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


async def _structure_with_nemotron(raw_text: str, source: str, source_url: str = "") -> Dict[str, Any]:
    """Uses Nemotron to extract a clean coding problem + JSON test cases from raw text."""
    prompt = (
        "Extract a coding interview problem from the text below and return ONLY valid JSON with these exact keys:\n"
        "{\n"
        '  "title": "short problem title",\n'
        '  "description": "clear problem statement without extra HTML",\n'
        '  "examples": ["input -> output", ...],\n'
        '  "function_name": "snake_case_python_function_name",\n'
        '  "starter_python": "def func_name(...):\\n    pass",\n'
        '  "starter_js": "function func_name(...) {\\n  return null;\\n}",\n'
        '  "test_cases": [\n'
        '    {"id": 1, "name": "example 1", "input": <JSON value or {"__args__": [arg1, arg2]} for multi-arg>, "expected": <JSON value>, "note": "short explanation"}\n'
        "  ]\n"
        "}\n"
        "Include at least 3-5 realistic test cases derived from the problem.\n\n"
        f"Problem text:\n{raw_text[:6000]}"
    )

    try:
        url = f"{settings.NEBIUS_BASE_URL.rstrip('/')}/chat/completions"
        headers = {
            "Authorization": f"Bearer {settings.NEBIUS_API_KEY}",
            "Content-Type": "application/json",
        }
        body = {
            "model": settings.NEMOTRON_SUPER_MODEL,
            "messages": [
                {"role": "system", "content": "You extract coding interview problems into strict JSON. Return ONLY JSON, no markdown fences."},
                {"role": "user", "content": prompt},
            ],
            "temperature": 0.1,
            "max_tokens": 1200,
        }
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.post(url, headers=headers, json=body)
        if resp.status_code == 200:
            content = resp.json()["choices"][0]["message"]["content"].strip()
            content = re.sub(r"^```(?:json)?\s*|\s*```$", "", content, flags=re.DOTALL).strip()
            parsed = json.loads(content)
            parsed["source"] = source
            parsed["source_url"] = source_url
            return parsed
    except Exception:
        pass

    # Clean fallback if AI parsing fails
    lines = [ln.strip() for ln in raw_text.splitlines() if ln.strip()]
    title = lines[0][:80] if lines else "Imported Coding Problem"
    return {
        "title": title,
        "description": "\n".join(lines[1:12]) if len(lines) > 1 else raw_text[:1000],
        "examples": [],
        "function_name": "solve",
        "starter_python": "def solve(data):\n    pass\n",
        "starter_js": "function solve(data) {\n  return null;\n}\n",
        "source": source,
        "source_url": source_url,
        "test_cases": [
            {"id": 1, "name": "sample 1", "input": [], "expected": [], "note": "Edit input & expected output as needed"},
        ],
    }


async def parse_question_from_url(url: str) -> Dict[str, Any]:
    """Fetches a problem from LeetCode, CodeChef, Codeforces, or any public coding URL and structures it."""
    # 1. LeetCode GraphQL
    lc_match = re.search(r"leetcode\.com/problems/([a-z0-9-]+)", url, re.IGNORECASE)
    if lc_match:
        slug = lc_match.group(1)
        gql_query = {
            "query": (
                "query questionData($titleSlug: String!) { "
                "question(titleSlug: $titleSlug) { "
                "title content difficulty exampleTestcases "
                "codeSnippets { langSlug code } } }"
            ),
            "variables": {"titleSlug": slug},
        }
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(
                "https://leetcode.com/graphql",
                json=gql_query,
                headers={"Content-Type": "application/json", "Referer": url},
            )
        if resp.status_code == 200:
            q = resp.json().get("data", {}).get("question")
            if q:
                clean_body = _strip_html(q.get("content") or "")
                snippets = {s.get("langSlug"): s.get("code") for s in (q.get("codeSnippets") or [])}
                raw = f"Title: {q.get('title')}\nDifficulty: {q.get('difficulty')}\n\n{clean_body}\n\nSample inputs:\n{q.get('exampleTestcases', '')}"
                structured = await _structure_with_nemotron(raw, source="url", source_url=url)
                if snippets.get("python3"):
                    structured["starter_python"] = snippets["python3"]
                if snippets.get("javascript"):
                    structured["starter_js"] = snippets["javascript"]
                if snippets.get("cpp"):
                    structured["starter_cpp"] = snippets["cpp"]
                slug_map = {
                    "python3": "python",
                    "javascript": "javascript",
                    "typescript": "typescript",
                    "cpp": "cpp17",
                    "c": "c",
                    "java": "java",
                    "golang": "go",
                    "rust": "rust",
                    "csharp": "csharp",
                    "ruby": "ruby",
                    "php": "php",
                }
                starters = {}
                for lc_slug, our_id in slug_map.items():
                    if snippets.get(lc_slug):
                        starters[our_id] = snippets[lc_slug]
                if snippets.get("cpp"):
                    starters["cpp20"] = snippets["cpp"]
                    starters["cpp23"] = snippets["cpp"]
                if starters:
                    structured["starters"] = starters
                return structured

    # 2. CodeChef Public Contest/Practice API (CodeChef pages are client-rendered SPAs)
    cc_match = re.search(r"codechef\.com/(?:([^/]+)/)?problems/([A-Za-z0-9_]+)", url, re.IGNORECASE)
    if cc_match:
        contest = (cc_match.group(1) or "PRACTICE").upper()
        if contest in {"PROBLEMS", "PRACTICE"}:
            contest = "PRACTICE"
        code = cc_match.group(2)
        api_url = f"https://www.codechef.com/api/contests/{contest}/problems/{code}"
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
            resp = await client.get(api_url, headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"})
            if resp.status_code != 200 and contest != "PRACTICE":
                resp = await client.get(
                    f"https://www.codechef.com/api/contests/PRACTICE/problems/{code}",
                    headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"},
                )
        if resp.status_code == 200:
            data = resp.json()
            body_html = data.get("body") or data.get("problem_statement") or ""
            title = data.get("problem_name") or code
            if body_html:
                clean_body = _strip_html(body_html)
                raw = f"Title: {title}\nPlatform: CodeChef\n\n{clean_body}"
                return await _structure_with_nemotron(raw, source="url", source_url=url)

    # 3. Codeforces (try HTML first, fall back to official Codeforces API if Cloudflare blocks HTML)
    cf_match = re.search(
        r"codeforces\.com/(?:problemset/problem|contest)/(\d+)(?:/problem)?/([A-Za-z0-9]+)",
        url,
        re.IGNORECASE,
    )
    if cf_match:
        contest_id = int(cf_match.group(1))
        index = cf_match.group(2).upper()
        headers = {
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
        }
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
            try:
                html_resp = await client.get(url, headers=headers)
                if html_resp.status_code == 200 and "problem-statement" in html_resp.text:
                    clean_text = _strip_html(html_resp.text)
                    return await _structure_with_nemotron(clean_text, source="url", source_url=url)
            except Exception:
                pass

            # Fallback to Codeforces public JSON API (never blocked by Cloudflare)
            api_resp = await client.get("https://codeforces.com/api/problemset.problems")
            if api_resp.status_code == 200 and api_resp.json().get("status") == "OK":
                problems = api_resp.json().get("result", {}).get("problems", [])
                match = next(
                    (p for p in problems if p.get("contestId") == contest_id and str(p.get("index", "")).upper() == index),
                    None,
                )
                if match:
                    tags = ", ".join(match.get("tags") or [])
                    rating = match.get("rating") or "Unrated"
                    raw = (
                        f"Title: {match.get('name')} (Codeforces {contest_id}{index})\n"
                        f"Difficulty Rating: {rating}\n"
                        f"Topics: {tags}\n"
                        f"Note: Codeforces blocked full HTML scraping via Cloudflare. "
                        f"Provide a clear problem statement and sample test cases for Codeforces problem {contest_id}{index} '{match.get('name')}'."
                    )
                    return await _structure_with_nemotron(raw, source="url", source_url=url)

    # 4. Generic public URL
    async with httpx.AsyncClient(timeout=15.0, follow_redirects=True) as client:
        resp = await client.get(url, headers={"User-Agent": "Mozilla/5.0"})
        resp.raise_for_status()
        clean_text = _strip_html(resp.text)
        return await _structure_with_nemotron(clean_text, source="url", source_url=url)
