import { useEffect, useState } from "react";
import { api } from "../../api";
import { Button, Page, Panel } from "../../shared/components/UI";

export interface QuestionItem {
  id: string;
  title: string;
  description: string;
  examples: string[];
  function_name: string;
  starter_python: string;
  starter_js: string;
  starter_cpp?: string;
  starters?: Record<string, string>;
  source?: string;
  source_url?: string;
  test_cases: Array<{
    id: number;
    name: string;
    input: any;
    expected: any;
    note?: string;
  }>;
}

interface EditableTestCase {
  id: number;
  name: string;
  inputJson: string;
  expectedJson: string;
  note: string;
}

export function QuestionManagerModal({
  open,
  onClose,
  onSelectQuestion,
  activeQuestionId,
}: {
  open: boolean;
  onClose: () => void;
  onSelectQuestion?: (question: QuestionItem) => void;
  activeQuestionId?: string;
}) {
  if (!open) return null;
  return (
    <div className="anti-cheat-modal-backdrop" onClick={onClose}>
      <div className="question-bank-modal" onClick={(e) => e.stopPropagation()}>
        <QuestionBankBody
          onClose={onClose}
          onSelectQuestion={onSelectQuestion}
          activeQuestionId={activeQuestionId}
        />
      </div>
    </div>
  );
}

export function QuestionsPage() {
  const [selectedId, setSelectedId] = useState<string | undefined>(() =>
    typeof localStorage !== "undefined" ? localStorage.getItem("intervia_selected_question_id") || undefined : undefined
  );

  return (
    <Page
      className="interviewer-dashboard-page"
      eyebrow="QUESTIONS / PROBLEM BANK"
      title="Upload & manage coding questions."
      subtitle="Import from LeetCode, CodeChef, or Codeforces, upload PDF/TXT problems, or author custom test suites (1,000+ cases)."
    >
      <Panel className="consent-panel">
        <QuestionBankBody
          activeQuestionId={selectedId}
          onSelectQuestion={(q) => {
            setSelectedId(q.id);
            localStorage.setItem("intervia_selected_question_id", q.id);
          }}
        />
      </Panel>
    </Page>
  );
}

function QuestionBankBody({
  onClose,
  onSelectQuestion,
  activeQuestionId,
}: {
  onClose?: () => void;
  onSelectQuestion?: (question: QuestionItem) => void;
  activeQuestionId?: string;
}) {
  const [questions, setQuestions] = useState<QuestionItem[]>([]);
  const [tab, setTab] = useState<"bank" | "url" | "pdf" | "custom">("bank");
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const [importUrl, setImportUrl] = useState("");

  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [functionName, setFunctionName] = useState("solve");
  const [examplesText, setExamplesText] = useState("");
  const [starterPython, setStarterPython] = useState("def solve(data):\n    # Write your solution here\n    pass\n");
  const [starterJs, setStarterJs] = useState("function solve(data) {\n  // Write your solution here\n  return null;\n}\n");
  const [testCases, setTestCases] = useState<EditableTestCase[]>([
    { id: 1, name: "example 1", inputJson: "[]", expectedJson: "[]", note: "Sample case" },
  ]);

  const loadBank = async () => {
    try {
      const res = await api.listQuestions();
      setQuestions(res.questions || []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadBank();
    setErrorMsg("");
    setStatusMsg("");
  }, []);

  const populateForm = (q: QuestionItem) => {
    setEditingId(q.id);
    setTitle(q.title || "");
    setDescription(q.description || "");
    setFunctionName(q.function_name || "solve");
    setExamplesText((q.examples || []).join("\n"));
    setStarterPython(q.starter_python || "");
    setStarterJs(q.starter_js || "");
    setTestCases(
      (q.test_cases || []).map((tc, i) => ({
        id: tc.id ?? i + 1,
        name: tc.name || `case ${i + 1}`,
        inputJson: JSON.stringify(tc.input),
        expectedJson: JSON.stringify(tc.expected),
        note: tc.note || "",
      }))
    );
    setTab("custom");
  };

  const handlePdfUpload = async (file: File) => {
    setLoading(true);
    setErrorMsg("");
    setStatusMsg("Extracting question & test cases from PDF...");
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await api.parseQuestionPdf(form);
      if (res?.question) {
        populateForm({ ...res.question, id: undefined });
        setStatusMsg("PDF parsed! Review details & test cases below, then click Save Question.");
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to parse PDF.");
      setStatusMsg("");
    } finally {
      setLoading(false);
    }
  };

  const handleUrlImport = async () => {
    if (!importUrl.trim()) return;
    setLoading(true);
    setErrorMsg("");
    setStatusMsg("Fetching problem details from URL...");
    try {
      const res = await api.parseQuestionUrl(importUrl.trim());
      if (res?.question) {
        populateForm({ ...res.question, id: undefined });
        setStatusMsg("Problem imported! Review details & test cases below, then click Save Question.");
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to fetch problem from URL.");
      setStatusMsg("");
    } finally {
      setLoading(false);
    }
  };

  const normalizeInputValue = (val: any) => {
    if (val && typeof val === "object" && !Array.isArray(val) && !("__args__" in val)) {
      return { __args__: Object.values(val) };
    }
    return val;
  };

  const tryParseJsonValue = (raw: string): any => {
    const t = raw.trim();
    try {
      return JSON.parse(t);
    } catch {
      // Handle "nums = [2,7,11,15], target = 9" style
      const assignMatches = [...t.matchAll(/[A-Za-z_]\w*\s*=\s*(\[[^\]]*\]|\{[^}]*\}|"[^"]*"|-?\d+(?:\.\d+)?|true|false|null)/g)];
      if (assignMatches.length > 0) {
        const args = assignMatches.map((m) => {
          try {
            return JSON.parse(m[1]);
          } catch {
            return m[1];
          }
        });
        return args.length === 1 ? args[0] : { __args__: args };
      }
      return t;
    }
  };

  const handleBulkTestsUpload = async (file: File) => {
    setErrorMsg("");
    try {
      const rawText = (await file.text()).trim();
      const isJsonLike = file.name.toLowerCase().endsWith(".json") || rawText.startsWith("{") || rawText.startsWith("[") || /^"(testCases|test_cases|tests|cases)"\s*:/.test(rawText);

      let mapped: EditableTestCase[] = [];

      if (isJsonLike) {
        let candidate = rawText;
        if (/^"[A-Za-z0-9_]+"\s*:/.test(candidate)) {
          candidate = `{${candidate}}`;
        }
        candidate = candidate.replace(/,\s*([}\]])/g, "$1");
        const parsed = JSON.parse(candidate);
        const rawArray = Array.isArray(parsed)
          ? parsed
          : parsed?.test_cases || parsed?.testCases || parsed?.tests || parsed?.cases || parsed?.data;

        if (!Array.isArray(rawArray) || rawArray.length === 0) {
          setErrorMsg('JSON file must contain an array or "testCases" / "test_cases" array.');
          return;
        }

        mapped = rawArray.map((tc: any, idx: number) => {
          const rawIn = tc.input !== undefined ? tc.input : tc.inputs ?? tc.args ?? tc.params ?? tc.stdin ?? [];
          const rawOut = tc.expected !== undefined ? tc.expected : tc.expectedOutput ?? tc.expected_output ?? tc.output ?? tc.answer ?? tc.result ?? null;
          return {
            id: tc.id ?? idx + 1,
            name: String(tc.name || `case ${idx + 1}`),
            inputJson: JSON.stringify(normalizeInputValue(rawIn)),
            expectedJson: JSON.stringify(rawOut),
            note: String(tc.note || tc.explanation || ""),
          };
        });
      } else {
        // TXT auto-pattern detection:
        // 1) Input: ... / Output|Expected: ... blocks
        const ioBlocks = [...rawText.matchAll(/Input:\s*([^\n]+)\s*\n\s*(?:Expected|Output):\s*([^\n]+)/gi)];
        if (ioBlocks.length > 0) {
          mapped = ioBlocks.map((m, idx) => ({
            id: idx + 1,
            name: `case ${idx + 1}`,
            inputJson: JSON.stringify(tryParseJsonValue(m[1])),
            expectedJson: JSON.stringify(tryParseJsonValue(m[2])),
            note: "",
          }));
        } else {
          // 2) Arrow / pipe separated lines: "input -> expected" or "input | expected"
          const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && l !== "---");
          const arrowLines = lines.filter((l) => /\s*(?:->|=>|\|)\s*/.test(l));
          if (arrowLines.length > 0 && arrowLines.length === lines.length) {
            mapped = arrowLines.map((line, idx) => {
              const [lhs, rhs] = line.split(/\s*(?:->|=>|\|)\s*/, 2);
              return {
                id: idx + 1,
                name: `case ${idx + 1}`,
                inputJson: JSON.stringify(tryParseJsonValue(lhs)),
                expectedJson: JSON.stringify(tryParseJsonValue(rhs)),
                note: "",
              };
            });
          } else if (lines.length >= 2) {
            // 3) Alternating input / expected lines
            for (let i = 0; i + 1 < lines.length; i += 2) {
              mapped.push({
                id: mapped.length + 1,
                name: `case ${mapped.length + 1}`,
                inputJson: JSON.stringify(tryParseJsonValue(lines[i])),
                expectedJson: JSON.stringify(tryParseJsonValue(lines[i + 1])),
                note: "",
              });
            }
          }
        }
      }

      if (mapped.length === 0) {
        setErrorMsg("Could not auto-detect test cases from file. Supported: JSON (testCases/test_cases/array) or TXT (Input:/Output:, ->, or alternating lines).");
        return;
      }

      setTestCases(mapped);
      setStatusMsg(
        `Auto-detected ${mapped.length.toLocaleString()} test cases from ${file.name} (first 3 shown on Run, all ${mapped.length.toLocaleString()} checked on Submit).`
      );
    } catch {
      setErrorMsg("Could not parse test cases file. Check JSON syntax or TXT format.");
    }
  };

  const handleSaveCustom = async () => {
    setErrorMsg("");
    if (!title.trim()) {
      setErrorMsg("Please enter a question title.");
      return;
    }

    const parsedTests: any[] = [];
    for (let i = 0; i < testCases.length; i++) {
      const tc = testCases[i];
      try {
        parsedTests.push({
          id: i + 1,
          name: tc.name.trim() || `case ${i + 1}`,
          input: JSON.parse(tc.inputJson),
          expected: JSON.parse(tc.expectedJson),
          note: tc.note.trim(),
        });
      } catch {
        setErrorMsg(`Test case #${i + 1} (${tc.name}) has invalid JSON in Input or Expected.`);
        return;
      }
    }

    setLoading(true);
    try {
      const res = await api.saveQuestion({
        id: editingId,
        title: title.trim(),
        description: description.trim(),
        examples: examplesText.split("\n").map((s) => s.trim()).filter(Boolean),
        function_name: functionName.trim() || "solve",
        starter_python: starterPython,
        starter_js: starterJs,
        source: "custom",
        source_url: importUrl.trim(),
        test_cases: parsedTests,
      });
      await loadBank();
      setStatusMsg(`Saved "${title.trim()}" with ${parsedTests.length.toLocaleString()} test cases!`);
      if (onSelectQuestion && res?.question) {
        onSelectQuestion(res.question);
      }
      setTab("bank");
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to save question.");
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteQuestion(id);
      await loadBank();
    } catch {
      // ignore
    }
  };

  const visibleEditableCases = testCases.slice(0, 12);

  return (
    <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 16 }}>
          <div>
            <small style={{ color: "#17c3b2", fontFamily: "IBM Plex Mono, monospace", letterSpacing: "0.08em" }}>
              INTERVIEWER QUESTION BANK
            </small>
            <h2 style={{ margin: "4px 0 0", fontSize: 22 }}>Manage & Upload Coding Questions</h2>
          </div>
          {onClose && (
            <button
              type="button"
              className="qb-tab-btn"
              onClick={onClose}
              style={{ padding: "6px 12px" }}
            >
              ✕ Close
            </button>
          )}
        </div>

        <div className="qb-tab-bar">
          <button type="button" className={`qb-tab-btn ${tab === "bank" ? "active" : ""}`} onClick={() => setTab("bank")}>
            📚 Saved Bank ({questions.length})
          </button>
          <button type="button" className={`qb-tab-btn ${tab === "url" ? "active" : ""}`} onClick={() => setTab("url")}>
            🔗 Import URL (LeetCode / CodeChef / Codeforces)
          </button>
          <button type="button" className={`qb-tab-btn ${tab === "pdf" ? "active" : ""}`} onClick={() => setTab("pdf")}>
            📄 Upload PDF / TXT
          </button>
          <button
            type="button"
            className={`qb-tab-btn ${tab === "custom" ? "active" : ""}`}
            onClick={() => {
              setEditingId(undefined);
              setTitle("");
              setDescription("");
              setFunctionName("solve");
              setExamplesText("");
              setStarterPython("def solve(data):\n    # Write your solution here\n    pass\n");
              setStarterJs("function solve(data) {\n  // Write your solution here\n  return null;\n}\n");
              setTestCases([{ id: 1, name: "case 1", inputJson: "[]", expectedJson: "[]", note: "" }]);
              setTab("custom");
            }}
          >
            ✏️ Custom Question + JSON Tests
          </button>
        </div>

        {statusMsg && (
          <div className="staged-toast-badge" style={{ display: "block", marginBottom: 14, padding: "10px 14px" }}>
            {statusMsg}
          </div>
        )}
        {errorMsg && <div className="error" style={{ marginBottom: 14 }}>{errorMsg}</div>}

        {tab === "bank" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {questions.map((q) => (
              <div
                key={q.id}
                style={{
                  border: q.id === activeQuestionId ? "1px solid #17c3b2" : "1px solid #262b33",
                  borderRadius: 10,
                  padding: 16,
                  background: "rgba(255,255,255,0.02)",
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 16,
                  alignItems: "center",
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <b style={{ fontSize: 15 }}>{q.title}</b>
                    <span className="consent-badge gray">{(q.source || "custom").toUpperCase()}</span>
                    <span className="consent-badge teal">{(q.test_cases?.length || 0).toLocaleString()} TESTS</span>
                  </div>
                  <p style={{ margin: "6px 0 0", fontSize: 13, opacity: 0.8, lineHeight: 1.45 }}>
                    {q.description?.slice(0, 180)}{q.description?.length > 180 ? "..." : ""}
                  </p>
                </div>
                <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                    {onSelectQuestion && (
                    <Button
                      onClick={() => {
                        onSelectQuestion(q);
                        onClose?.();
                      }}
                    >
                      {q.id === activeQuestionId ? "Active ✓" : "Use Question →"}
                    </Button>
                  )}
                  <button type="button" className="qb-tab-btn" onClick={() => populateForm(q)}>
                    Edit
                  </button>
                  {q.id !== "default-merge-intervals" && (
                    <button type="button" className="qb-tab-btn" onClick={() => void handleDelete(q.id)}>
                      Delete
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === "url" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55, color: "#cbd5e1" }}>
              Paste a problem URL from <b>LeetCode</b> (<code>https://leetcode.com/problems/two-sum/</code>),{" "}
              <b>CodeChef</b> (<code>https://www.codechef.com/problems/TEST</code>), or{" "}
              <b>Codeforces</b> (<code>https://codeforces.com/problemset/problem/4/A</code>) to auto-extract problem details and starter code.
            </p>
            <div style={{ display: "flex", gap: 10 }}>
              <input
                type="url"
                className="nemotron-prompt-input"
                style={{ flex: 1 }}
                placeholder="https://leetcode.com/problems/two-sum/ or CodeChef / Codeforces URL"
                value={importUrl}
                onChange={(e) => setImportUrl(e.target.value)}
                disabled={loading}
              />
              <Button onClick={handleUrlImport} disabled={loading || !importUrl.trim()}>
                {loading ? "Fetching..." : "Auto-Fetch →"}
              </Button>
            </div>
          </div>
        )}

        {tab === "pdf" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <p style={{ margin: 0, fontSize: 13.5, color: "#cbd5e1" }}>
              Upload a <b>PDF or TXT/MD</b> file containing a coding interview question. Intervia automatically extracts and fills the title, description, function signature, starter code, and sample test cases.
            </p>
            <input
              type="file"
              accept=".pdf,.txt,.md"
              disabled={loading}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handlePdfUpload(f);
              }}
            />
          </div>
        )}

        {tab === "custom" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <label className="field">
              <small>PROBLEM TITLE</small>
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Two Sum" />
            </label>
            <label className="field">
              <small>PROBLEM DESCRIPTION</small>
              <textarea
                className="ai-note"
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe the problem statement and constraints..."
              />
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <label className="field">
                <small>FUNCTION NAME (PYTHON & JS)</small>
                <input value={functionName} onChange={(e) => setFunctionName(e.target.value)} placeholder="two_sum" />
              </label>
              <label className="field">
                <small>EXAMPLES (ONE PER LINE)</small>
                <input value={examplesText} onChange={(e) => setExamplesText(e.target.value)} placeholder="[2,7,11,15], 9 -> [0,1]" />
              </label>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <label className="field">
                <small>STARTER CODE (PYTHON)</small>
                <textarea className="ai-note" rows={4} value={starterPython} onChange={(e) => setStarterPython(e.target.value)} />
              </label>
              <label className="field">
                <small>STARTER CODE (JAVASCRIPT)</small>
                <textarea className="ai-note" rows={4} value={starterJs} onChange={(e) => setStarterJs(e.target.value)} />
              </label>
            </div>

            <div style={{ border: "1px solid #262b33", borderRadius: 10, padding: 14, background: "rgba(255,255,255,0.02)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 10 }}>
                <div>
                  <small style={{ color: "#17c3b2", fontFamily: "IBM Plex Mono, monospace" }}>
                    TEST CASES ({testCases.length.toLocaleString()} TOTAL · FIRST 3 SHOWN ON RUN · ALL CHECKED ON SUBMIT)
                  </small>
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <label className="qb-tab-btn" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    📁 Upload JSON / TXT Tests (1000s)
                    <input
                      type="file"
                      accept=".json,.txt,application/json,text/plain"
                      style={{ display: "none" }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleBulkTestsUpload(f);
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="qb-tab-btn"
                    onClick={() =>
                      setTestCases((prev) => [
                        ...prev,
                        { id: prev.length + 1, name: `case ${prev.length + 1}`, inputJson: "[]", expectedJson: "[]", note: "" },
                      ])
                    }
                  >
                    + Add Case
                  </button>
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {visibleEditableCases.map((tc, idx) => (
                  <div key={idx} style={{ display: "grid", gridTemplateColumns: "140px 1fr 1fr auto", gap: 8, alignItems: "center" }}>
                    <input
                      className="nemotron-prompt-input"
                      placeholder="name"
                      value={tc.name}
                      onChange={(e) => setTestCases((p) => p.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item)))}
                    />
                    <input
                      className="nemotron-prompt-input"
                      placeholder='Input JSON e.g. [[1,3],[2,6]]'
                      value={tc.inputJson}
                      onChange={(e) => setTestCases((p) => p.map((item, i) => (i === idx ? { ...item, inputJson: e.target.value } : item)))}
                    />
                    <input
                      className="nemotron-prompt-input"
                      placeholder='Expected JSON e.g. [[1,6]]'
                      value={tc.expectedJson}
                      onChange={(e) => setTestCases((p) => p.map((item, i) => (i === idx ? { ...item, expectedJson: e.target.value } : item)))}
                    />
                    <button
                      type="button"
                      className="qb-tab-btn"
                      onClick={() => setTestCases((p) => p.filter((_, i) => i !== idx))}
                    >
                      ✕
                    </button>
                  </div>
                ))}
                {testCases.length > 12 && (
                  <small style={{ color: "#94a3b8" }}>
                    + {(testCases.length - 12).toLocaleString()} more hidden test cases loaded and ready for Submit evaluation.
                  </small>
                )}
              </div>
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 6 }}>
              <Button secondary onClick={() => setTab("bank")}>Cancel</Button>
              <Button onClick={handleSaveCustom} disabled={loading}>
                {loading ? "Saving..." : `Save Question (${testCases.length.toLocaleString()} Tests) →`}
              </Button>
            </div>
          </div>
        )}
    </div>
  );
}
