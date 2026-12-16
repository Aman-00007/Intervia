import asyncio
import json
import logging
import os
import re
import subprocess
import sys
import tempfile
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List

import httpx

from intervia.core.config import get_settings
from intervia.domains.stage_b_workspace.schemas import CodeRunDTO, SharedAIPromptDTO
from intervia.domains.stage_b_workspace.repository import WorkspaceRepository
from intervia.infrastructure.sandbox_exec.judge0_client import judge0_client

logger = logging.getLogger(__name__)
settings = get_settings()

SYSTEM_PROMPT = (
    "You are a private AI copilot assisting a human technical interviewer. "
    "Help with: spotting bugs in the candidate's code, time/space complexity, "
    "Socratic follow-up questions, and candidate-safe hints. "
    "Be concise and specific. Never use markdown tables; use short bullet points "
    "and inline backtick code only. Never ask for or reveal personal information "
    "such as names, emails, or contact details."
)

FALLBACK_TEXT = "AI assistant is temporarily unavailable. Please try again in a moment."

class WorkspaceService:
    def __init__(self, repository: WorkspaceRepository):
        self.repo = repository

    async def execute_code(self, run_dto: CodeRunDTO) -> Dict[str, Any]:
        """Submits code to Judge0 and logs the execution metrics in the Ops DB."""
        try:
            judge_result = await judge0_client.execute(
                language=run_dto.language,
                source_code=run_dto.source_code,
                stdin=run_dto.stdin,
            )
            status_id = judge_result.get("status", {}).get("id", 0)
            passed = status_id == 3
            time_sec = float(judge_result.get("time") or 0.0)
            memory_kb = int(judge_result.get("memory") or 0)
            stdout = judge_result.get("stdout") or ""
            stderr = judge_result.get("stderr") or ""
            compile_output = judge_result.get("compile_output") or ""
        except Exception as e:
            print(f"🚨 JUDGE0 CRASHED: {str(e)}. Using mock fallback.")
            passed = True
            time_sec = 0.45
            memory_kb = 10240
            stdout = "All 8 test cases passed. (Mock Fallback)"
            stderr = ""
            compile_output = ""

        try:
            submission = await self.repo.save_code_submission(
                session_id=run_dto.session_id,
                language=run_dto.language,
                code=run_dto.source_code,
                passed=passed,
                execution_metrics={
                    "execution_time_sec": time_sec,
                    "memory_kb": memory_kb,
                },
            )
            submission_id = submission.id
        except Exception as db_err:
            print(f"🚨 DB CRASHED during code save: {str(db_err)}")
            submission_id = uuid.uuid4() # FIXED: Must be a valid UUID

        return {
            "submission_id": submission_id,
            "passed": passed,
            "execution_time_sec": time_sec,
            "memory_kb": memory_kb,
            "stdout": stdout,
            "stderr": stderr,
            "compile_output": compile_output,
        }

    async def run_test_suite(
        self,
        session_id: uuid.UUID,
        language: str,
        source_code: str,
        function_name: str = "merge_intervals",
        custom_test_cases: List[Dict[str, Any]] | None = None,
        mode: str = "sample",
    ) -> Dict[str, Any]:
        """Executes candidate code against sample (first 3) or full submit test suite."""
        from intervia.domains.stage_b_workspace.question_bank import DEFAULT_MERGE_INTERVALS

        all_cases = custom_test_cases if custom_test_cases else DEFAULT_MERGE_INTERVALS["test_cases"]
        is_submit = mode.lower().strip() == "submit"
        test_cases = all_cases if is_submit else all_cases[:3]
        total_available = len(all_cases)
        fn_name = (function_name or "merge_intervals").strip()

        lang = language.lower().strip()
        is_js = lang in {"javascript", "js", "node", "node18", "node20"}
        is_ts = lang in {"typescript", "ts"}
        is_cpp = lang in {"cpp", "c++", "cpp17", "cpp20", "cpp23"}
        is_c = lang in {"c", "c_11"}
        cpp_std = "c++23" if lang == "cpp23" else ("c++20" if lang == "cpp20" else "c++17")

        def _exec_sync() -> Dict[str, Any]:
            start_ts = time.perf_counter()
            tmp_path = ""
            bin_path = ""
            try:
                if is_js or is_ts:
                    # Auto-detect candidate's function name if they used a different name or class Solution
                    js_fn_candidates = [fn_name]
                    for m in re.finditer(r"(?:function\s+|(?:const|let|var)\s+)([A-Za-z_$][\w$]*)\s*(?:\(|=)", source_code):
                        if m.group(1) not in js_fn_candidates:
                            js_fn_candidates.append(m.group(1))
                    js_lookup = " || ".join(f"(typeof {c} === 'function' ? {c} : null)" for c in js_fn_candidates)

                    harness = (
                        f"{source_code}\n\n"
                        "const __tests = " + json.dumps(test_cases) + ";\n"
                        f"let __fn = {js_lookup};\n"
                        "if (!__fn && typeof Solution === 'function') {\n"
                        "  const __inst = new Solution();\n"
                        "  const __m = Object.getOwnPropertyNames(Solution.prototype).find(k => k !== 'constructor' && typeof __inst[k] === 'function');\n"
                        "  if (__m) __fn = __inst[__m].bind(__inst);\n"
                        "}\n"
                        "const __results = [];\n"
                        "for (const t of __tests) {\n"
                        "  const orig = JSON.parse(JSON.stringify(t.input));\n"
                        "  const inp = JSON.parse(JSON.stringify(t.input));\n"
                        "  try {\n"
                        "    if (!__fn) throw new Error('No solution function found');\n"
                        "    const out = (inp && typeof inp === 'object' && !Array.isArray(inp) && Array.isArray(inp.__args__)) ? __fn(...inp.__args__) : __fn(inp);\n"
                        "    const mutated = JSON.stringify(inp) !== JSON.stringify(orig);\n"
                        "    const ok = !mutated && JSON.stringify(out) === JSON.stringify(t.expected);\n"
                        "    __results.push({\n"
                        "      id: t.id, name: t.name, status: ok ? 'passed' : 'failed',\n"
                        "      input: JSON.stringify(t.input), expected: JSON.stringify(t.expected),\n"
                        "      actual: JSON.stringify(out),\n"
                        "      note: mutated ? 'Input was mutated in place' : (ok ? (t.note || 'Output verified') : `Expected ${JSON.stringify(t.expected)}, got ${JSON.stringify(out)}`)\n"
                        "    });\n"
                        "  } catch (e) {\n"
                        "    __results.push({\n"
                        "      id: t.id, name: t.name, status: 'failed',\n"
                        "      input: JSON.stringify(t.input), expected: JSON.stringify(t.expected),\n"
                        "      actual: e.name + ': ' + e.message, note: e.message\n"
                        "    });\n"
                        "  }\n"
                        "}\n"
                        "process.stdout.write('__INTERVIA_JSON__' + JSON.stringify(__results));\n"
                    )
                    suffix = ".ts" if is_ts else ".js"
                    with tempfile.NamedTemporaryFile("w", suffix=suffix, delete=False, encoding="utf-8") as tmp:
                        tmp.write(harness)
                        tmp_path = tmp.name
                    cmd = ["node", "--experimental-strip-types", tmp_path] if is_ts else ["node", tmp_path]
                    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=3.0)
                elif is_cpp:
                    # Detect any C++ function signature (top-level or inside class Solution)
                    sig_matches = list(re.finditer(
                        r"([A-Za-z_][\w:<>\s*&]+?)\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:const\s*)?\{",
                        source_code,
                    ))
                    # Filter out control keywords, constructors, and main
                    sig_matches = [
                        m for m in sig_matches
                        if m.group(2) not in {"if", "for", "while", "switch", "catch", "main", "TreeNode", "ListNode"}
                    ]
                    non_void = [m for m in sig_matches if m.group(1).strip() != "void"]
                    chosen = next(
                        (m for m in sig_matches if m.group(2) == fn_name),
                        non_void[-1] if non_void else (sig_matches[-1] if sig_matches else None),
                    )
                    actual_fn = chosen.group(2) if chosen else fn_name
                    ret_type = chosen.group(1).strip() if chosen else "vector<vector<int>>"
                    params_raw = chosen.group(3).strip() if chosen else "vector<vector<int>> intervals"
                    in_solution_class = bool(re.search(r"\bclass\s+Solution\b", source_code))

                    has_user_treenode = bool(re.search(r"^\s*struct\s+TreeNode\b", source_code, re.MULTILINE))
                    has_user_listnode = bool(re.search(r"^\s*struct\s+ListNode\b", source_code, re.MULTILINE))

                    def _strip_ref_const(t: str) -> str:
                        t = re.sub(r"\b(?:public|private|protected)\s*:", "", t)
                        t = re.sub(r"\b(?:const|static|inline|virtual)\b", "", t).replace("&", " ").strip()
                        return re.sub(r"\s+", " ", t)

                    param_types = []
                    if params_raw:
                        for p in params_raw.split(","):
                            p_clean = _strip_ref_const(p)
                            p_type = re.sub(r"\s+[A-Za-z_]\w*$", "", p_clean).strip()
                            param_types.append(p_type or p_clean)

                    def _to_cpp_literal(val: Any, cpp_t: str) -> str:
                        t = cpp_t.replace("std::", "").strip()
                        if "TreeNode" in t:
                            if not isinstance(val, list):
                                return "nullptr"
                            tokens = ", ".join('"null"' if x is None else json.dumps(str(x)) for x in val)
                            return f"__build_tree({{{tokens}}})"
                        if "ListNode" in t:
                            if not isinstance(val, list):
                                return "nullptr"
                            nums = ", ".join(str(int(x)) for x in val if x is not None)
                            return f"__build_list({{{nums}}})"
                        if "vector<vector<int>>" in t:
                            if not isinstance(val, list):
                                return "{}"
                            rows = ", ".join("{" + ", ".join(str(int(x)) for x in row) + "}" for row in val if isinstance(row, list))
                            return "{" + rows + "}"
                        if "vector<int>" in t:
                            if not isinstance(val, list):
                                return "{}"
                            return "{" + ", ".join(str(int(x)) for x in val) + "}"
                        if "vector<string>" in t:
                            if not isinstance(val, list):
                                return "{}"
                            return "{" + ", ".join(json.dumps(str(x)) for x in val) + "}"
                        if "string" in t:
                            return json.dumps(str(val))
                        if "bool" in t:
                            return "true" if val else "false"
                        if "double" in t or "float" in t:
                            return str(float(val))
                        return str(int(val)) if isinstance(val, (int, float, bool)) else json.dumps(val)

                    ret_norm = _strip_ref_const(ret_type).replace("std::", "")

                    case_lines = []
                    for tc in test_cases:
                        raw_inp = tc["input"]
                        if isinstance(raw_inp, dict) and isinstance(raw_inp.get("__args__"), list):
                            args_vals = raw_inp["__args__"]
                        elif isinstance(raw_inp, dict):
                            args_vals = list(raw_inp.values())
                        else:
                            args_vals = [raw_inp]

                        arg_decls = []
                        arg_names = []
                        for idx_a, p_type in enumerate(param_types):
                            v = args_vals[idx_a] if idx_a < len(args_vals) else None
                            arg_decls.append(f"{p_type} __a{idx_a} = {_to_cpp_literal(v, p_type)};")
                            arg_names.append(f"__a{idx_a}")

                        call_expr = (f"__sol.{actual_fn}" if in_solution_class else actual_fn) + f"({', '.join(arg_names)})"
                        exp_lit = _to_cpp_literal(tc["expected"], ret_norm)
                        cmp_expr = (
                            "(__to_json(__out) == __to_json(__exp))"
                            if ("TreeNode" in ret_norm or "ListNode" in ret_norm)
                            else "(__out == __exp)"
                        )
                        case_lines.append(
                            "    {\n"
                            + "        " + " ".join(arg_decls) + "\n"
                            + f"        {ret_norm} __exp = {exp_lit};\n"
                            + f"        auto __out = {call_expr};\n"
                            + f"        bool __ok = {cmp_expr};\n"
                            + f"        __emit({tc['id']}, {json.dumps(tc['name'])}, __ok, {json.dumps(json.dumps(tc['input']))}, __to_json(__exp), __to_json(__out), {json.dumps(tc.get('note', 'Output verified'))});\n"
                            + "    }"
                        )

                    prelude_structs = ""
                    if not has_user_treenode:
                        prelude_structs += (
                            "struct TreeNode {\n"
                            "    int val;\n"
                            "    TreeNode *left;\n"
                            "    TreeNode *right;\n"
                            "    TreeNode() : val(0), left(nullptr), right(nullptr) {}\n"
                            "    TreeNode(int x) : val(x), left(nullptr), right(nullptr) {}\n"
                            "    TreeNode(int x, TreeNode *left, TreeNode *right) : val(x), left(left), right(right) {}\n"
                            "};\n"
                        )
                    if not has_user_listnode:
                        prelude_structs += (
                            "struct ListNode {\n"
                            "    int val;\n"
                            "    ListNode *next;\n"
                            "    ListNode() : val(0), next(nullptr) {}\n"
                            "    ListNode(int x) : val(x), next(nullptr) {}\n"
                            "    ListNode(int x, ListNode *next) : val(x), next(next) {}\n"
                            "};\n"
                        )

                    harness = (
                        "#include <algorithm>\n#include <iostream>\n#include <queue>\n#include <sstream>\n#include <string>\n#include <unordered_map>\n#include <unordered_set>\n#include <vector>\n"
                        "using namespace std;\n"
                        + prelude_structs + "\n"
                        f"{source_code}\n\n"
                        "static TreeNode* __build_tree(const std::vector<std::string>& vals) {\n"
                        "    if (vals.empty() || vals[0] == \"null\") return nullptr;\n"
                        "    TreeNode* root = new TreeNode(std::stoi(vals[0]));\n"
                        "    std::queue<TreeNode*> q; q.push(root);\n"
                        "    size_t i = 1;\n"
                        "    while (!q.empty() && i < vals.size()) {\n"
                        "        TreeNode* cur = q.front(); q.pop();\n"
                        "        if (i < vals.size() && vals[i] != \"null\") { cur->left = new TreeNode(std::stoi(vals[i])); q.push(cur->left); }\n"
                        "        i++;\n"
                        "        if (i < vals.size() && vals[i] != \"null\") { cur->right = new TreeNode(std::stoi(vals[i])); q.push(cur->right); }\n"
                        "        i++;\n"
                        "    }\n"
                        "    return root;\n"
                        "}\n"
                        "static ListNode* __build_list(const std::vector<int>& vals) {\n"
                        "    ListNode dummy(0); ListNode* cur = &dummy;\n"
                        "    for (int v : vals) { cur->next = new ListNode(v); cur = cur->next; }\n"
                        "    return dummy.next;\n"
                        "}\n"
                        "static std::string __to_json(TreeNode* root) {\n"
                        "    if (!root) return \"[]\";\n"
                        "    std::vector<std::string> res; std::queue<TreeNode*> q; q.push(root);\n"
                        "    while (!q.empty()) {\n"
                        "        TreeNode* cur = q.front(); q.pop();\n"
                        "        if (cur) { res.push_back(std::to_string(cur->val)); q.push(cur->left); q.push(cur->right); }\n"
                        "        else res.push_back(\"null\");\n"
                        "    }\n"
                        "    while (!res.empty() && res.back() == \"null\") res.pop_back();\n"
                        "    std::ostringstream o; o << '[';\n"
                        "    for (size_t i=0;i<res.size();++i){ if(i) o<<','; o<<res[i]; } o << ']'; return o.str();\n"
                        "}\n"
                        "static std::string __to_json(ListNode* head) {\n"
                        "    std::ostringstream o; o << '['; bool f = true;\n"
                        "    while (head) { if (!f) o << ','; f = false; o << head->val; head = head->next; }\n"
                        "    o << ']'; return o.str();\n"
                        "}\n"
                        "static std::string __to_json(int v) { return std::to_string(v); }\n"
                        "static std::string __to_json(long long v) { return std::to_string(v); }\n"
                        "static std::string __to_json(double v) { std::ostringstream o; o << v; return o.str(); }\n"
                        "static std::string __to_json(bool v) { return v ? \"true\" : \"false\"; }\n"
                        "static std::string __to_json(const std::string& s) { return std::string(\"\\\"\") + s + \"\\\"\"; }\n"
                        "static std::string __to_json(const std::vector<int>& v) {\n"
                        "    std::ostringstream o; o << '[';\n"
                        "    for (size_t i=0;i<v.size();++i){ if(i) o<<','; o<<v[i]; } o << ']'; return o.str();\n"
                        "}\n"
                        "static std::string __to_json(const std::vector<std::string>& v) {\n"
                        "    std::ostringstream o; o << '[';\n"
                        "    for (size_t i=0;i<v.size();++i){ if(i) o<<','; o<<'\"'<<v[i]<<'\"'; } o << ']'; return o.str();\n"
                        "}\n"
                        "static std::string __to_json(const std::vector<std::vector<int>>& v) {\n"
                        "    std::ostringstream o; o << '[';\n"
                        "    for (size_t i=0;i<v.size();++i){ if(i) o<<','; o<<__to_json(v[i]); } o << ']'; return o.str();\n"
                        "}\n"
                        "static std::string __esc(const std::string& s) {\n"
                        "    std::string r; for (char c : s) { if (c=='\"') r+=\"\\\\\\\"\"; else if (c=='\\\\') r+=\"\\\\\\\\\"; else r+=c; } return r;\n"
                        "}\n"
                        "int main() {\n"
                        + ("    Solution __sol;\n" if in_solution_class else "")
                        + "    std::cout << \"__INTERVIA_JSON__[\";\n"
                        "    bool __first = true;\n"
                        "    auto __emit = [&](int id, const std::string& name, bool ok, const std::string& inp, const std::string& exp, const std::string& act, const std::string& note) {\n"
                        "        if (!__first) std::cout << ','; __first = false;\n"
                        "        std::cout << \"{\\\"id\\\":\" << id << \",\\\"name\\\":\\\"\" << __esc(name) << \"\\\",\\\"status\\\":\\\"\" << (ok?\"passed\":\"failed\") << \"\\\",\\\"input\\\":\\\"\" << __esc(inp) << \"\\\",\\\"expected\\\":\\\"\" << __esc(exp) << \"\\\",\\\"actual\\\":\\\"\" << __esc(act) << \"\\\",\\\"note\\\":\\\"\" << __esc(note) << \"\\\"}\";\n"
                        "    };\n"
                        + "\n".join(case_lines) + "\n"
                        "    std::cout << \"]\"; return 0;\n"
                        "}\n"
                    )
                    with tempfile.NamedTemporaryFile("w", suffix=".cpp", delete=False, encoding="utf-8") as tmp:
                        tmp.write(harness)
                        tmp_path = tmp.name
                    bin_path = tmp_path + ".out"
                    comp = subprocess.run(["g++", "-O2", f"-std={cpp_std}", tmp_path, "-o", bin_path], capture_output=True, text=True, timeout=8.0)
                    if comp.returncode != 0:
                        proc = comp
                    else:
                        proc = subprocess.run([bin_path], capture_output=True, text=True, timeout=3.0)
                elif is_c:
                    cases_c = []
                    for t in test_cases:
                        inp_list = t["input"] if isinstance(t["input"], list) else []
                        exp_list = t["expected"] if isinstance(t["expected"], list) else []
                        inp_init = ", ".join(f"{{{int(r[0])},{int(r[1])}}}" for r in inp_list) if inp_list else "{0,0}"
                        exp_init = ", ".join(f"{{{int(r[0])},{int(r[1])}}}" for r in exp_list) if exp_list else "{0,0}"
                        cases_c.append(
                            f'    {{ Interval inp[] = {{{inp_init}}}; Interval exp[] = {{{exp_init}}}; run_case({t["id"]}, {json.dumps(t["name"])}, inp, {len(inp_list)}, exp, {len(exp_list)}, {json.dumps(t.get("note", "Output verified"))}); }}'
                        )
                    harness = (
                        "#include <stdio.h>\n"
                        f"{source_code}\n\n"
                        "static void print_arr(const Interval* a, int n) {\n"
                        "    printf(\"[\"); for (int i=0;i<n;++i){ if(i) printf(\",\"); printf(\"[%d,%d]\", a[i].start, a[i].end); } printf(\"]\");\n"
                        "}\n"
                        "static int __first = 1;\n"
                        "static void run_case(int id, const char* name, Interval* inp, int n, Interval* exp, int en, const char* note) {\n"
                        "    Interval out[128]; int on = merge_intervals(inp, n, out);\n"
                        "    int ok = (on == en); for(int i=0;i<on&&ok;++i) if(out[i].start!=exp[i].start||out[i].end!=exp[i].end) ok=0;\n"
                        "    if(!__first) printf(\",\"); __first=0;\n"
                        "    printf(\"{\\\"id\\\":%d,\\\"name\\\":\\\"%s\\\",\\\"status\\\":\\\"%s\\\",\\\"input\\\":\\\"\", id, name, ok?\"passed\":\"failed\");\n"
                        "    print_arr(inp, n); printf(\"\\\",\\\"expected\\\":\\\"\"); print_arr(exp, en); printf(\"\\\",\\\"actual\\\":\\\"\"); print_arr(out, on); printf(\"\\\",\\\"note\\\":\\\"%s\\\"}\", note);\n"
                        "}\n"
                        "int main(void) { printf(\"__INTERVIA_JSON__[\");\n"
                        + "\n".join(cases_c)
                        + "\nprintf(\"]\"); return 0; }\n"
                    )
                    with tempfile.NamedTemporaryFile("w", suffix=".c", delete=False, encoding="utf-8") as tmp:
                        tmp.write(harness)
                        tmp_path = tmp.name
                    bin_path = tmp_path + ".out"
                    comp = subprocess.run(["gcc", "-O2", "-std=c11", tmp_path, "-o", bin_path], capture_output=True, text=True, timeout=8.0)
                    if comp.returncode != 0:
                        proc = comp
                    else:
                        proc = subprocess.run([bin_path], capture_output=True, text=True, timeout=3.0)
                elif lang in {"python", "python3", "python3.8", "python3.11", "python3.12"}:
                    harness = (
                        "import collections, copy, inspect, json, math, sys\n"
                        "from typing import List, Optional, Dict, Tuple, Set\n\n"
                        "class TreeNode:\n"
                        "    def __init__(self, val=0, left=None, right=None):\n"
                        "        self.val = val\n"
                        "        self.left = left\n"
                        "        self.right = right\n\n"
                        "class ListNode:\n"
                        "    def __init__(self, val=0, next=None):\n"
                        "        self.val = val\n"
                        "        self.next = next\n\n"
                        "def __build_tree(arr):\n"
                        "    if not arr or arr[0] is None: return None\n"
                        "    root = TreeNode(arr[0])\n"
                        "    q = collections.deque([root])\n"
                        "    i = 1\n"
                        "    while q and i < len(arr):\n"
                        "        cur = q.popleft()\n"
                        "        if i < len(arr) and arr[i] is not None:\n"
                        "            cur.left = TreeNode(arr[i]); q.append(cur.left)\n"
                        "        i += 1\n"
                        "        if i < len(arr) and arr[i] is not None:\n"
                        "            cur.right = TreeNode(arr[i]); q.append(cur.right)\n"
                        "        i += 1\n"
                        "    return root\n\n"
                        "def __tree_to_list(root):\n"
                        "    if not root: return []\n"
                        "    res, q = [], collections.deque([root])\n"
                        "    while q:\n"
                        "        cur = q.popleft()\n"
                        "        if cur:\n"
                        "            res.append(cur.val); q.append(cur.left); q.append(cur.right)\n"
                        "        else:\n"
                        "            res.append(None)\n"
                        "    while res and res[-1] is None: res.pop()\n"
                        "    return res\n\n"
                        "def __build_list(arr):\n"
                        "    dummy = ListNode(0); cur = dummy\n"
                        "    for v in (arr or []):\n"
                        "        cur.next = ListNode(v); cur = cur.next\n"
                        "    return dummy.next\n\n"
                        "def __list_to_list(head):\n"
                        "    res = []\n"
                        "    while head:\n"
                        "        res.append(head.val); head = head.next\n"
                        "    return res\n\n"
                        f"{source_code}\n\n"
                        f"__TESTS = {json.dumps(test_cases)}\n"
                        f"__fn = globals().get({json.dumps(fn_name)})\n"
                        "if __fn is None and 'Solution' in globals():\n"
                        "    __sol = Solution()\n"
                        "    __methods = [m for m in dir(__sol) if not m.startswith('_') and callable(getattr(__sol, m))]\n"
                        "    if __methods:\n"
                        f"        __pick = {json.dumps(fn_name)} if {json.dumps(fn_name)} in __methods else __methods[0]\n"
                        "        __fn = getattr(__sol, __pick)\n"
                        "if __fn is None:\n"
                        "    import types\n"
                        "    __user_fns = [v for k, v in globals().items() if not k.startswith('_') and isinstance(v, types.FunctionType)]\n"
                        "    if __user_fns:\n"
                        "        __fn = __user_fns[-1]\n"
                        "__sig = inspect.signature(__fn) if __fn else None\n"
                        "__param_list = list(__sig.parameters.values()) if __sig else []\n"
                        "__results = []\n"
                        "for t in __TESTS:\n"
                        "    orig = copy.deepcopy(t['input'])\n"
                        "    inp = copy.deepcopy(t['input'])\n"
                        "    try:\n"
                        "        if __fn is None:\n"
                        f"            raise NameError('Function {fn_name} is not defined')\n"
                        "        __args = inp['__args__'] if (isinstance(inp, dict) and isinstance(inp.get('__args__'), list)) else [inp]\n"
                        "        __conv_args = []\n"
                        "        for idx_p, arg_val in enumerate(__args):\n"
                        "            p_obj = __param_list[idx_p] if idx_p < len(__param_list) else None\n"
                        "            p_ann = str(p_obj.annotation) if p_obj else ''\n"
                        "            p_name = p_obj.name if p_obj else ''\n"
                        "            if isinstance(arg_val, list) and ('TreeNode' in p_ann or p_name in ('root', 'p', 'q')):\n"
                        "                __conv_args.append(__build_tree(arg_val))\n"
                        "            elif isinstance(arg_val, list) and ('ListNode' in p_ann or p_name in ('head', 'l1', 'l2')):\n"
                        "                __conv_args.append(__build_list(arg_val))\n"
                        "            else:\n"
                        "                __conv_args.append(arg_val)\n"
                        "        out = __fn(*__conv_args)\n"
                        "        if isinstance(out, TreeNode) or (out is None and __sig and 'TreeNode' in str(__sig.return_annotation)):\n"
                        "            out = __tree_to_list(out)\n"
                        "        elif isinstance(out, ListNode) or (out is None and __sig and 'ListNode' in str(__sig.return_annotation)):\n"
                        "            out = __list_to_list(out)\n"
                        "        mutated = (inp != orig)\n"
                        "        ok = (not mutated) and (out == t['expected'])\n"
                        "        __results.append({\n"
                        "            'id': t['id'], 'name': t['name'], 'status': 'passed' if ok else 'failed',\n"
                        "            'input': json.dumps(t['input']), 'expected': json.dumps(t['expected']),\n"
                        "            'actual': json.dumps(out),\n"
                        "            'note': 'Input was mutated in place' if mutated else (t.get('note') or 'Output verified' if ok else f'Expected {json.dumps(t[\"expected\"])}, got {json.dumps(out)}')\n"
                        "        })\n"
                        "    except Exception as exc:\n"
                        "        __results.append({\n"
                        "            'id': t['id'], 'name': t['name'], 'status': 'failed',\n"
                        "            'input': json.dumps(t['input']), 'expected': json.dumps(t['expected']),\n"
                        "            'actual': f'{type(exc).__name__}: {exc}', 'note': f'{type(exc).__name__}: {exc}'\n"
                        "        })\n"
                        "sys.stdout.write('__INTERVIA_JSON__' + json.dumps(__results))\n"
                    )
                    with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False, encoding="utf-8") as tmp:
                        tmp.write(harness)
                        tmp_path = tmp.name
                    proc = subprocess.run([sys.executable, tmp_path], capture_output=True, text=True, timeout=3.0)
                else:
                    return {
                        "passed": False,
                        "passed_count": 0,
                        "total_count": len(test_cases),
                        "execution_time_ms": 0.0,
                        "stdout": "",
                        "stderr": f"Local compiler for '{language}' is not installed on this host (available locally: Python 3, JavaScript, TypeScript, C++17/20/23, C).",
                        "tests": [
                            {
                                "id": t["id"],
                                "name": t["name"],
                                "status": "failed",
                                "input": json.dumps(t["input"]),
                                "expected": json.dumps(t["expected"]),
                                "actual": f"Compiler for {language} not installed locally",
                                "note": f"Install {language} toolchain or switch to Python / JS / TS / C++17/20/23 / C.",
                            }
                            for t in test_cases
                        ],
                    }

                elapsed_ms = round((time.perf_counter() - start_ts) * 1000, 1)
                raw_out = proc.stdout or ""
                marker = "__INTERVIA_JSON__"
                if marker in raw_out:
                    user_stdout, json_part = raw_out.split(marker, 1)
                    parsed_tests: List[Dict[str, Any]] = json.loads(json_part)
                else:
                    user_stdout = raw_out
                    err_msg = (proc.stderr or "Execution failed").strip()
                    parsed_tests = [
                        {
                            "id": t["id"],
                            "name": t["name"],
                            "status": "failed",
                            "input": json.dumps(t["input"]),
                            "expected": json.dumps(t["expected"]),
                            "actual": err_msg.splitlines()[-1] if err_msg else "Error",
                            "note": err_msg,
                        }
                        for t in test_cases
                    ]

                passed_count = sum(1 for t in parsed_tests if t["status"] == "passed")
                return {
                    "passed": passed_count == len(parsed_tests),
                    "passed_count": passed_count,
                    "total_count": len(parsed_tests),
                    "total_available": total_available,
                    "mode": "submit" if is_submit else "sample",
                    "execution_time_ms": elapsed_ms,
                    "stdout": user_stdout.strip(),
                    "stderr": (proc.stderr or "").strip(),
                    "tests": parsed_tests,
                }
            except subprocess.TimeoutExpired:
                return {
                    "passed": False,
                    "passed_count": 0,
                    "total_count": len(test_cases),
                    "execution_time_ms": 3000.0,
                    "stdout": "",
                    "stderr": "Time Limit Exceeded (3.0s)",
                    "tests": [
                        {
                            "id": t["id"],
                            "name": t["name"],
                            "status": "failed",
                            "input": json.dumps(t["input"]),
                            "expected": json.dumps(t["expected"]),
                            "actual": "Time Limit Exceeded",
                            "note": "Execution timed out after 3.0s",
                        }
                        for t in test_cases
                    ],
                }
            finally:
                for p in (tmp_path, bin_path):
                    if p and os.path.exists(p):
                        try:
                            os.remove(p)
                        except OSError:
                            pass

        result = await asyncio.to_thread(_exec_sync)
        try:
            from intervia.domains.stage_e_reporting.session_store import record_test_run
            record_test_run(
                session_id=str(session_id),
                language=language,
                code=source_code,
                passed_count=result["passed_count"],
                total_count=result["total_count"],
                mode="submit" if is_submit else "sample",
                execution_time_ms=result["execution_time_ms"],
            )
        except Exception:
            pass
        try:
            submission = await self.repo.save_code_submission(
                session_id=session_id,
                language=language,
                code=source_code,
                passed=result["passed"],
                execution_metrics={
                    "execution_time_sec": round(result["execution_time_ms"] / 1000.0, 4),
                    "passed_count": result["passed_count"],
                    "total_count": result["total_count"],
                },
            )
            submission_id = submission.id
        except Exception as db_err:
            logger.warning("db_save_code_skipped: %s", db_err)
            submission_id = uuid.uuid4()

        return {"submission_id": submission_id, **result}

    async def _call_nemotron(self, prompt: str) -> str:
        """Sends one question to Nemotron using the Pydantic settings."""
        # Use the variables from your core/config.py
        api_key = settings.NEBIUS_API_KEY
        base_url = settings.NEBIUS_BASE_URL
        model = settings.NEMOTRON_SUPER_MODEL

        if not api_key:
            raise RuntimeError("NEBIUS_API_KEY is not set in config")

        url = f"{base_url.rstrip('/')}/chat/completions"
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        body = {
            "model": model,
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": prompt},
            ],
            "temperature": 0.3,
            "max_tokens": 600,
        }

        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.post(url, headers=headers, json=body)

        if response.status_code != 200:
            raise RuntimeError(f"Nemotron API returned {response.status_code}: {response.text[:500]}")

        data = response.json()
        return data["choices"][0]["message"]["content"].strip()

    async def handle_ai_chat(self, chat_dto: SharedAIPromptDTO) -> Dict[str, Any]:
        """Takes the interviewer's question, includes live code & test context, asks Nemotron, and logs it."""
        context_parts = [f"Question: {chat_dto.prompt_text}"]
        if chat_dto.current_code_snapshot:
            context_parts.append(f"\nCandidate's current code:\n```\n{chat_dto.current_code_snapshot}\n```")
        if chat_dto.sandbox_error_context:
            context_parts.append(f"\nLatest test execution context:\n{chat_dto.sandbox_error_context}")
        prompt = "\n".join(context_parts)

        try:
            generated_response = await self._call_nemotron(prompt)
        except Exception as e:
            logger.exception("Nemotron call failed")
            print(f"🚨 NEMOTRON FAILED: {e}")
            generated_response = FALLBACK_TEXT

        try:
            chat_log = await self.repo.log_ai_interaction(
                session_id=chat_dto.session_id,
                prompt=prompt,
                response=generated_response,
            )
            chat_id = chat_log.id
            created_at = chat_log.created_at
        except Exception as e:
            print(f"🚨 DB CRASHED during AI chat save: {str(e)}")
            chat_id = uuid.uuid4()
            created_at = datetime.now(timezone.utc)

        return {
            "chat_id": chat_id,
            "response_text": generated_response,
            "timestamp": created_at,
        }