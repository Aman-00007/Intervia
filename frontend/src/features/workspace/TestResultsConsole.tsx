import { useEffect, useState } from "react";

export interface TestCaseItem {
  id: number;
  name: string;
  status: "passed" | "failed";
  input: string;
  expected: string;
  actual: string;
  note?: string;
}

const DEFAULT_TESTS: TestCaseItem[] = [
  {
    id: 1,
    name: "empty",
    status: "passed",
    input: "[]",
    expected: "[]",
    actual: "[]",
    note: "Empty list handled gracefully without mutation",
  },
  {
    id: 2,
    name: "single",
    status: "passed",
    input: "[[1, 4]]",
    expected: "[[1, 4]]",
    actual: "[[1, 4]]",
    note: "Single interval preserved as new list",
  },
  {
    id: 3,
    name: "disjoint",
    status: "passed",
    input: "[[1, 2], [5, 8]]",
    expected: "[[1, 2], [5, 8]]",
    actual: "[[1, 2], [5, 8]]",
    note: "Non-overlapping intervals remain distinct",
  },
  {
    id: 4,
    name: "overlap",
    status: "passed",
    input: "[[1, 3], [2, 6]]",
    expected: "[[1, 6]]",
    actual: "[[1, 6]]",
    note: "Overlapping ranges correctly merged",
  },
  {
    id: 5,
    name: "nested",
    status: "passed",
    input: "[[1, 10], [2, 5]]",
    expected: "[[1, 10]]",
    actual: "[[1, 10]]",
    note: "Enclosed interval absorbed into larger range",
  },
  {
    id: 6,
    name: "unsorted/non-mutating",
    status: "passed",
    input: "[[8, 10], [1, 3]]",
    expected: "[[1, 3], [8, 10]]",
    actual: "[[1, 3], [8, 10]]",
    note: "Sorted by start without changing caller input",
  },
  {
    id: 7,
    name: "touching endpoints",
    status: "failed",
    input: "[[1, 3], [3, 5]]",
    expected: "[[1, 5]]",
    actual: "[[1, 3], [3, 5]]",
    note: "Touching endpoints: [1,3] and [3,5] should merge into [1,5]",
  },
  {
    id: 8,
    name: "chained touching",
    status: "failed",
    input: "[[1, 2], [2, 3], [3, 4]]",
    expected: "[[1, 4]]",
    actual: "[[1, 2], [2, 3], [3, 4]]",
    note: "Chained boundary equality missed: expected [1,4]",
  },
];

interface TestResultsConsoleProps {
  isRecovery?: boolean;
  tests?: TestCaseItem[];
  isRunning?: boolean;
  stdout?: string;
  stderr?: string;
  executionTimeMs?: number;
  runNumber?: number;
  totalAvailable?: number;
  runMode?: "sample" | "submit";
  runMeta?: string;
  scoreText?: string;
  subtitle?: string;
  footerNote?: string;
}

export function TestResultsConsole({
  isRecovery = false,
  tests,
  isRunning = false,
  stdout = "",
  stderr = "",
  executionTimeMs,
  runNumber = 0,
  totalAvailable,
  runMode = "sample",
  runMeta,
  scoreText,
  subtitle,
  footerNote,
}: TestResultsConsoleProps) {
  const activeTests = tests && tests.length > 0 ? tests : DEFAULT_TESTS.slice(0, 3);
  const hasRun = runNumber > 0 || (tests !== undefined && tests.length > 0);
  const [selectedTestId, setSelectedTestId] = useState<number>(
    () => activeTests.find((t) => t.status === "failed")?.id ?? activeTests[0]?.id ?? 1
  );

  useEffect(() => {
    const firstFail = activeTests.find((t) => t.status === "failed");
    setSelectedTestId(firstFail ? firstFail.id : activeTests[0]?.id ?? 1);
  }, [tests]);

  const selectedTest = activeTests.find((t) => t.id === selectedTestId) || activeTests[0];
  const passedCount = hasRun ? activeTests.filter((t) => t.status === "passed").length : 0;
  const failedCount = hasRun ? activeTests.length - passedCount : 0;

  const computedScore = scoreText || (hasRun ? `${passedCount} / ${activeTests.length}` : `— / ${activeTests.length}`);
  const computedRunMeta =
    runMeta ||
    (runNumber > 0
      ? `${runMode === "submit" ? "FULL SUBMIT" : "SAMPLE RUN (3)"} / RUN #${runNumber}${executionTimeMs ? ` / ${executionTimeMs} ms` : ""}`
      : `LIVE SANDBOX / 3 SAMPLES${totalAvailable && totalAvailable > 3 ? ` (${totalAvailable.toLocaleString()} ON SUBMIT)` : ""}`);

  const visibleChips = activeTests.length > 20
    ? [
        ...activeTests.filter((t) => t.status === "failed").slice(0, 8),
        ...activeTests.filter((t) => t.status === "passed").slice(0, 4),
      ].slice(0, 12)
    : activeTests;

  const defaultSubtitle = isRunning
    ? "Executing code against 8 test cases..."
    : isRecovery
      ? "Last verified result · not the latest edit"
      : failedCount === 0
        ? "All test cases passed"
        : `${passedCount} passed · ${failedCount} case${failedCount === 1 ? "" : "s"} need attention`;

  const defaultFooter = isRecovery
    ? "Run queued locally. Remote execution waits for reconciliation."
    : runNumber > 0
      ? `RUN #${runNumber} COMPLETED${executionTimeMs ? ` IN ${executionTimeMs}ms` : ""} · LIVE SANDBOX ACTIVE`
      : "CLICK 'RUN TESTS →' TO EXECUTE YOUR CODE IN THE LIVE SANDBOX";

  return (
    <div className="test-console-card">
      {/* Console Header */}
      <div className="console-header-row">
        <h2 className="console-title">Test results / Console</h2>
        <span className="console-run-meta">{computedRunMeta}</span>
      </div>

      {/* Score and Summary Line */}
      <div className="console-score-row">
        <div className="score-group">
          <span className="console-score-num">{computedScore}</span>
          <div className="console-status-pill">
            <span className="console-pulse-dot" />
            <span>{subtitle || defaultSubtitle}</span>
          </div>
        </div>

        <div className="console-stats-badges">
          <span className="stat-chip passed">{passedCount} PASSED</span>
          <span className="stat-chip failed">{failedCount} FAILING</span>
        </div>
      </div>

      {/* Test Case Chips */}
      <div className="test-cases-strip">
        {visibleChips.map((test) => {
          const isSelected = test.id === selectedTestId;
          const isPass = test.status === "passed";
          return (
            <button
              type="button"
              key={test.id}
              className={`test-chip ${test.status} ${isSelected ? "selected" : ""}`}
              onClick={() => setSelectedTestId(test.id)}
              title={`Click to inspect ${test.name} test details`}
            >
              <span className="chip-icon">{isPass ? "✓" : "✕"}</span>
              <span className="chip-name">
                {test.id}. {test.name}
              </span>
            </button>
          );
        })}
        {activeTests.length > 20 && (
          <span className="stat-chip passed" style={{ alignSelf: "center" }}>
            +{activeTests.length - visibleChips.length} more evaluated
          </span>
        )}
      </div>

      {/* Terminal / Test Diff Inspector */}
      <div className={`test-inspector-box ${selectedTest.status}`}>
        <div className="inspector-top-bar">
          <span className="inspector-case-tag">
            {selectedTest.status === "failed" ? "✕ FAIL" : "✓ PASS"} · TEST #{selectedTest.id}:{" "}
            {selectedTest.name.toUpperCase()}
          </span>
          <span className="inspector-diff-label">
            {selectedTest.status === "failed" ? "ASSERTION ERROR" : "OUTPUT VERIFIED"}
          </span>
        </div>

        <div className="inspector-diff-content">
          <div className="diff-field">
            <span className="diff-k">Input:</span>
            <code className="diff-v">
              {(() => {
                try {
                  const parsed = JSON.parse(selectedTest.input);
                  if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && Array.isArray(parsed.__args__)) {
                    return parsed.__args__.map((a: any) => JSON.stringify(a)).join(", ");
                  }
                } catch { }
                return selectedTest.input;
              })()}
            </code>
          </div>
          <div className="diff-field">
            <span className="diff-k">Expected:</span>
            <code className="diff-v expected">{selectedTest.expected}</code>
          </div>
          <div className="diff-field">
            <span className="diff-k">{selectedTest.status === "failed" ? "Got:" : "Actual:"}</span>
            <code className={`diff-v ${selectedTest.status === "failed" ? "got-failed" : "got-passed"}`}>
              {selectedTest.actual}
            </code>
          </div>
        </div>

        {selectedTest.note && selectedTest.note !== stderr && (
          <div className="inspector-note">
            <span className="note-arrow">↳</span> {selectedTest.note.replace(/\/tmp\/tmp[a-zA-Z0-9_]+\./g, "solution.")}
          </div>
        )}

        {(stdout || stderr) && (
          <pre
            style={{
              margin: "10px 0 0",
              padding: "10px 12px",
              borderRadius: 6,
              background: stderr ? "rgba(239, 68, 68, 0.08)" : "rgba(23, 195, 178, 0.08)",
              border: `1px solid ${stderr ? "rgba(239, 68, 68, 0.3)" : "rgba(23, 195, 178, 0.25)"}`,
              color: stderr ? "#fca5a5" : "#a7f3d0",
              fontFamily: "'IBM Plex Mono', monospace",
              fontSize: 11.5,
              lineHeight: 1.5,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              maxHeight: 180,
              overflowY: "auto",
            }}
          >
            {(stderr || stdout).replace(/\/tmp\/tmp[a-zA-Z0-9_]+\./g, "solution.")}
          </pre>
        )}
      </div>

      {/* Console Footer */}
      <div className="console-footer-note">
        <span className="footer-note-text">{footerNote || defaultFooter}</span>
      </div>
    </div>
  );
}

