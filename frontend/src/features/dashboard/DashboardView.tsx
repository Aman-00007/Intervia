import { useEffect, useState } from "react";
import { Screen } from "../../core/models/screens";
import { navigate } from "../../core/router";
import { getCandidateAIVisibility, setCandidateAIVisibility } from "../../core/interviewSettings";
import { Button, DataTable, Field, Page, Panel, Status } from "../../shared/components/UI";
import { ManageInterview } from "./ManageInterview";
import { api } from "../../api";
import { QuestionItem } from "../workspace/QuestionManagerModal";

export function DashboardView({ screen }: { screen: Extract<Screen, "interviewer-dashboard" | "create-interview" | "manage-interview" | "candidate-dashboard"> }) {
  if (screen === "candidate-dashboard") return <CandidateDashboard />;
  if (screen === "create-interview") return <CreateInterview />;
  if (screen === "manage-interview") return <ManageInterview />;
  return <InterviewerDashboard />;
}

function CandidateDashboard() {
  const [inviteCode, setInviteCode] = useState<string>(() => localStorage.getItem("intervia_invite_code") || "");
  const [inviteRole, setInviteRole] = useState<string>(() => localStorage.getItem("intervia_invite_role") || "");
  const [inviteDuration, setInviteDuration] = useState<number>(() => Number(localStorage.getItem("intervia_invite_duration") || 45));
  const [codeInput, setCodeInput] = useState("");
  const [verifyError, setVerifyError] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [previousRows, setPreviousRows] = useState<string[]>([]);

  useEffect(() => {
    const sid = localStorage.getItem("intervia_session_id");
    if (!sid) return;
    api.getStudentReport(sid)
      .then((r: any) => {
        if (!r || !r.problem_title) return;
        const score = `${r.passed_cases ?? 0}/${r.total_cases ?? 0} passed`;
        setPreviousRows([`${sid.slice(0, 8)} | ${r.problem_title} | Completed | ${score}`]);
      })
      .catch(() => setPreviousRows([]));
  }, []);

  const handleVerifyInvite = async () => {
    const trimmed = codeInput.trim().toUpperCase();
    if (!trimmed) return;
    setIsVerifying(true);
    setVerifyError("");
    try {
      const res = await api.verifyInviteCode(trimmed);
      if (res?.valid) {
        const roleTitle = res.role_title || "Technical Interview";
        const dur = Number(res.duration_minutes || 45);
        localStorage.setItem("intervia_invite_code", trimmed);
        localStorage.setItem("intervia_invite_role", roleTitle);
        localStorage.setItem("intervia_invite_duration", String(dur));
        if (res.session_id) localStorage.setItem("intervia_session_id", res.session_id);
        setInviteCode(trimmed);
        setInviteRole(roleTitle);
        setInviteDuration(dur);
      } else {
        setVerifyError("Invalid or expired invitation code.");
      }
    } catch (err: any) {
      setVerifyError(err?.message || "Could not verify invitation code.");
    } finally {
      setIsVerifying(false);
    }
  };

  const hasInvite = Boolean(inviteCode);

  return (
    <Page
      className="candidate-dashboard-page"
      eyebrow={hasInvite ? `YOUR INTERVIEWS / ${inviteCode}` : "YOUR INTERVIEWS"}
      title="Your next conversation."
    >
      <p className="page-intro">
        View your verified invitation, complete consent &amp; device setup, and review past reports.
      </p>
      <div className="two-col candidate-hero-grid">
        <Panel className="candidate-session-card">
          {hasInvite ? (
            <>
              <div className="panel-heading">
                <small>INVITE / {inviteCode}</small>
                <small className="status">■ Invitation verified</small>
              </div>
              <h2>{inviteRole || "Technical Interview"}</h2>
              <p>{inviteDuration} minutes · Live collaborative coding &amp; discussion</p>
              <div className="callout">
                <span>
                  <b>Your invitation is verified.</b>
                  <small>Join takes you through consent and device checks first.</small>
                </span>
                <Button onClick={() => navigate("/candidate/consent")}>Join interview →</Button>
              </div>
            </>
          ) : (
            <>
              <div className="panel-heading">
                <small>NO ACTIVE INVITATION</small>
              </div>
              <h2>Enter your invitation code</h2>
              <p>Paste the invitation code shared by your interviewer (e.g. C-7K2) to unlock your interview room.</p>
              <div style={{ display: "flex", gap: "8px", marginTop: "12px" }}>
                <input
                  type="text"
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value)}
                  placeholder="Enter invite code (e.g. C-7K2)"
                  style={{ flex: 1, padding: "10px 12px", borderRadius: "6px", border: "1px solid var(--border)", background: "var(--bg)", color: "var(--text)" }}
                />
                <Button onClick={handleVerifyInvite} disabled={isVerifying || !codeInput.trim()}>
                  {isVerifying ? "Verifying..." : "Verify →"}
                </Button>
              </div>
              {verifyError && <p style={{ color: "var(--danger, #f87171)", marginTop: "8px", fontSize: "13px" }}>{verifyError}</p>}
            </>
          )}
        </Panel>
        <Panel className="session-setup-card">
          <h2>Session setup</h2>
          <div className="setup-status-row"><span>Invitation</span><b>{hasInvite ? "Verified" : "Pending code"}</b></div>
          <div className="setup-status-row"><span>Privacy consent</span><b>Review required</b></div>
          <div className="setup-status-row"><span>Resume</span><b>Not yet reviewed</b></div>
          <div className="setup-status-row"><span>Microphone &amp; camera</span><b>Check required</b></div>
          <p className="setup-explanation">No recording is active. Complete these checks before entering the live conversation.</p>
          <button
            className="text-button"
            disabled={!hasInvite}
            onClick={() => navigate("/candidate/consent")}
          >
            Review privacy &amp; devices →
          </button>
        </Panel>
      </div>
      <DataTable
        candidate
        title="Previous interviews"
        rows={previousRows.length > 0 ? previousRows : ["No completed interviews yet | — | — | —"]}
      />
      <div className="two-col candidate-info-grid">
        <Panel>
          <h2>A clear connection</h2>
          <p>Choose your microphone and camera during session setup. A local 8-minute buffer helps retain work if the connection drops.</p>
          <button className="text-button">Device help ↗</button>
        </Panel>
        <Panel>
          <h2>Feedback that stays useful</h2>
          <p>Your own reports include constructive feedback and code evidence. Interviewer-only notes remain private.</p>
          <button className="text-button" onClick={() => navigate("/candidate/reports")}>All reports / previous reports →</button>
        </Panel>
      </div>
    </Page>
  );
}

function InterviewerDashboard() {
  const [copyLinkToast, setCopyLinkToast] = useState("");
  const [selectedQuestion, setSelectedQuestion] = useState<QuestionItem | null>(null);
  
  // --- NEW: Backend State ---
  const [dashboardData, setDashboardData] = useState<any>(null);

  useEffect(() => {
    api.getInterviewerDashboard()
      .then(data => setDashboardData(data))
      .catch(err => console.error("Failed to load dashboard", err));
    api.listQuestions()
      .then((res) => {
        const savedId = localStorage.getItem("intervia_selected_question_id");
        const list = res.questions || [];
        const match = list.find((q: QuestionItem) => q.id === savedId) || list[0] || null;
        setSelectedQuestion(match);
      })
      .catch(() => {});
  }, []);

  const upcomingList = Array.isArray(dashboardData?.upcoming_interviews) ? dashboardData.upcoming_interviews : [];
  const previousList = Array.isArray(dashboardData?.previous_interviews) ? dashboardData.previous_interviews : [];
  const featured = upcomingList[0] || null;
  const pendingInvite = upcomingList.find((i: any) => String(i.status || "").toLowerCase() !== "accepted") || featured;

  const upcomingRows = upcomingList.length > 0
    ? upcomingList.map((i: any) => {
        const candidateId = i.id ? `C-${i.id.substring(0, 3).toUpperCase()}` : "C-XXX";
        const date = i.scheduled_at ? new Date(i.scheduled_at).toLocaleString() : "TBD";
        return `${i.code} / ${candidateId} | ${i.role_title} · ${i.duration_minutes} min | ${date} | ${i.status}`;
      })
    : ["No upcoming interviews scheduled | — | — | —"];

  const previousRows = previousList.length > 0
    ? previousList.map((i: any) => {
        const candidateId = i.id ? `C-${i.id.substring(0, 3).toUpperCase()}` : "C-XXX";
        const date = i.scheduled_at ? new Date(i.scheduled_at).toLocaleString() : "TBD";
        return `${i.code} / ${candidateId} | ${i.role_title} | ${date} | ${i.status}`;
      })
    : ["No previous interviews yet | — | — | —"];

  const handleCopyInvite = (code: string) => {
    const inviteUrl = `${window.location.origin}/candidate/login?invite=${code}`;
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(inviteUrl).then(() => {
        setCopyLinkToast(`Copied invitation link for ${code}!`);
        setTimeout(() => setCopyLinkToast(""), 3500);
      });
    } else {
      setCopyLinkToast(`Link: ${inviteUrl}`);
      setTimeout(() => setCopyLinkToast(""), 4000);
    }
  };

  return (
    <Page
      className="interviewer-dashboard-page"
      eyebrow="INTERVIEWS / TODAY & UPCOMING"
      title="Make room for the thinking."
      subtitle="Coordinate technical conversations. Keep identity separate and evidence in focus."
      headerRight={
        <button
          type="button"
          className="btn-create-interview"
          onClick={() => navigate("/interviewer/create")}
        >
          Create interview →
        </button>
      }
    >
      <div className="two-col">
        <Panel className="featured-session">
          {featured ? (
            <>
              <div className="panel-heading">
                <small>NEXT SESSION / {featured.code}</small>
                <small className="status">■ {featured.status || "Scheduled"}</small>
              </div>
              <h2>{featured.role_title || "Technical Interview"}</h2>
              <p>
                {featured.duration_minutes || 45}-minute interview
                {selectedQuestion ? ` · Question: ${selectedQuestion.title}` : ""}
              </p>
              <small>{featured.scheduled_at ? new Date(featured.scheduled_at).toLocaleString() : "Ready to start"}</small>
              <div className="callout">
                <span>Interviewer room ready for {featured.code}</span>
                <div className="callout-actions-row">
                  <Button
                    onClick={() => {
                      localStorage.setItem("intervia_invite_code", featured.code);
                      localStorage.setItem("intervia_invite_role", featured.role_title || "Technical Interview");
                      if (featured.session_id) localStorage.setItem("intervia_session_id", featured.session_id);
                      navigate("/interviewer/workspace");
                    }}
                  >
                    Join now →
                  </Button>
                  <button
                    type="button"
                    className="copy-invite-link-btn"
                    onClick={() => handleCopyInvite(featured.code)}
                    title="Copy candidate invitation link to clipboard"
                  >
                    📋 Copy invite link
                  </button>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="panel-heading">
                <small>NO ACTIVE SESSION</small>
              </div>
              <h2>No interview scheduled yet</h2>
              <p>Create an interview to generate a candidate invitation code and open a live room.</p>
              <div className="callout">
                <span>Ready to schedule your next candidate</span>
                <Button onClick={() => navigate("/interviewer/create")}>Create interview →</Button>
              </div>
            </>
          )}
          {copyLinkToast && <div className="copy-link-toast-pill">{copyLinkToast}</div>}
        </Panel>
        <Panel>
          <h2>Invitation management</h2>
          <div className="summary-list">
            <span>
              Upcoming sessions <b>{dashboardData?.metrics?.upcoming_sessions ?? 0} scheduled</b>
            </span>
            <span>
              Invitations delivered <b>{dashboardData?.metrics?.invitations_delivered ?? 0} / {dashboardData?.metrics?.invitations_delivered ?? 0}</b>
            </span>
            <span>
              Awaiting response <b>{dashboardData?.metrics?.awaiting_response ?? 0} invitation(s)</b>
            </span>
          </div>
          <p>
            {pendingInvite
              ? `${pendingInvite.code} is ready. Share the invitation link or manage invitations below.`
              : "No pending invitations yet."}
          </p>
          <div className="invite-management-actions">
            <button className="text-button" onClick={() => navigate("/interviewer/manage")}>
              Manage invitations →
            </button>
            {pendingInvite && (
              <button
                type="button"
                className="text-button copy-link-text-btn"
                onClick={() => handleCopyInvite(pendingInvite.code)}
              >
                📋 Copy link for {pendingInvite.code}
              </button>
            )}
          </div>
        </Panel>
      </div>
      
      {/* --- NEW: Dynamic DataTables --- */}
      <DataTable
        title="Upcoming scheduled interviews"
        rows={upcomingRows}
      />
      <DataTable
        title="Previous interviews"
        rows={previousRows}
      />
      
      <div className="management-footer">
        <small>OPERATIONAL LISTS USE ANONYMOUS CANDIDATE CODES</small>
        <button
          type="button"
          className="view-history-link"
          onClick={() => navigate("/interviewer/reports")}
        >
          View all reports / history →
        </button>
      </div>
    </Page>
  );
}

function CreateInterview() {
  const [aiVisible, setAiVisible] = useState(getCandidateAIVisibility);
  
  // --- NEW: State for Form Fields ---
  const [title, setTitle] = useState("Backend engineering");
  const [date, setDate] = useState("2026-10-28");
  const [time, setTime] = useState("10:00");
  const [duration, setDuration] = useState(45);
  const [candidateEmail, setCandidateEmail] = useState("candidate@example.com");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [activities, setActivities] = useState([
    { id: 1, name: "Introductions", time: "5 min" },
    { id: 2, name: "Technical discussion", time: "10 min" },
    { id: 3, name: "Collaborative coding", time: "25 min" },
    { id: 4, name: "Wrap-up & candidate questions", time: "5 min" },
  ]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingName, setEditingName] = useState("");

  const toggleAIVisibility = () => {
    const nextVisible = !aiVisible;
    setAiVisible(nextVisible);
    setCandidateAIVisibility(nextVisible);
  };

  const handleUpdateActivityTime = (id: number, newTime: string) => {
    setActivities((prev) =>
      prev.map((act) => (act.id === id ? { ...act, time: newTime } : act))
    );
  };

  const handleStartEdit = (id: number, currentName: string) => {
    setEditingId(id);
    setEditingName(currentName);
  };

  const handleSaveEdit = (id: number) => {
    if (editingName.trim()) {
      setActivities((prev) =>
        prev.map((act) => (act.id === id ? { ...act, name: editingName.trim() } : act))
      );
    }
    setEditingId(null);
  };

  const handleAddActivity = () => {
    const newId = Date.now();
    setActivities((prev) => [
      ...prev,
      { id: newId, name: "System architecture review", time: "10 min" },
    ]);
  };

  // --- FIXED: Connect to Backend API with Error Handling ---
  const handleSaveAndSend = async () => {
    setIsSubmitting(true);
    try {
      // 1. Safe Date Parsing
      let scheduledDate = new Date();
      try {
        const parsedDate = new Date(`${date}T${time}:00Z`);
        if (!isNaN(parsedDate.getTime())) {
          scheduledDate = parsedDate;
        }
      } catch {
        console.warn("Invalid date format, defaulting to tomorrow.");
        scheduledDate.setDate(scheduledDate.getDate() + 1);
      }
      
      // 2. Call the API
      await api.createInvitation({
        role_title: title || "Backend Engineering",
        duration_minutes: Number(duration) || 45,
        scheduled_at: scheduledDate.toISOString(),
        candidate_email: candidateEmail || "candidate@example.com",
      });
      
      alert("Invitation sent successfully!");
      navigate("/interviewer");
    } catch (error: any) {
      // 3. Show the REAL backend error
      console.error("Backend Error Details:", error);
      alert(`Failed to send invitation:\n${error.message || "Unknown error"}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Page
      className="create-interview-page"
      eyebrow="SCHEDULE / NEW INTERVIEW"
      title="Set up a good conversation."
      beforeTitle={
        <button
          type="button"
          className="back-to-interviews-btn"
          onClick={() => navigate("/interviewer")}
        >
          ← Back to interviews
        </button>
      }
    >
      <p className="page-intro">
        Choose the people, schedule and activities. Review before sending the invitation.
      </p>
      <div className="create-interview-grid">
        <div className="create-main-column">
          <Panel className="create-details">
            <h2>Interview details</h2>
            {/* --- NEW: Bound to State --- */}
            <Field 
              label="INTERVIEW TITLE / ROLE" 
              placeholder="Backend engineering" 
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <div className="manage-three-col-row">
              <Field 
                label="DATE" 
                placeholder="2026-10-28" 
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
              <Field 
                label="START TIME" 
                placeholder="10:00" 
                value={time}
                onChange={(e) => setTime(e.target.value)}
              />
              <Field label="TIMEZONE" placeholder="UTC" value="UTC" />
            </div>
            <div className="manage-two-col-row">
              <Field 
                label="DURATION (MINUTES)" 
                placeholder="45" 
                type="number"
                value={duration.toString()}
                onChange={(e) => setDuration(Number(e.target.value))}
              />
              <Field label="INTERVIEWER" placeholder="Interviewer I-014" value="Interviewer I-014" />
            </div>
            <Field
              label="CANDIDATE INVITATION · PROTECTED IDENTITY"
              placeholder="Enter candidate email or invitation identifier"
              value={candidateEmail}
              onChange={(e) => setCandidateEmail(e.target.value)}
            />
            <p className="form-note">
              Invitation contact is an identity-only field stored separately in encrypted identity_vault. It is not sent to AI or included in interview_ops telemetry.
            </p>
          </Panel>

          <Panel className="activity-panel">
            <div className="panel-heading">
              <div>
                <h2>Interview activities</h2>
                <p>Edit time allocations and reorder the conversation. The agenda is shared with participants.</p>
              </div>
              <small className="allocation">■ 45 / 45 minutes allocated</small>
            </div>

            <div className="activity-list">
              {activities.map((act) => (
                <div className="activity-row" key={act.id}>
                  <div className="activity-left">
                    <span className="drag-handle">⠿</span>
                    {editingId === act.id ? (
                      <input
                        type="text"
                        className="activity-edit-input"
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        onBlur={() => handleSaveEdit(act.id)}
                        onKeyDown={(e) => e.key === "Enter" && handleSaveEdit(act.id)}
                        autoFocus
                      />
                    ) : (
                      <span className="activity-title">{act.name}</span>
                    )}
                  </div>
                  <div className="activity-right">
                    <select
                      className="activity-time-select"
                      value={act.time}
                      onChange={(e) => handleUpdateActivityTime(act.id, e.target.value)}
                      aria-label={`${act.name} duration`}
                    >
                      <option value="5 min">5 min</option>
                      <option value="10 min">10 min</option>
                      <option value="15 min">15 min</option>
                      <option value="25 min">25 min</option>
                      <option value="30 min">30 min</option>
                    </select>
                    {editingId === act.id ? (
                      <button
                        type="button"
                        className="activity-action-btn"
                        onClick={() => handleSaveEdit(act.id)}
                      >
                        Done
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="activity-action-btn"
                        onClick={() => handleStartEdit(act.id, act.name)}
                      >
                        Edit
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="activity-footer-row">
              <button
                type="button"
                className="add-activity-btn"
                onClick={handleAddActivity}
              >
                Add activity →
              </button>
              <small className="activity-total">TOTAL 45 MIN · ENDS AT 10:45 UTC</small>
            </div>
          </Panel>

          <Panel className="coding-panel">
            <h2>Coding environment</h2>
            <div className="manage-two-col-row">
              <Field label="LANGUAGE" placeholder="Python 3.11" />
              <Field label="ENVIRONMENT" placeholder="Monaco / collaborative" />
            </div>
            <div className="coding-meta-row">
              <span className="coding-meta-k">Code execution</span>
              <span className="coding-meta-v">Judge0 / deterministic remote runs</span>
            </div>
            <p className="form-note">
              The interviewer introduces coding discussion during the live conversation. Yjs keeps the shared document synchronized.
            </p>
          </Panel>
        </div>

        <aside className="create-side-column">
          <Panel>
            <h2>Consent & recording</h2>
            <Field label="RECORDING POLICY" placeholder="Audio, video & session events" />
            <label className="manage-checkbox-row consent-check">
              <input type="checkbox" defaultChecked />
              <div className="checkbox-text-col">
                <b>Require explicit candidate consent</b>
                <small>Recording begins only after consent and live session entry.</small>
              </div>
            </label>
            <p className="form-note">
              Offer an alternative through the organizer if consent cannot be given. Retention follows the organization policy.
            </p>
          </Panel>

          <Panel className={`manage-panel ai-panel ${aiVisible ? "is-visible" : ""}`}>
            <div className="panel-header-title space-between">
              <h2>AI visibility</h2>
              <small className="ai-visibility-badge">
                {aiVisible ? "SHARED / CANDIDATE VISIBLE" : "DEFAULT / PRIVATE"}
              </small>
            </div>

            <button
              type="button"
              className="ai-toggle-switch-btn"
              role="switch"
              aria-checked={aiVisible}
              onClick={toggleAIVisibility}
            >
              <span className="toggle-label">Share AI window with candidate</span>
              <span className={`toggle-pill ${aiVisible ? "active" : ""}`}>
                {aiVisible ? "● ON" : "○ OFF"}
              </span>
            </button>
            <p className="form-note">
              {aiVisible
                ? "The candidate-safe AI clarification is visible in the shared interview room. Private notes and hiring evaluation remain hidden."
                : "Only the candidate-safe clarification can be selected and shared in the live room. Private notes and hiring evaluation are never included."}
            </p>
          </Panel>

          <Panel>
            <h2>Offline continuity</h2>
            <Field label="LOCAL BUFFER POLICY" placeholder="8 minutes · IndexedDB" />
            <p className="form-note">
              Within the supported 5–10 minute range. Code and event buffering with 5s media chunks, HMAC-SHA256 chain support tamper-evident continuity.
            </p>
            <p className="form-note">
              Remote execution and AI pause offline. Network disruption alone is not misconduct.
            </p>
          </Panel>
        </aside>
      </div>

      <div className="create-bottom-bar">
        <div className="bottom-bar-left">
          <small className="save-timestamp">UNSAVED / NO INVITATION SENT</small>
          <span className="save-subnote">45 minutes · 28 Oct 2026 · 10:00–10:45 UTC</span>
        </div>
        <div className="bottom-bar-right form-actions">
          <Button secondary>Save draft →</Button>
          <Button secondary>Review invitation →</Button>
          {/* --- NEW: Connected to API --- */}
          <Button onClick={handleSaveAndSend} disabled={isSubmitting}>
            {isSubmitting ? "Sending..." : "Save & send invitation →"}
          </Button>
        </div>
      </div>
    </Page>
  );
}