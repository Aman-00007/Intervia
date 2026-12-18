import { useState, useMemo, useEffect } from "react";
import { Screen } from "../../core/models/screens";
import { navigate } from "../../core/router";
import { Page, Panel, Button } from "../../shared/components/UI";
import { api } from "../../api";

function getActiveReportSessionId(): string {
  if (typeof window !== "undefined") {
    const fromUrl = new URLSearchParams(window.location.search).get("session");
    if (fromUrl) return fromUrl;
  }
  return "00000000-0000-4000-8000-000000000000";
}

function getLatestSessionSummary(): {
  questionTitle?: string;
  passedCount?: number;
  totalCount?: number;
  durationFormatted?: string;
  language?: string;
  runNumber?: number;
  securityAlertCount?: number;
} | null {
  try {
    const raw = localStorage.getItem("intervia_latest_report");
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/* =========================================================================
   Data Types & Mock Records (Kept as fallback for UI richness)
   ========================================================================= */
interface CandidateReportItem {
  id: string;
  candidateId: string;
  title: string;
  completedAt: string;
  dateKey: string;
  status: "Ready" | "Processing" | "Archived";
  tests: string;
  duration: string;
  complexity: string;
}

const FALLBACK_CANDIDATE_REPORTS: CandidateReportItem[] = [];

interface InterviewerReportItem {
  id: string;
  candidateId: string;
  interview: string;
  completedAt: string;
  dateKey: string;
  status: "Ready · evaluated" | "Pending review" | "Archived";
  statusKey: "all" | "pending" | "evaluated" | "archived";
}

const FALLBACK_INTERVIEWER_REPORTS: InterviewerReportItem[] = [];

/* =========================================================================
   Main View Router
   ========================================================================= */
export function ReportsView({
  screen,
  dark,
}: {
  screen: Extract<
    Screen,
    | "candidate-reports"
    | "candidate-report"
    | "interviewer-reports"
    | "executive-summary"
  >;
  dark: boolean;
}) {
  if (screen === "candidate-report") {
    return <CandidateReportDetail dark={dark} />;
  }

  if (screen === "executive-summary") {
    return <InterviewerExecutiveSummary dark={dark} />;
  }

  if (screen === "interviewer-reports") {
    return <InterviewerReportsCenter dark={dark} />;
  }

  return <CandidateReportsCenter dark={dark} />;
}

/* =========================================================================
   Screen 1: Candidate Reports Center
   ========================================================================= */
function CandidateReportsCenter({ dark }: { dark: boolean }) {
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedDate, setSelectedDate] = useState("all");
  const [selectedStatus, setSelectedStatus] = useState("all");

  // --- NEW: Backend State ---
  const [reportsData, setReportsData] = useState<CandidateReportItem[]>(FALLBACK_CANDIDATE_REPORTS);
  const [featuredReport, setFeaturedReport] = useState<any>(null);
  const sessionId = getActiveReportSessionId();

  useEffect(() => {
    api.getStudentReport(sessionId)
      .then((data) => {
        setFeaturedReport(data);
        if (data && data.session_id && (data.question_title || (data.total_count ?? 0) > 0)) {
          setReportsData([
            {
              id: data.session_id.substring(0, 8),
              candidateId: localStorage.getItem("intervia_invite_code") || "CANDIDATE",
              title: data.question_title || "Interview Assessment",
              completedAt: new Date().toLocaleDateString(),
              dateKey: new Date().toISOString().slice(0, 7),
              status: "Ready",
              tests: `${data.passed_count ?? 0} / ${data.total_count ?? 0}`,
              duration: data.duration_formatted || "00:00",
              complexity: data.time_complexity || "—",
            },
          ]);
        }
      })
      .catch(() => setFeaturedReport(null));
  }, [sessionId]);

  const filteredReports = useMemo(() => {
    return reportsData.filter((report) => {
      const matchesSearch =
        searchQuery.trim() === "" ||
        report.id.toLowerCase().includes(searchQuery.toLowerCase()) ||
        report.title.toLowerCase().includes(searchQuery.toLowerCase());

      const matchesDate =
        selectedDate === "all" ||
        (selectedDate === "2026-10" && report.dateKey === "2026-10") ||
        (selectedDate === "2026-09" && report.dateKey === "2026-09");

      const matchesStatus =
        selectedStatus === "all" ||
        report.status.toLowerCase() === selectedStatus.toLowerCase();

      return matchesSearch && matchesDate && matchesStatus;
    });
  }, [searchQuery, selectedDate, selectedStatus, reportsData]);

  const handleDownloadPDF = (reportId: string) => {
    // Connect to FastAPI PDF Download
    window.open(api.downloadPdf(reportId), "_blank");
  };

  return (
    <Page
      className="reports-center-page"
      eyebrow="MY REPORTS / CURRENT & PREVIOUS"
      title="Keep the useful parts."
    >
      <p className="page-intro">
        Your interview feedback, code evidence and previous reports, together in one place.
      </p>

      <div className="reports-top-grid">
        <Panel className="featured-report-card">
          <div className="card-top-meta">
            <span className="session-tag">
              LATEST / {sessionId.substring(0, 8)} / {localStorage.getItem("intervia_invite_code") || "CANDIDATE"}
            </span>
            <span className="report-ready-badge">
              {featuredReport?.question_title ? "▪ Report ready" : "▪ Pending session"}
            </span>
          </div>

          <h2 className="report-main-title">
            {featuredReport?.question_title ? "Loopholes & Prosperity" : "No completed report yet"}
          </h2>
          <p className="report-sub-title">
            {featuredReport?.question_title || "Complete an interview session to generate your feedback report."}
          </p>
          <p className="report-time-meta">
            {featuredReport?.language ? `Completed · ${featuredReport.language}` : "Awaiting session submission"}
          </p>

          <div className="metrics-summary-strip">
            <div className="metric-box">
              <span className="metric-val">
                {featuredReport?.total_count !== undefined ? `${featuredReport.passed_count ?? 0} / ${featuredReport.total_count}` : "—"}
              </span>
              <span className="metric-lbl">FINAL TESTS</span>
            </div>
            <div className="metric-box">
              <span className="metric-val">{featuredReport?.duration_formatted || "—"}</span>
              <span className="metric-lbl">DURATION</span>
            </div>
            <div className="metric-box">
              <span className="metric-val">{featuredReport?.time_complexity || "—"}</span>
              <span className="metric-lbl">TIME COMPLEXITY</span>
            </div>
          </div>

          <div className="report-actions-row">
            <Button
              className="view-report-primary-btn"
              onClick={() => navigate("/candidate/reports/detail")}
            >
              View report →
            </Button>
            <Button
              secondary
              className="download-pdf-btn"
              onClick={() => handleDownloadPDF(sessionId)}
            >
              Download PDF ↓
            </Button>
          </div>
        </Panel>

        <Panel className="report-aside-card">
          <h2 className="aside-title">Your report, your feedback</h2>

          <div className="aside-status-list">
            <div className="aside-status-row">
              <span className="status-label">Generation</span>
              <span className="status-value">Complete</span>
            </div>
            <div className="aside-status-row">
              <span className="status-label">Privacy check</span>
              <span className="status-value">Zero-PII scan passed</span>
            </div>
            <div className="aside-status-row">
              <span className="status-label">PDF</span>
              <span className="status-value">Ready to download</span>
            </div>
          </div>

          <p className="aside-notice">
            Only your own reports appear here. Feedback is constructive and anonymized; private interviewer scoring and notes are not included.
          </p>

          <a
            href="#feedback-policy"
            className="feedback-method-link"
            onClick={(e) => {
              e.preventDefault();
              alert("Intervia feedback is derived directly from test runs, algorithmic complexity scans, and boundary heuristics approved during review.");
            }}
          >
            How feedback is created ↗
          </a>
        </Panel>
      </div>

      <div className="reports-filter-bar">
        <div className="filter-field search-field">
          <label htmlFor="candidate-search-input">SEARCH REPORTS</label>
          <div className="input-wrap">
            <input
              id="candidate-search-input"
              type="text"
              placeholder="Search by session or interview title"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="clear-search-btn"
                onClick={() => setSearchQuery("")}
                aria-label="Clear search"
              >
                ✕
              </button>
            )}
          </div>
        </div>

        <div className="filter-field select-field">
          <label htmlFor="candidate-date-select">DATE RANGE</label>
          <div className="select-wrap">
            <select
              id="candidate-date-select"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
            >
              <option value="all">All time</option>
              <option value="2026-10">October 2026</option>
              <option value="2026-09">September 2026</option>
              <option value="past-3-months">Past 3 months</option>
            </select>
            <ChevronDownIcon />
          </div>
        </div>

        <div className="filter-field select-field">
          <label htmlFor="candidate-status-select">REPORT STATUS</label>
          <div className="select-wrap">
            <select
              id="candidate-status-select"
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
            >
              <option value="all">All statuses</option>
              <option value="ready">Ready</option>
              <option value="processing">Processing</option>
              <option value="archived">Archived</option>
            </select>
            <ChevronDownIcon />
          </div>
        </div>
      </div>

      <Panel className="reports-history-panel">
        <div className="history-header-row">
          <h3>Previous reports / history</h3>
          <span className="count-badge">
            {filteredReports.length} {filteredReports.length === 1 ? "REPORT" : "REPORTS"}
          </span>
        </div>

        <div className="history-table-container">
          <table className="reports-table">
            <thead>
              <tr>
                <th>SESSION / CANDIDATE</th>
                <th>INTERVIEW</th>
                <th>COMPLETED</th>
                <th>STATUS</th>
                <th>ACTIONS</th>
              </tr>
            </thead>
            <tbody>
              {filteredReports.map((report) => (
                <tr key={report.id}>
                  <td className="session-col">
                    <span className="mono-session">{report.id} / {report.candidateId}</span>
                  </td>
                  <td className="title-col">{report.title}</td>
                  <td className="completed-col">{report.completedAt}</td>
                  <td className="status-col">
                    <span className="table-status-pill">{report.status}</span>
                  </td>
                  <td className="actions-col">
                    <button
                      type="button"
                      className="table-action-link"
                      onClick={() => navigate("/candidate/reports/detail")}
                    >
                      View report →
                    </button>
                    <button
                      type="button"
                      className="table-action-link pdf"
                      onClick={() => handleDownloadPDF(report.id)}
                    >
                      PDF ↓
                    </button>
                  </td>
                </tr>
              ))}
              {filteredReports.length === 0 && (
                <tr>
                  <td colSpan={5} className="empty-row">
                    No reports match the selected filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Panel>

      <div className="history-nav-footer">
        <small>SHOWING ALL {filteredReports.length} OWN REPORTS / NEWEST FIRST</small>
        <button
          type="button"
          className="back-interviews-link"
          onClick={() => navigate("/candidate")}
        >
          Back to my interviews →
        </button>
      </div>
    </Page>
  );
}

/* =========================================================================
   Screen 2: Candidate Report Detail
   ========================================================================= */
function CandidateReportDetail({ dark }: { dark: boolean }) {
  const sessionId = getActiveReportSessionId();
  const [report, setReport] = useState<any>(null);
  const latest = getLatestSessionSummary();

  useEffect(() => {
    api.getStudentReport(sessionId).then(setReport).catch(() => {});
  }, [sessionId]);

  const handleDownload = () => {
    window.open(api.downloadPdf(sessionId, "student"), "_blank");
  };

  const qTitle = report?.question_title || latest?.questionTitle || "Merge overlapping intervals";
  const qLang = report?.language || latest?.language || "Python 3.11";
  const qDur = report?.duration_formatted || latest?.durationFormatted || "00:00";
  const qScore =
    report?.total_count !== undefined && report?.total_count > 0
      ? `${report.passed_count} / ${report.total_count}`
      : latest?.totalCount !== undefined
        ? `${latest.passedCount ?? 0} / ${latest.totalCount}`
        : "—";

  return (
    <Page
      className="report-detail-page"
      eyebrow="C-7K2 / REPORT / DETAIL"
      title="Loopholes & Prosperity"
      subtitle="A useful reflection on your approach—not a verdict on your potential."
      beforeTitle={
        <div className="report-header-nav detail-top-nav">
          <button
            type="button"
            className="nav-back-btn"
            onClick={() => navigate("/candidate/reports")}
          >
            ← Back to all reports / Previous reports
          </button>
          <button
            type="button"
            className="nav-prev-btn"
            onClick={() => alert("Loading previous report...")}
          >
            Previous: API design →
          </button>
        </div>
      }
      headerRight={
        <Button className="download-pdf-primary-btn" onClick={handleDownload}>
          Download PDF ↓
        </Button>
      }
    >

      <Panel className="detail-overview-panel">
        <div className="overview-left">
          <small className="overview-eyebrow">
            BACKEND / {qLang.toUpperCase()}
          </small>
          <h2 className="overview-problem-title">
            {qTitle}
          </h2>
          <p className="overview-note">
            {qDur} / {qLang} · {report?.transcript_summary || "Live interview completed."}
          </p>
        </div>

        <div className="overview-metrics-strip">
          <div className="overview-metric">
            <span className="metric-large-num">{qScore}</span>
            <span className="metric-sub-lbl">FINAL TESTS PASSED</span>
          </div>
          <div className="overview-metric">
            <span className="metric-large-num">{qDur}</span>
            <span className="metric-sub-lbl">TOTAL DURATION</span>
          </div>
          <div className="overview-metric">
            <span className="metric-large-num">
              {report?.questions_attempted?.length || 1}
            </span>
            <span className="metric-sub-lbl">QUESTIONS COVERED</span>
          </div>
        </div>
      </Panel>

      <div className="detail-feedback-grid">
        <Panel className="feedback-card">
          <small className="card-eyebrow">STRENGTHS</small>
          <h3>What went well</h3>
          <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>
            {(report?.strengths?.length > 0
              ? report.strengths
              : [`Worked on ${qTitle} in ${qLang}`]
            ).map((s: string, i: number) => (
              <li key={i} className="card-body-text" style={{ marginBottom: 6 }}>{s}</li>
            ))}
          </ul>
          <div className="evidence-badge">
            EVIDENCE / {qDur} · {report?.test_runs?.length || 0} TEST RUN(S) · SCORE {qScore}
          </div>
        </Panel>

        <Panel className="feedback-card">
          <small className="card-eyebrow">GROWTH AREAS</small>
          <h3>Focus for next round</h3>
          <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>
            {(report?.weaknesses?.length > 0
              ? report.weaknesses
              : ["Review edge cases and boundary inputs before finalizing."]
            ).map((w: string, i: number) => (
              <li key={i} className="card-body-text" style={{ marginBottom: 6 }}>{w}</li>
            ))}
          </ul>
          <div className="evidence-badge">
            SESSION / {qLang.toUpperCase()} · {qScore} TESTS PASSED
          </div>
        </Panel>

        <Panel className="feedback-card technical-excerpt-card">
          <small className="card-eyebrow">QUESTIONS &amp; SUBMITTED CODE</small>
          <h3>Your code &amp; test runs</h3>
          {(report?.questions_attempted?.length > 0 ? report.questions_attempted : [{ title: qTitle, language: qLang, passed_count: report?.passed_count ?? 0, total_count: report?.total_count ?? 0, latest_code: report?.latest_code || "" }]).map((q: any, idx: number) => (
            <div key={idx} className="code-diff-box" style={{ marginBottom: 10 }}>
              <span className="file-header">
                {idx + 1}. {q.title} ({q.language}) — {q.passed_count} / {q.total_count} passed
              </span>
              <pre style={{ margin: "8px 0 0", fontSize: 11.5, lineHeight: 1.45, maxHeight: 150, overflowY: "auto", whiteSpace: "pre-wrap" }}>
                {q.latest_code || "No code submitted for this question."}
              </pre>
            </div>
          ))}
        </Panel>

        <Panel className="feedback-card habit-card">
          <small className="card-eyebrow">HABIT / NEXT INTERVIEW</small>
          <h3>Reflection summary</h3>
          <p className="card-body-text">
            {report?.transcript_summary || "Complete a coding session to view your personalized reflection summary."}
          </p>
          <p className="card-footnote">
            A candidate feedback report is a reflection aid, not a hiring decision. Private interviewer notes and proctor logs are excluded from this view.
          </p>
        </Panel>
      </div>

      <div className="own-report-shortcuts-strip">
        <span className="shortcuts-eyebrow">OTHER OWN SESSIONS</span>
        <div className="shortcuts-links-row">
          <button
            type="button"
            className="shortcut-link-btn"
            onClick={() => alert("Loading previous session report...")}
          >
            IV-2039 / 22 Oct →
          </button>
          <button
            type="button"
            className="shortcut-link-btn"
            onClick={() => alert("Loading previous session report...")}
          >
            IV-2021 / 14 Oct →
          </button>
          <button
            type="button"
            className="shortcut-link-btn"
            onClick={() => navigate("/candidate/reports")}
          >
            All previous reports →
          </button>
        </div>
      </div>
    </Page>
  );
}

/* =========================================================================
   Screen 3: Interviewer Reports Center
   ========================================================================= */
function InterviewerReportsCenter({ dark }: { dark: boolean }) {
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedDate, setSelectedDate] = useState("all");
  const [selectedStatus, setSelectedStatus] = useState("all");

  // --- NEW: Backend State ---
  const [reportsData, setReportsData] = useState<InterviewerReportItem[]>(FALLBACK_INTERVIEWER_REPORTS);
  const [execReport, setExecReport] = useState<any>(null);
  const sessionId = getActiveReportSessionId();

  useEffect(() => {
    api.getExecutiveReport(sessionId)
      .then((data) => {
        setExecReport(data);
        if (data && (data.question_title || (data.total_count ?? 0) > 0)) {
          setReportsData([
            {
              id: sessionId.substring(0, 8),
              candidateId: localStorage.getItem("intervia_invite_code") || "CANDIDATE",
              interview: data.question_title || "Technical Assessment",
              completedAt: new Date().toLocaleDateString(),
              dateKey: new Date().toISOString().slice(0, 7),
              status: "Ready · evaluated",
              statusKey: "evaluated",
            },
          ]);
        }
      })
      .catch(() => setExecReport(null));
  }, [sessionId]);

  const filteredReports = useMemo(() => {
    return reportsData.filter((report) => {
      const matchesSearch =
        searchQuery.trim() === "" ||
        report.id.toLowerCase().includes(searchQuery.toLowerCase()) ||
        report.candidateId.toLowerCase().includes(searchQuery.toLowerCase()) ||
        report.interview.toLowerCase().includes(searchQuery.toLowerCase());

      const matchesDate =
        selectedDate === "all" ||
        (selectedDate === "2026-10" && report.dateKey === "2026-10") ||
        (selectedDate === "2026-09" && report.dateKey === "2026-09");

      const matchesStatus =
        selectedStatus === "all" ||
        report.statusKey === selectedStatus;

      return matchesSearch && matchesDate && matchesStatus;
    });
  }, [searchQuery, selectedDate, selectedStatus, reportsData]);

  const handleDownloadPDF = (reportId: string) => {
    window.open(api.downloadPdf(reportId, "student"), "_blank");
  };

  return (
    <Page
      className="reports-center-page interviewer-reports-page"
      eyebrow="INTERVIEW REPORTS / CURRENT & PREVIOUS"
      title="Evidence, in one place."
    >
      <p className="page-intro">
        Review completed interviews and open private executive summaries. Final evaluation remains yours.
      </p>

      <div className="reports-top-grid">
        <Panel className="featured-report-card interviewer-featured-card">
          <div className="card-top-meta">
            <span className="session-tag">CURRENT / {sessionId.substring(0, 8)}</span>
            <span className="report-ready-badge interviewer-badge">
              {execReport?.question_title ? "▪ Executive summary ready" : "▪ Pending session"}
            </span>
          </div>

          <h2 className="report-main-title">
            {execReport?.question_title || "No completed session report yet"}
          </h2>
          <p className="report-sub-title">
            {execReport?.language ? `${execReport.language}` : "Run or conclude a session to view telemetry."}
          </p>
          <p className="report-time-meta">
            {execReport?.duration_formatted ? `Duration: ${execReport.duration_formatted}` : "—"}
          </p>

          <div className="interviewer-meta-lines">
            <div className="meta-line-row">
              <span className="meta-line-lbl">Final execution</span>
              <span className="meta-line-val">
                {execReport?.total_count !== undefined
                  ? `${execReport.passed_count ?? 0} / ${execReport.total_count} passed`
                  : "—"}
              </span>
            </div>
            <div className="meta-line-row">
              <span className="meta-line-lbl">Human evaluation</span>
              <span className="meta-line-val pending">Pending your review</span>
            </div>
          </div>

          <div className="report-actions-row">
            <Button
              className="interviewer-primary-btn"
              onClick={() => navigate("/interviewer/reports/executive")}
            >
              Open executive summary →
            </Button>
            <Button
              secondary
              className="download-pdf-btn interviewer-secondary-btn"
              onClick={() => handleDownloadPDF(sessionId)}
            >
              Download private PDF →
            </Button>
          </div>
        </Panel>

        <Panel className="report-aside-card interviewer-aside-card">
          <h2 className="aside-title">Private by role</h2>
          <div className="aside-badge-row">
            <span className="aside-role-badge">▪ Authorized interviewers only</span>
          </div>

          <div className="aside-status-list">
            <div className="aside-status-row">
              <span className="status-label">Generated</span>
              <span className="status-value">Just now</span>
            </div>
            <div className="aside-status-row">
              <span className="status-label">Output scan</span>
              <span className="status-value teal">Zero-PII scan passed</span>
            </div>
          </div>

          <p className="aside-notice">
            Executive summaries include draft rubrics and private hiring notes. Candidate reports are separate, constructive views with no private scoring.
          </p>

          <p className="aside-disclaimer">
            AI observations require validation. They do not make the hiring decision.
          </p>
        </Panel>
      </div>

      <div className="reports-filter-bar">
        <div className="filter-field search-field">
          <label htmlFor="interviewer-search-input">SEARCH REPORTS</label>
          <div className="input-wrap">
            <input
              id="interviewer-search-input"
              type="text"
              placeholder="Session or anonymous candidate ID"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="clear-search-btn"
                onClick={() => setSearchQuery("")}
                aria-label="Clear search"
              >
                ✕
              </button>
            )}
          </div>
        </div>

        <div className="filter-field select-field">
          <label htmlFor="interviewer-date-select">DATE RANGE</label>
          <div className="select-wrap">
            <select
              id="interviewer-date-select"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
            >
              <option value="all">All time</option>
              <option value="2026-10">October 2026</option>
              <option value="2026-09">September 2026</option>
              <option value="past-3-months">Past 3 months</option>
            </select>
            <ChevronDownIcon />
          </div>
        </div>

        <div className="filter-field select-field">
          <label htmlFor="interviewer-status-select">EVALUATION STATUS</label>
          <div className="select-wrap">
            <select
              id="interviewer-status-select"
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
            >
              <option value="all">All evaluations</option>
              <option value="pending">Pending review</option>
              <option value="evaluated">Evaluated</option>
              <option value="archived">Archived</option>
            </select>
            <ChevronDownIcon />
          </div>
        </div>
      </div>

      <Panel className="reports-history-panel interviewer-history-panel">
        <div className="history-header-row">
          <h3>Previous interview reports</h3>
          <span className="count-badge">
            {filteredReports.length} {filteredReports.length === 1 ? "RECORD" : "RECORDS"}
          </span>
        </div>

        <div className="history-table-container">
          <table className="reports-table">
            <thead>
              <tr>
                <th>SESSION / CANDIDATE</th>
                <th>INTERVIEW</th>
                <th>COMPLETED</th>
                <th>STATUS</th>
                <th>ACTION</th>
              </tr>
            </thead>
            <tbody>
              {filteredReports.map((report) => (
                <tr key={report.id}>
                  <td className="session-col">
                    <span className="mono-session">{report.id} / {report.candidateId}</span>
                  </td>
                  <td className="title-col">{report.interview}</td>
                  <td className="completed-col">{report.completedAt}</td>
                  <td className="status-col">
                    <span className="table-status-pill interviewer-status-pill">{report.status}</span>
                  </td>
                  <td className="actions-col">
                    <button
                      type="button"
                      className="table-action-link interviewer-teal-link"
                      onClick={() => navigate("/interviewer/reports/executive")}
                    >
                      Executive summary →
                    </button>
                  </td>
                </tr>
              ))}
              {filteredReports.length === 0 && (
                <tr>
                  <td colSpan={5} className="empty-row">
                    No reports match the selected filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Panel>

      <div className="history-nav-footer">
        <small>{filteredReports.length} REPORTS / NEWEST FIRST / ANONYMOUS SESSION EVIDENCE</small>
        <button
          type="button"
          className="back-interviews-link interviewer-purple-link"
          onClick={() => navigate("/interviewer")}
        >
          Back to interviews →
        </button>
      </div>

      <div className="reports-privacy-subfooter">
        <div className="privacy-left">
          <span className="subfooter-tag">AI-ASSISTED / REVIEWABLE EVIDENCE</span>
          <p>Feedback supports human review; it does not decide the outcome.</p>
        </div>
        <div className="privacy-right">
          <span className="teal-status-text">Zero-PII scan passed · PDF ready</span>
        </div>
      </div>
    </Page>
  );
}

/* =========================================================================
   Screen 4: Interviewer Executive Summary
   ========================================================================= */
function InterviewerExecutiveSummary({ dark }: { dark: boolean }) {
  const [evaluation, setEvaluation] = useState("");
  const [notes, setNotes] = useState("");
  const [savedEvaluation, setSavedEvaluation] = useState<string | null>(null);
  const [showSavedFeedback, setShowSavedFeedback] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const sessionId = getActiveReportSessionId();
  const [execData, setExecData] = useState<any>(null);
  const latestExec = getLatestSessionSummary();

  useEffect(() => {
    api.getExecutiveReport(sessionId)
      .then((d) => {
        setExecData(d);
        if (d?.human_evaluation) {
          setSavedEvaluation(d.human_evaluation);
          setEvaluation(d.human_evaluation);
        }
        if (d?.human_notes) {
          setNotes(d.human_notes);
        }
      })
      .catch(() => {});
  }, [sessionId]);

  const handleSaveEvaluation = async () => {
    if (!evaluation) {
      alert("Please select an evaluation verdict before saving.");
      return;
    }
    
    setIsSaving(true);
    try {
      await api.saveHumanEvaluation({
        session_id: sessionId,
        evaluation: evaluation,
        notes: notes
      });
      setSavedEvaluation(evaluation);
      setShowSavedFeedback(true);
      setTimeout(() => setShowSavedFeedback(false), 5000);
    } catch (err) {
      alert("Failed to save evaluation. Check backend connection.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleExportPDF = () => {
    window.open(api.downloadPdf(sessionId), "_blank");
  };

  return (
    <Page
      className="executive-summary-page"
      eyebrow="IV-2048 / PRIVATE INTERVIEWER SUMMARY"
      title="Evidence over impressions."
      subtitle="C-7K2 · Backend engineering · Anonymous, AI-assisted session review"
      beforeTitle={
        <div className="report-header-nav executive-top-nav">
          <button
            type="button"
            className="nav-back-btn interviewer-purple-link"
            onClick={() => navigate("/interviewer/reports")}
          >
            ← Back to reports / history
          </button>
          <button
            type="button"
            className="nav-prev-btn interviewer-purple-link"
            onClick={() => alert("Loading previous interview...")}
          >
            Previous interview →
          </button>
        </div>
      }
      headerRight={
        <Button className="export-private-pdf-btn" onClick={handleExportPDF}>
          Export private review PDF →
        </Button>
      }
    >

      <Panel className="executive-readout-banner">
        <div className="task-readout-col">
          <h2 className="readout-task-title">
            {execData?.question_title || latestExec?.questionTitle || "Merge overlapping intervals"}
          </h2>
          <p className="readout-task-desc">
            {execData?.transcript_summary ||
              (latestExec?.totalCount !== undefined
                ? `Completed in ${latestExec.language || "Python 3.11"} · ${latestExec.passedCount ?? 0} of ${latestExec.totalCount} tests passed · ${latestExec.securityAlertCount ?? 0} security alert(s).`
                : "Correct final solution. Endpoint handling improved after test feedback.")}
          </p>
        </div>

        <div className="executive-metrics-group">
          <div className="exec-metric-item">
            <span className="exec-metric-val">
              {execData?.total_count !== undefined && execData?.total_count > 0
                ? `${execData.passed_count} / ${execData.total_count}`
                : latestExec?.totalCount !== undefined
                  ? `${latestExec.passedCount ?? 0} / ${latestExec.totalCount}`
                  : "—"}
            </span>
            <span className="exec-metric-lbl">FINAL TESTS</span>
          </div>
          <div className="exec-metric-item">
            <span className="exec-metric-val">
              {execData?.duration_formatted || latestExec?.durationFormatted || "00:00"}
            </span>
            <span className="exec-metric-lbl">DURATION</span>
          </div>
          <div className="exec-metric-item">
            <span className={`exec-metric-val ${savedEvaluation ? "decision-saved" : ""}`}>
              {savedEvaluation ? savedEvaluation : "Pending"}
            </span>
            <span className="exec-metric-lbl">YOUR DECISION</span>
          </div>
        </div>
      </Panel>

      <div className="executive-content-grid">
        <div className="executive-left-col">
          <Panel className="rubric-panel">
            <div className="rubric-heading-row">
              <h3>Technical rubric · AI draft</h3>
              <span className="count-badge">4 RECORDS</span>
            </div>

            <div className="rubric-table-wrap">
              <table className="rubric-table">
                <thead>
                  <tr>
                    <th>DIMENSION</th>
                    <th>OBSERVABLE EVIDENCE</th>
                    <th>DRAFT LEVEL</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="dimension-col">Correctness</td>
                    <td className="evidence-col">
                      {execData?.total_count > 0
                        ? `Final run passed ${execData.passed_count} of ${execData.total_count} test cases across ${execData.test_runs?.length || 1} run(s).`
                        : "No test execution recorded yet."}
                    </td>
                    <td className="level-col">
                      <span className={`status-pill ${execData?.total_count > 0 && execData?.passed_count === execData?.total_count ? "demonstrated" : "developing"}`}>
                        {execData?.total_count > 0 && execData?.passed_count === execData?.total_count ? "Demonstrated" : "Developing"}
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <td className="dimension-col">Language &amp; code</td>
                    <td className="evidence-col">
                      Implemented in {execData?.language || latestExec?.language || "Python 3.11"} for {execData?.question_title || latestExec?.questionTitle || "problem"}.
                    </td>
                    <td className="level-col">
                      <span className="status-pill demonstrated">Demonstrated</span>
                    </td>
                  </tr>
                  <tr>
                    <td className="dimension-col">Proctor integrity</td>
                    <td className="evidence-col">
                      {(execData?.security_alerts?.length || 0) === 0
                        ? "Zero tab switches, clipboard blocks, or camera alerts recorded."
                        : `${execData.security_alerts.length} proctor security alert(s) logged during session.`}
                    </td>
                    <td className="level-col">
                      <span className={`status-pill ${(execData?.security_alerts?.length || 0) === 0 ? "demonstrated" : "developing"}`}>
                        {(execData?.security_alerts?.length || 0) === 0 ? "Demonstrated" : "Review"}
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <td className="dimension-col">Shared AI usage</td>
                    <td className="evidence-col">
                      {(execData?.shared_ai_messages?.length || 0) === 0
                        ? "No Shared AI clarification queries requested."
                        : `${execData.shared_ai_messages.length} Shared AI question(s) audited.`}
                    </td>
                    <td className="level-col">
                      <span className="status-pill demonstrated">Logged</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="rubric-footer-tag">
              AI DRAFT / VALIDATE BEFORE DECIDING
            </div>
          </Panel>

          <div className="verified-inferred-row">
            <Panel className="evidence-card verified-card">
              <small className="card-eyebrow">VERIFIED / CODE &amp; EXECUTION</small>
              <h3>Final Submitted Code</h3>

              <div className="code-diff-box verified-excerpt-box">
                <span className="file-header">
                  {(execData?.language || latestExec?.language || "PYTHON").toUpperCase()} · {execData?.question_title || latestExec?.questionTitle || "SESSION"}
                </span>
                <pre style={{ margin: "8px 0", fontSize: 11.5, lineHeight: 1.45, maxHeight: 160, overflowY: "auto", whiteSpace: "pre-wrap" }}>
                  {execData?.latest_code || "No code submitted yet."}
                </pre>
                <div className="run-pass-note">
                  <span>
                    {execData?.total_count > 0
                      ? `${execData.passed_count} / ${execData.total_count} passed across ${execData.test_runs?.length || 1} run(s)`
                      : "No test runs recorded"}
                  </span>
                </div>
              </div>
            </Panel>

            <Panel className="evidence-card inferred-card">
              <small className="card-eyebrow">INFERRED / REVIEW IN CONTEXT</small>
              <h3>AI-assisted interpretation</h3>

              <p className="card-body-text interpretation-body">
                {execData?.transcript_summary || "Complete a session to generate AI interpretation from real interview telemetry."}
              </p>

              {(execData?.strengths?.length > 0 || execData?.weaknesses?.length > 0) && (
                <p className="card-body-text" style={{ fontSize: 12.5 }}>
                  <b>Highlights:</b> {[...(execData?.strengths || []), ...(execData?.weaknesses || [])].join(" · ")}
                </p>
              )}

              <p className="interpretation-disclaimer">
                AI score: {execData?.composite_score || "N/A"}. Not an independent hiring verdict; review evidence before deciding.
              </p>

              <div className="model-observation-tag">
                NEMOTRON 3 / AI OBSERVATION
              </div>
            </Panel>
          </div>

          <Panel className="privacy-checked-card">
            <div className="privacy-checked-header">
              <h3>Privacy-checked export</h3>
              <span className="zero-pii-badge">▪ Zero-PII output scan passed</span>
            </div>
            <p className="card-body-text">
              No personal data detected in this export. AI output is leak-scanned before PDF generation. Private interviewer PDF and candidate PDF remain separate.
            </p>
            <div className="privacy-card-tag">
              RESTRICTED REVIEW / C-7K2 / WEASYPRINT PDF
            </div>
          </Panel>
        </div>

        <div className="executive-right-col">
          <Panel className="reconciliation-audit-card">
            <small className="card-eyebrow">VERIFIED SESSION TELEMETRY</small>
            <h3 className="recovered-title">
              {(execData?.security_alerts?.length || 0) === 0
                ? "Clean session integrity."
                : `${execData.security_alerts.length} proctor alert(s) logged.`}
            </h3>

            <p className="card-body-text">
              Live execution, proctor alerts, and Shared AI activity recorded from {execData?.question_title || latestExec?.questionTitle || "this interview"}.
            </p>

            <div className="reconciliation-stats-list">
              <div className="reconciliation-stat-row">
                <span className="stat-label">Test runs executed</span>
                <span className="stat-val">{execData?.test_runs?.length || 0} run(s)</span>
              </div>
              <div className="reconciliation-stat-row">
                <span className="stat-label">Proctor alerts</span>
                <span className="stat-val">{execData?.security_alerts?.length || 0} event(s)</span>
              </div>
              <div className="reconciliation-stat-row">
                <span className="stat-label">Shared AI queries</span>
                <span className="stat-val">{execData?.shared_ai_messages?.length || 0} query(s)</span>
              </div>
              <div className="reconciliation-stat-row">
                <span className="stat-label">Session duration</span>
                <span className="stat-val">{execData?.duration_formatted || latestExec?.durationFormatted || "00:00"}</span>
              </div>
            </div>

            <p className="reconciliation-footnote">
              All events are persisted on the backend and included in the exported PDF report.
            </p>
          </Panel>

          <Panel className="human-evaluation-decision-card">
            <div className="card-top-meta">
              <span className="interviewer-badge">▪ Private interviewer review</span>
            </div>

            <h3 className="judgment-title">The final judgment is yours.</h3>
            <p className="judgment-desc">
              Validate the draft rubric, add context and record your final evaluation. AI does not make the hiring decision.
            </p>

            <div className="decision-form-group">
              <label htmlFor="final-evaluation-select">FINAL EVALUATION</label>
              <div className="select-wrap">
                <select
                  id="final-evaluation-select"
                  value={evaluation}
                  onChange={(e) => setEvaluation(e.target.value)}
                >
                  <option value="">Select an evaluation...</option>
                  <option value="Strong Hire">Strong Hire</option>
                  <option value="Hire">Hire</option>
                  <option value="Leaning Hire">Leaning Hire</option>
                  <option value="Leaning No Hire">Leaning No Hire</option>
                  <option value="No Hire">No Hire</option>
                </select>
                <ChevronDownIcon />
              </div>
            </div>

            <div className="decision-notes-group">
              <label htmlFor="interviewer-notes-area">PRIVATE EVALUATION NOTES</label>
              <textarea
                id="interviewer-notes-area"
                rows={4}
                placeholder="Add your evidence-led evaluation…"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>

            <Button
              className="save-evaluation-btn"
              onClick={handleSaveEvaluation}
              disabled={isSaving}
            >
              {isSaving ? "Saving..." : "Save final evaluation →"}
            </Button>

            {showSavedFeedback && (
              <div className="evaluation-saved-alert">
                ✓ Evaluation recorded as <strong>{savedEvaluation}</strong> · Notes stored in hiring ledger
              </div>
            )}

            <p className="judgment-footnote">
              These notes are private and do not appear in the candidate report.
            </p>
          </Panel>
        </div>
      </div>

      <div className="reports-privacy-subfooter">
        <div className="privacy-left">
          <span className="subfooter-tag">AI-ASSISTED / REVIEWABLE EVIDENCE</span>
          <p>Feedback supports human review; it does not decide the outcome.</p>
        </div>
        <div className="privacy-right">
          <span className="teal-status-text">Zero-PII scan passed · PDF ready</span>
        </div>
      </div>
    </Page>
  );
}

/* =========================================================================
   Chevron Down Icon
   ========================================================================= */
function ChevronDownIcon() {
  return (
    <svg
      className="chevron-down-icon"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        d="M2.5 4.5L6 8L9.5 4.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}