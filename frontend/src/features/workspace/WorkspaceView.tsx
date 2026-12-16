import { useEffect, useRef, useState } from "react";
import { api } from "../../api";
import { Screen } from "../../core/models/screens";
import { navigate } from "../../core/router";
import { Button, Page, Panel } from "../../shared/components/UI";
import { WebSocketProvider } from "../../core/WebSocketProvider";
import {
  getCandidateAIVisibility,
  setCandidateAIVisibility,
} from "../../core/interviewSettings";
import { MonacoEditor } from "./MonacoEditor";
import { TestCaseItem, TestResultsConsole } from "./TestResultsConsole";
import { QuestionItem, QuestionManagerModal } from "./QuestionManagerModal";
import { WORKSPACE_LANGUAGES, getLanguageConfig } from "./languages";
import { useAntiCheatSandbox } from "./hooks/useAntiCheatSandbox";
import { HmacLogEntry, securityAuditLogger } from "../offline/HmacChainLogger";
// --- NEW IMPORTS FOR BLACK BOX ---
import { MediaRecorderSync } from "../offline/MediaRecorderSync";
import { uploadChunks } from "../offline/ChunkUploader";

export function WorkspaceView({
  screen,
}: {
  screen: Extract<
    Screen,
    | "interviewer-workspace"
    | "candidate-hidden"
    | "candidate-shared"
    | "recovery"
  >;
}) {
  if (screen === "recovery") {
    return <RecoveryWorkspaceContent />;
  }

  const [candidateVisible, setCandidateVisible] = useState(
    getCandidateAIVisibility,
  );

  useEffect(() => {
    const syncCandidateVisibility = () => {
      setCandidateVisible(getCandidateAIVisibility());
    };

    window.addEventListener("storage", syncCandidateVisibility);
    window.addEventListener("intervia:ai-visibility-change", syncCandidateVisibility);
    return () => {
      window.removeEventListener("storage", syncCandidateVisibility);
      window.removeEventListener("intervia:ai-visibility-change", syncCandidateVisibility);
    };
  }, []);

  const isInterviewer = screen === "interviewer-workspace";
  const isCandidateShared = screen === "candidate-shared" || (!isInterviewer && candidateVisible);

  // Use URL ?session=<uuid> when provided, otherwise shared live room so interviewer & candidate browsers connect to the same room
  const sessionId =
    (typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("session") : null) ||
    "00000000-0000-4000-8000-000000000000";

  return (
    <WebSocketProvider sessionId={sessionId}>
      <WorkspaceContent
        interviewer={isInterviewer}
        shared={isCandidateShared}
        sessionId={sessionId}
      />
    </WebSocketProvider>
  );
}

function WorkspaceContent({
  interviewer,
  shared,
  sessionId,
}: {
  interviewer: boolean;
  shared: boolean;
  sessionId: string;
}) {
  const [code, setCode] = useState(`def merge_intervals(intervals: list[list[int]]) -> list[list[int]]:
    # Write your solution here
    pass`);
  const [microphoneEnabled, setMicrophoneEnabled] = useState(true);
  const [cameraEnabled, setCameraEnabled] = useState(true);
  const [sharingEnabled, setSharingEnabled] = useState(getCandidateAIVisibility());
  const candidateWorkspace = !interviewer;

  const [editorLanguage, setEditorLanguage] = useState<string>("python");
  const activeLangConfig = getLanguageConfig(editorLanguage);
  const [testResults, setTestResults] = useState<TestCaseItem[] | undefined>(undefined);
  const [testStdout, setTestStdout] = useState("");
  const [testStderr, setTestStderr] = useState("");
  const [testExecMs, setTestExecMs] = useState<number | undefined>(undefined);
  const [runNumber, setRunNumber] = useState(0);
  const [runMode, setRunMode] = useState<"sample" | "submit">("sample");
  const [sharedMessages, setSharedMessages] = useState<Array<{ sender: string; prompt: string; response: string }>>([]);
  const [sharedAiInput, setSharedAiInput] = useState("");
  const [sharedAiLoading, setSharedAiLoading] = useState(false);
  const [codingWindowOpen, setCodingWindowOpen] = useState(false);
  const [questionModalOpen, setQuestionModalOpen] = useState(false);
  const [activeQuestion, setActiveQuestion] = useState<QuestionItem | null>(null);
  const [startedAtMs, setStartedAtMs] = useState<number | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [interviewerOnline, setInterviewerOnline] = useState(interviewer);
  const [candidateOnline, setCandidateOnline] = useState(!interviewer);
  const [sessionEndedSummary, setSessionEndedSummary] = useState<any>(null);
  const [candidateSubmitResult, setCandidateSubmitResult] = useState<{
    questionTitle: string;
    passedCount: number;
    totalCount: number;
    executionTimeMs: number;
    passed: boolean;
  } | null>(null);
  const [liveAlertPopup, setLiveAlertPopup] = useState<{ kind: "ai" | "security" | "submit"; title: string; detail: string } | null>(null);
  const alertTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (sessionEndedSummary || !startedAtMs) {
      if (!startedAtMs) setElapsedSeconds(0);
      return;
    }
    const syncTick = () => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)));
    };
    syncTick();
    const timer = setInterval(syncTick, 1000);
    return () => clearInterval(timer);
  }, [sessionEndedSummary, startedAtMs]);

  const formatElapsed = (secs: number) => {
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `${String(mins).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  };

  const triggerInterviewerPopup = (kind: "ai" | "security" | "submit", title: string, detail: string) => {
    setLiveAlertPopup({ kind, title, detail });
    if (alertTimerRef.current) clearTimeout(alertTimerRef.current);
  };

  const [approvedClarification, setApprovedClarification] = useState(
    "Closed intervals [1,3] and [3,5] share an endpoint and belong in one interval."
  );
  const [nemotronOutput, setNemotronOutput] = useState(
    "Click 'Run tests →' or ask Nemotron 3 below to analyze the candidate's live code and test execution trace."
  );
  const [nemotronLoading, setNemotronLoading] = useState(false);
  const [nemotronPrompt, setNemotronPrompt] = useState("");
  const [stagedToast, setStagedToast] = useState("");
  const [privateNote, setPrivateNote] = useState("");

  // --- NEW: REAL OFFLINE / NETWORK STATE ---
  const [isWifiOffline, setIsWifiOffline] = useState(() =>
    typeof navigator !== "undefined" ? !navigator.onLine : false
  );
  const recorderRef = useRef<MediaRecorderSync | null>(null);
  const aiWsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    const handleOffline = () => {
      setIsWifiOffline(true);
      try {
        localStorage.setItem(`intervia_offline_code_${sessionId}`, code);
      } catch { }
    };
    const handleOnline = () => {
      setIsWifiOffline(false);
    };
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, [code, sessionId]);

  // --- CONNECT SHARED AI & WEBRTC WEBSOCKETS (with auto-reconnect) ---
  useEffect(() => {
    const role = interviewer ? "INTERVIEWER" : "CANDIDATE";
    let closedByCleanup = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let webrtcWs: WebSocket | null = null;

    const connectSockets = () => {
      if (closedByCleanup) return;
      const aiWs = new WebSocket(`ws://localhost:8000/v1/workspace/ws/ai/${sessionId}/${role}`);
      aiWsRef.current = aiWs;

      aiWs.onopen = () => {
        if (typeof navigator === "undefined" || navigator.onLine) {
          setIsWifiOffline(false);
        }
      };

      aiWs.onclose = () => {
        if (closedByCleanup) return;
        setIsWifiOffline(true);
        reconnectTimer = setTimeout(connectSockets, 3000);
      };

      aiWs.onerror = () => {
        if (!closedByCleanup) setIsWifiOffline(true);
      };

      aiWs.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === "AI_SHARING_STATE") {
            setSharingEnabled(Boolean(msg.is_shared));
            if (!interviewer) {
              setCandidateAIVisibility(Boolean(msg.is_shared));
            }
            if (typeof msg.approved_clarification === "string" && msg.approved_clarification) {
              setApprovedClarification(msg.approved_clarification);
            }
            if (Array.isArray(msg.shared_messages)) {
              setSharedMessages(msg.shared_messages);
            }
            if (msg.latest_tests) {
              setTestResults(msg.latest_tests.tests);
              setTestStdout(msg.latest_tests.stdout || "");
              setTestStderr(msg.latest_tests.stderr || "");
              setTestExecMs(msg.latest_tests.execution_time_ms);
              setRunNumber((n) => Math.max(n, 1));
            }
            if (typeof msg.coding_window_open === "boolean") {
              setCodingWindowOpen(msg.coding_window_open);
            }
            if (msg.active_question) {
              setActiveQuestion(msg.active_question);
            }
            if (typeof msg.editor_language === "string" && msg.editor_language) {
              setEditorLanguage(msg.editor_language);
            }
            if (typeof msg.started_at_ms === "number" && msg.started_at_ms > 0) {
              setStartedAtMs(msg.started_at_ms);
            } else if (msg.started_at_ms === null) {
              setStartedAtMs(null);
            }
            if (typeof msg.interviewer_online === "boolean") {
              setInterviewerOnline(msg.interviewer_online);
            }
            if (typeof msg.candidate_online === "boolean") {
              setCandidateOnline(msg.candidate_online);
            }
            if (msg.session_ended && !interviewer) {
              const summary = msg.session_summary || {};
              try {
                localStorage.setItem("intervia_latest_report", JSON.stringify(summary));
              } catch { }
              setSessionEndedSummary(summary);
            }
          } else if (msg.type === "PRESENCE_STATE") {
            if (typeof msg.interviewer_online === "boolean") {
              setInterviewerOnline(msg.interviewer_online);
            }
            if (typeof msg.candidate_online === "boolean") {
              setCandidateOnline(msg.candidate_online);
            }
            if (typeof msg.started_at_ms === "number" && msg.started_at_ms > 0) {
              setStartedAtMs(msg.started_at_ms);
            } else if (msg.started_at_ms === null) {
              setStartedAtMs(null);
            }
          } else if (msg.type === "SESSION_ENDED" && !interviewer) {
            const summary = msg.summary || {};
            try {
              localStorage.setItem("intervia_latest_report", JSON.stringify(summary));
            } catch { }
            if (activeStreamRef.current) {
              activeStreamRef.current.getTracks().forEach((t) => t.stop());
            }
            setSessionEndedSummary(summary);
          } else if (msg.type === "LANGUAGE_STATE" && typeof msg.language === "string") {
            setEditorLanguage(msg.language);
            if (typeof msg.code === "string") {
              setCode(msg.code);
            }
          } else if (msg.type === "CODING_WINDOW_STATE") {
            setCodingWindowOpen(Boolean(msg.coding_window_open));
            if (msg.active_question) {
              setActiveQuestion(msg.active_question);
            }
            if (typeof msg.editor_language === "string" && msg.editor_language) {
              setEditorLanguage(msg.editor_language);
            }
          } else if (msg.type === "ACTIVE_QUESTION_STATE" && msg.active_question) {
            setActiveQuestion(msg.active_question);
            setTestResults(undefined);
            setRunNumber(0);
            const nextCode =
              editorLanguage === "javascript"
                ? msg.active_question.starter_js
                : msg.active_question.starter_python;
            if (nextCode) setCode(nextCode);
          } else if (msg.type === "TEST_RESULTS" && msg.results) {
            setTestResults(msg.results.tests);
            setTestStdout(msg.results.stdout || "");
            setTestStderr(msg.results.stderr || "");
            setTestExecMs(msg.results.execution_time_ms);
            if (msg.results.mode === "submit" || msg.results.mode === "sample") {
              setRunMode(msg.results.mode);
            }
            setRunNumber((n) => n + 1);
            if (interviewer && msg.results.mode === "submit") {
              const qName = (msg.results.questionTitle || activeQuestion?.title || "Current Question").replace(/^Title:\s*/i, "");
              triggerInterviewerPopup(
                "submit",
                `Candidate Submitted: ${qName}`,
                `${msg.results.passed_count} / ${msg.results.total_count} hidden & sample tests passed (${msg.results.execution_time_ms} ms).`
              );
            }
          } else if (msg.type === "SHARED_AI_MESSAGE") {
            if (Array.isArray(msg.shared_messages)) {
              setSharedMessages(msg.shared_messages);
            } else if (msg.entry) {
              setSharedMessages((prev) => [...prev, msg.entry]);
            }
            if (interviewer && msg.entry?.sender === "CANDIDATE") {
              triggerInterviewerPopup(
                "ai",
                "🤖 Candidate Asked Shared AI",
                `"${msg.entry.prompt}"`
              );
            }
          } else if (msg.type === "SECURITY_ALERT" && interviewer) {
            const evtLabel = String(msg.event_type || "SECURITY_EVENT").replace(/_/g, " ");
            triggerInterviewerPopup(
              "security",
              `🚨 Proctor Alert: ${evtLabel}`,
              msg.detail || "Candidate triggered an anti-cheat rule."
            );
            setSecurityAlerts((prev) => [
              {
                sequenceId: prev.length + 1,
                timestamp: msg.timestamp || new Date().toISOString(),
                eventType: msg.event_type || "SECURITY_EVENT",
                payload: JSON.stringify({ detail: msg.detail || "" }),
                previousHash: prev[0]?.currentHash || "0000",
                currentHash: `ws-${Date.now()}`,
              },
              ...prev,
            ]);
          }
        } catch {
          // ignore malformed ws message
        }
      };

      webrtcWs = new WebSocket(`ws://localhost:8000/v1/workspace/ws/webrtc/${sessionId}`);
    };

    connectSockets();

    return () => {
      closedByCleanup = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      aiWsRef.current?.close();
      aiWsRef.current = null;
      webrtcWs?.close();
    };
  }, [interviewer, sessionId]);

  // Tab Switch Security & Proctor Sandbox (HackerRank-style)
  const {
    tabSwitchCount,
    maxAllowedSwitches,
    isDisqualified,
    showWarningModal,
    modalReason,
    lastAwayDuration,
    dismissWarning,
    resetViolations,
    enterFullscreen,
  } = useAntiCheatSandbox({
    enabled: candidateWorkspace,
    maxAllowedSwitches: 3,
    onViolation: (entry) => {
      api.logSecurityEvent({
        session_id: sessionId,
        event_type: entry.eventType,
        timestamp: entry.timestamp,
        details: JSON.parse(entry.payload),
      }).catch(console.error);
      if (aiWsRef.current && aiWsRef.current.readyState === WebSocket.OPEN) {
        const parsed = JSON.parse(entry.payload || "{}");
        aiWsRef.current.send(JSON.stringify({
          type: "SECURITY_ALERT",
          event_type: entry.eventType,
          detail: parsed.reason || parsed.action || `Candidate triggered ${entry.eventType}`,
          timestamp: entry.timestamp,
        }));
      }
    }
  });

  // Local Webcam Stream for Workspace WebRTC Rail
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const activeStreamRef = useRef<MediaStream | null>(null);
  const [localCamActive, setLocalCamActive] = useState(false);
  const [cameraBusyOnHost, setCameraBusyOnHost] = useState(false);
  const [cameraProctorWarning, setCameraProctorWarning] = useState<{
    type: "CAMERA_HIDDEN" | "FACE_NOT_DETECTED" | "MULTIPLE_FACES";
    title: string;
    detail: string;
  } | null>(null);
  const faceMonitorCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const missStreakRef = useRef(0);
  const lastCamAlertAtRef = useRef(0);

  // Candidate Camera-Hidden & Face-Detection Proctoring
  useEffect(() => {
    if (!candidateWorkspace || typeof window === "undefined") return;

    const notifyInterviewer = (eventType: string, detail: string) => {
      const now = Date.now();
      if (now - lastCamAlertAtRef.current < 12000) return;
      lastCamAlertAtRef.current = now;
      if (aiWsRef.current && aiWsRef.current.readyState === WebSocket.OPEN) {
        aiWsRef.current.send(JSON.stringify({
          type: "SECURITY_ALERT",
          event_type: eventType,
          detail,
          timestamp: new Date().toISOString(),
        }));
      }
      api.logSecurityEvent({
        session_id: sessionId,
        event_type: eventType,
        timestamp: new Date().toISOString(),
        details: { detail },
      }).catch(() => {});
    };

    if (!cameraEnabled) {
      const detail = "Candidate turned off or hid their camera during the live interview.";
      setCameraProctorWarning({
        type: "CAMERA_HIDDEN",
        title: "Camera Is Hidden / Turned Off",
        detail: "Your camera must remain on and visible throughout the interview. Please re-enable your camera.",
      });
      notifyInterviewer("CAMERA_HIDDEN", detail);
      return;
    }
    if (!localCamActive) {
      return;
    }

    if (!faceMonitorCanvasRef.current) {
      faceMonitorCanvasRef.current = document.createElement("canvas");
    }

    const interval = setInterval(async () => {
      const video = localVideoRef.current;
      if (!video || video.readyState < 2 || video.paused || video.ended) return;

      try {
        const canvas = faceMonitorCanvasRef.current!;
        const w = 160;
        const h = 120;
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;

        ctx.drawImage(video, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h).data;

        let brightnessSum = 0;
        let totalSkin = 0;
        const colHist = new Uint16Array(w);

        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const idx = (y * w + x) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            brightnessSum += (r + g + b) / 3;

            const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
            const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
            if (cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173) {
              totalSkin++;
              colHist[x]++;
            }
          }
        }

        const avgBrightness = brightnessSum / (w * h);
        if (avgBrightness < 14) {
          missStreakRef.current += 1;
          if (missStreakRef.current >= 2) {
            const detail = "Candidate's camera lens appears covered or obstructed (dark frame).";
            setCameraProctorWarning({
              type: "CAMERA_HIDDEN",
              title: "Camera Appears Covered or Obstructed",
              detail: "We cannot see you clearly. Please uncover your camera and ensure proper lighting.",
            });
            notifyInterviewer("CAMERA_HIDDEN", detail);
          }
          return;
        }

        let faceDetected = totalSkin >= 220;
        let multiFace = false;

        if ("FaceDetector" in window) {
          try {
            const detector = new (window as any).FaceDetector({ fastMode: true, maxDetectedFaces: 5 });
            const faces = await detector.detect(video);
            if (faces && faces.length !== undefined) {
              faceDetected = faces.length >= 1;
              multiFace = faces.length > 1;
            }
          } catch {
            // Fall back to YCbCr skin-tone check
          }
        } else if (faceDetected) {
          const peaks: number[] = [];
          for (let x = 12; x < w - 12; x++) {
            if (
              colHist[x] > 16 &&
              colHist[x] > colHist[x - 1] &&
              colHist[x] > colHist[x + 1] &&
              colHist[x] > colHist[x - 2] &&
              colHist[x] > colHist[x + 2]
            ) {
              if (peaks.length === 0 || x - peaks[peaks.length - 1] > 26) {
                peaks.push(x);
              }
            }
          }
          multiFace = peaks.length >= 3;
        }

        if (multiFace) {
          missStreakRef.current += 1;
          if (missStreakRef.current >= 2) {
            const detail = "Multiple faces detected in candidate's camera frame.";
            setCameraProctorWarning({
              type: "MULTIPLE_FACES",
              title: "Multiple People Detected",
              detail: "Only the candidate may be present in the camera frame during this interview.",
            });
            notifyInterviewer("MULTIPLE_FACES", detail);
          }
        } else if (!faceDetected) {
          missStreakRef.current += 1;
          if (missStreakRef.current >= 2) {
            const detail = "No face detected in candidate's camera frame.";
            setCameraProctorWarning({
              type: "FACE_NOT_DETECTED",
              title: "Face Not Detected in Camera",
              detail: "Please stay centered in front of your camera so your face remains visible.",
            });
            notifyInterviewer("FACE_NOT_DETECTED", detail);
          }
        } else {
          missStreakRef.current = 0;
          setCameraProctorWarning(null);
        }
      } catch {
        // ignore transient canvas read errors
      }
    }, 1200);

    return () => clearInterval(interval);
  }, [cameraEnabled, candidateWorkspace, localCamActive, sessionId]);

  const toggleMicrophone = () => {
    setMicrophoneEnabled((prev) => {
      const next = !prev;
      if (activeStreamRef.current) {
        activeStreamRef.current.getAudioTracks().forEach((track) => {
          track.enabled = next;
        });
      }
      return next;
    });
  };

  const toggleCamera = () => {
    setCameraEnabled((prev) => {
      const next = !prev;
      if (activeStreamRef.current) {
        activeStreamRef.current.getVideoTracks().forEach((track) => {
          track.enabled = next;
        });
      }
      setLocalCamActive(next);
      return next;
    });
  };

  useEffect(() => {
    let activeStream: MediaStream | null = null;
    async function startWorkspaceCam() {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const vDevs = devices.filter((d) => d.kind === "videoinput");
        const aDevs = devices.filter((d) => d.kind === "audioinput");
        const savedCamId = typeof sessionStorage !== "undefined" ? sessionStorage.getItem("intervia_selected_cam") : null;
        const savedMicId = typeof sessionStorage !== "undefined" ? sessionStorage.getItem("intervia_selected_mic") : null;
        const savedCam = savedCamId ? vDevs.find((d) => d.deviceId === savedCamId) : null;
        const savedMic = savedMicId ? aDevs.find((d) => d.deviceId === savedMicId) : null;
        const physicalCam =
          savedCam ||
          vDevs.find((d) => {
            const l = (d.label || "").toLowerCase();
            const isVirt =
              l.includes("virtual") ||
              l.includes("m33") ||
              l.includes("phone link") ||
              l.includes("droidcam") ||
              l.includes("obs");
            return (
              !isVirt &&
              (l.includes("integrated") ||
                l.includes("built-in") ||
                l.includes("builtin") ||
                l.includes("webcam") ||
                l.includes("hd camera") ||
                l.includes("camera"))
            );
          }) ||
          vDevs.find((d) => {
            const l = (d.label || "").toLowerCase();
            return !l.includes("virtual") && !l.includes("m33") && !l.includes("obs");
          }) ||
          vDevs[0];

        const constraints: MediaStreamConstraints = {
          video: physicalCam
            ? { deviceId: { ideal: physicalCam.deviceId }, width: { ideal: 640 }, height: { ideal: 360 } }
            : { width: { ideal: 640 }, height: { ideal: 360 }, facingMode: "user" },
          audio: savedMic ? { deviceId: { ideal: savedMic.deviceId } } : true,
        };

        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        setCameraBusyOnHost(false);
        activeStream = stream;
        activeStreamRef.current = stream;
        stream.getAudioTracks().forEach((track) => {
          track.enabled = microphoneEnabled;
        });
        stream.getVideoTracks().forEach((track) => {
          track.enabled = cameraEnabled;
        });
        setLocalCamActive(cameraEnabled && stream.getVideoTracks().length > 0);
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = stream;
          localVideoRef.current.onloadedmetadata = () => {
            localVideoRef.current?.play().catch(() => {});
          };
        }

        // --- NEW: START THE BLACK BOX RECORDER ---
        recorderRef.current = new MediaRecorderSync();
        recorderRef.current.start(stream);

      } catch (err: any) {
        console.warn("Workspace camera fallback to still photo:", err);
        if (err?.name === "NotReadableError" || err?.name === "AbortError" || err?.name === "TrackStartError") {
          setCameraBusyOnHost(true);
        }
        setLocalCamActive(false);
      }
    }
    startWorkspaceCam();
    return () => {
      if (activeStreamRef.current) {
        activeStreamRef.current.getTracks().forEach((track) => track.stop());
      }
      if (recorderRef.current) {
        recorderRef.current.stop();
      }
    };
  }, []);

  // --- NEW: HANDLE SIMULATED WI-FI DROP / RECONNECT ---
  const handleToggleWifi = async () => {
    const nextOfflineState = !isWifiOffline;
    setIsWifiOffline(nextOfflineState);

    if (recorderRef.current) {
      recorderRef.current.setOffline(nextOfflineState);
    }

    // If we just came back online, sync the buffered chunks!
    if (!nextOfflineState && recorderRef.current) {
      const pendingChunks = recorderRef.current.getPendingChunks();
      if (pendingChunks.length > 0) {
        setStagedToast(`🔄 Reconnected. Syncing ${pendingChunks.length} media chunks...`);
        await uploadChunks(pendingChunks, sessionId);
        recorderRef.current.clear();
        setTimeout(() => setStagedToast("✅ Offline Media Synced to Backend!"), 3000);
      }
    }
  };

  // Interviewer Real-Time Integrity Alerts & Cryptographic Chain State
  const [securityAlerts, setSecurityAlerts] = useState<HmacLogEntry[]>(() => {
    return securityAuditLogger.getEntries().reverse();
  });
  const [showSecurityDrawer, setShowSecurityDrawer] = useState(false);
  const [activeAlertToast, setActiveAlertToast] = useState<HmacLogEntry | null>(null);

  useEffect(() => {
    if (!interviewer) return;
    const handleViolation = (e: Event) => {
      const customEvt = e as CustomEvent<HmacLogEntry>;
      if (customEvt.detail) {
        setSecurityAlerts((prev) => [customEvt.detail, ...prev]);
        setActiveAlertToast(customEvt.detail);
        setTimeout(() => setActiveAlertToast(null), 6000);
      }
    };
    window.addEventListener("intervia:security_violation", handleViolation);
    return () => window.removeEventListener("intervia:security_violation", handleViolation);
  }, [interviewer]);

  const handleSimulateViolation = () => {
    const nextCount = Math.min(3, (tabSwitchCount || 0) + 1);
    securityAuditLogger.append("TAB_SWITCH", {
      durationSeconds: 3.4,
      violationAttempt: nextCount,
      maxAllowed: 3,
      simulated: true,
    });
  };

  const [isRunningCode, setIsRunningCode] = useState(false);

  const handleRunCode = async (mode: "sample" | "submit" = "sample") => {
    setIsRunningCode(true);
    setRunMode(mode);
    try {
      const res = await api.runTests({
        session_id: sessionId,
        language: editorLanguage,
        source_code: code,
        question_id: activeQuestion?.id,
        function_name: activeQuestion?.function_name,
        test_cases: activeQuestion?.test_cases,
        mode,
      });
      setTestResults(res.tests);
      setTestStdout(res.stdout || "");
      setTestStderr(res.stderr || "");
      setTestExecMs(res.execution_time_ms);
      setRunNumber((n) => n + 1);

      if (mode === "submit" && candidateWorkspace) {
        setCandidateSubmitResult({
          questionTitle: (activeQuestion?.title || "Merge overlapping intervals").replace(/^Title:\s*/i, ""),
          passedCount: res.passed_count,
          totalCount: res.total_count,
          executionTimeMs: res.execution_time_ms,
          passed: res.passed,
        });
      }

      if (aiWsRef.current && aiWsRef.current.readyState === WebSocket.OPEN) {
        aiWsRef.current.send(JSON.stringify({
          type: "TEST_RESULTS",
          results: {
            ...res,
            questionTitle: (activeQuestion?.title || "Merge overlapping intervals").replace(/^Title:\s*/i, ""),
          },
        }));
      }
    } catch (err: any) {
      setTestStderr(err?.message || "Code execution failed. Check backend.");
    } finally {
      setIsRunningCode(false);
    }
  };

  const buildLatestTestContext = () => {
    if (!testResults || testResults.length === 0) {
      return "No test run executed yet.";
    }
    const passed = testResults.filter((t) => t.status === "passed").length;
    const failedLines = testResults
      .filter((t) => t.status === "failed")
      .map((t) => `- Test ${t.id} (${t.name}): input=${t.input}, expected=${t.expected}, actual=${t.actual}`)
      .join("\n");
    return `Score: ${passed}/${testResults.length} passed.${failedLines ? `\nFailing cases:\n${failedLines}` : " All tests passed."}${testStderr ? `\nStderr: ${testStderr}` : ""}`;
  };

  const handleRunNemotron = async (query: string) => {
    setNemotronLoading(true);
    try {
      const res = await api.askSharedAi({
        session_id: sessionId,
        prompt_text: query,
        current_code_snapshot: code,
        sandbox_error_context: buildLatestTestContext(),
      });
      if (res && res.response_text) {
        setNemotronOutput(res.response_text);
      }
    } catch {
      setNemotronOutput("AI assistant is temporarily unavailable. Check backend.");
    } finally {
      setNemotronLoading(false);
    }
  };

  const handleAskSharedAi = async (query: string) => {
    if (!query.trim()) return;
    setSharedAiLoading(true);
    try {
      const res = await api.askSharedAi({
        session_id: sessionId,
        prompt_text: `Provide a brief, candidate-safe hint without revealing the solution code: ${query.trim()}`,
        current_code_snapshot: code,
        sandbox_error_context: buildLatestTestContext(),
      });
      const answer = res?.response_text || "No response available.";
      if (aiWsRef.current && aiWsRef.current.readyState === WebSocket.OPEN) {
        aiWsRef.current.send(JSON.stringify({
          type: "SHARED_AI_MESSAGE",
          prompt: query.trim(),
          response: answer,
        }));
      } else {
        setSharedMessages((prev) => [...prev, { sender: interviewer ? "INTERVIEWER" : "CANDIDATE", prompt: query.trim(), response: answer }]);
      }
      setSharedAiInput("");
    } catch {
      // ignore transient AI failure
    } finally {
      setSharedAiLoading(false);
    }
  };

  const getQuestionStarterForLang = (q: QuestionItem | null, langId: string) => {
    const cfg = getLanguageConfig(langId);
    const fnName = q?.function_name || "merge_intervals";
    if (q?.starters && q.starters[langId]) return q.starters[langId];
    if (langId === "python" && q?.starter_python) return q.starter_python;
    if (langId === "javascript" && q?.starter_js) return q.starter_js;
    if (langId.startsWith("cpp") && q?.starter_cpp) return q.starter_cpp;
    const combined = `${q?.starter_python || ""} ${q?.starter_js || ""} ${q?.description || ""}`;
    const kind: "default" | "tree" | "list" = /TreeNode|binary tree/i.test(combined)
      ? "tree"
      : /ListNode|linked list/i.test(combined)
        ? "list"
        : "default";
    return cfg.starter(fnName, kind);
  };

  const handleToggleCodingWindow = () => {
    const nextOpen = !codingWindowOpen;
    setCodingWindowOpen(nextOpen);
    if (aiWsRef.current && aiWsRef.current.readyState === WebSocket.OPEN) {
      aiWsRef.current.send(JSON.stringify({ type: "TOGGLE_CODING_WINDOW", is_open: nextOpen }));
    }
  };

  const handleSelectQuestion = (q: QuestionItem) => {
    setActiveQuestion(q);
    localStorage.setItem("intervia_selected_question_id", q.id);
    setTestResults(undefined);
    setRunNumber(0);
    const starter = editorLanguage === "javascript" ? q.starter_js : q.starter_python;
    if (starter) setCode(starter);
    if (aiWsRef.current && aiWsRef.current.readyState === WebSocket.OPEN) {
      aiWsRef.current.send(JSON.stringify({ type: "SET_ACTIVE_QUESTION", question: q }));
    }
  };

  const handleEndInterview = async () => {
    const passedCount = testResults ? testResults.filter((t) => t.status === "passed").length : 0;
    const totalCount = testResults ? testResults.length : (activeQuestion?.test_cases?.length || 8);
    const qTitle = (activeQuestion?.title || "Merge overlapping intervals").replace(/^Title:\s*/i, "");
    const dur = formatElapsed(elapsedSeconds);
    const summary = {
      questionTitle: qTitle,
      passedCount,
      totalCount,
      durationFormatted: dur,
      language: activeLangConfig.label,
      runNumber,
      securityAlertCount: securityAlerts.length,
      endedAt: new Date().toISOString(),
    };
    try {
      localStorage.setItem("intervia_latest_report", JSON.stringify(summary));
    } catch { }
    if (aiWsRef.current && aiWsRef.current.readyState === WebSocket.OPEN) {
      aiWsRef.current.send(JSON.stringify({ type: "END_SESSION", summary }));
    }
    try {
      await api.finalizeReport(sessionId, {
        question_title: qTitle,
        language: activeLangConfig.label,
        duration_formatted: dur,
        latest_code: code,
        passed_count: passedCount,
        total_count: totalCount,
      });
    } catch {
      // Proceed to report view even if finalize call fails
    }
    if (activeStreamRef.current) {
      activeStreamRef.current.getTracks().forEach((t) => t.stop());
    }
    navigate("/interviewer/reports/executive");
  };

  const handleStageClarification = (hintText: string) => {
    let cleanHint = hintText;
    if (hintText.includes("Approved Candidate Hint")) {
      cleanHint = hintText.split("\n").slice(1).join(" ").trim();
    }
    setApprovedClarification(cleanHint);
    if (aiWsRef.current && aiWsRef.current.readyState === WebSocket.OPEN) {
      aiWsRef.current.send(JSON.stringify({ type: "STAGE_CLARIFICATION", text: cleanHint }));
    }
    setStagedToast("✓ Staged for candidate sharing");
    setTimeout(() => setStagedToast(""), 3500);
  };

  useEffect(() => {
    const handleVis = () => {
      setSharingEnabled(getCandidateAIVisibility());
    };
    window.addEventListener("storage", handleVis);
    window.addEventListener("intervia:ai-visibility-change", handleVis);
    return () => {
      window.removeEventListener("storage", handleVis);
      window.removeEventListener("intervia:ai-visibility-change", handleVis);
    };
  }, []);

  const updateSharing = async () => {
    const nextSharingEnabled = !sharingEnabled;
    setSharingEnabled(nextSharingEnabled);
    if (interviewer) {
      setCandidateAIVisibility(nextSharingEnabled);
      await api.toggleAiSharing({ session_id: sessionId, is_shared: nextSharingEnabled });
    }
  };

  const showCandidateAIRail = candidateWorkspace && (shared || sharingEnabled);

  // --- MODIFIED: DYNAMIC SYNC BADGE ---
  const syncBadge = (
    <div 
      className="workspace-sync-pill" 
      style={{ 
        background: isWifiOffline ? "rgba(239, 68, 68, 0.1)" : "rgba(23, 195, 178, 0.1)", 
        borderColor: isWifiOffline ? "#ef4444" : "#17c3b2" 
      }}
    >
      <span className="sync-dot" style={{ color: isWifiOffline ? "#ef4444" : "#17c3b2" }}>■</span>
      <span>{isWifiOffline ? "OFFLINE BUFFER ACTIVE" : "Yjs / WebSocket · synchronized"}</span>
    </div>
  );

  const headerActions = (
    <div className="workspace-header-actions">
      <span className="session-timer">{formatElapsed(elapsedSeconds)} / 45:00</span>

      {interviewer ? (
        <>
          <button
            type="button"
            className="simulate-violation-btn"
            onClick={() => setQuestionModalOpen(true)}
            title="Upload PDF, import URL, or select coding question"
          >
            📚 Questions
          </button>
          <button
            type="button"
            className="simulate-violation-btn"
            onClick={handleToggleCodingWindow}
            title="Open or close the coding window for both participants"
          >
            {codingWindowOpen ? "📹 Video-Only Mode" : "💻 Open Coding Window →"}
          </button>
          {codingWindowOpen && (
            <Button onClick={() => void handleRunCode("sample")} disabled={isRunningCode} className="workspace-btn btn-run">
              {isRunningCode ? "Running..." : "Run tests →"}
            </Button>
          )}
          <Button secondary className="workspace-btn btn-end" onClick={handleEndInterview}>End interview →</Button>
        </>
      ) : (
        <>
          {codingWindowOpen && (
            <>
              <Button onClick={() => void handleRunCode("sample")} disabled={isRunningCode} className="candidate-run-btn workspace-btn">
                {isRunningCode && runMode === "sample" ? "Running..." : "Run tests →"}
              </Button>
              <Button
                secondary
                onClick={() => void handleRunCode("submit")}
                disabled={isRunningCode}
                className="candidate-submit-btn workspace-btn"
              >
                {isRunningCode && runMode === "submit" ? "Submitting..." : "Submit code →"}
              </Button>
            </>
          )}
        </>
      )}
    </div>
  );

  return (
    <Page
      className="workspace-page"
      eyebrow="IV-2048 / C-7K2 · BACKEND ENGINEERING"
      title="The interview room"
      subtitle={syncBadge}
      headerRight={headerActions}
    >
      <div className={`workspace-grid ${showCandidateAIRail ? "candidate-shared-grid" : ""}`}>
        {/* Column 1: Video Call First OR Collaborative Coding Window */}
        {!codingWindowOpen ? (
          <section className="editor-section">
            <Panel className="problem-panel">
              <small>LIVE VIDEO CONVERSATION · DISCUSSION PHASE</small>
              <h2 style={{ marginTop: 6 }}>Welcome to the live interview room</h2>
              <p>
                {interviewer
                  ? candidateOnline
                    ? "Candidate is connected in the room. Start with introductions and open the coding window when ready."
                    : "⏳ Waiting for candidate to join the room. The 45-minute timer will start automatically once both participants are connected."
                  : interviewerOnline
                    ? "● Interviewer is in the room on live video & audio. The coding workspace will open here when your interviewer starts the coding exercise."
                    : "⏳ Waiting for interviewer to join the room. The timer will start once both participants are connected."}
              </p>
              {interviewer && activeQuestion && (
                <div className="clarification-block" style={{ marginBottom: 16 }}>
                  <small>PREPARED CODING QUESTION</small>
                  <p className="clarification-text">
                    <b>{activeQuestion.title}</b> ({activeQuestion.test_cases?.length || 0} test cases ready)
                  </p>
                </div>
              )}
              {interviewer && (
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                  <Button onClick={handleToggleCodingWindow}>
                    💻 Open Coding Window →
                  </Button>
                  <Button secondary onClick={() => setQuestionModalOpen(true)}>
                    📚 Upload / Select Question
                  </Button>
                </div>
              )}
            </Panel>
          </section>
        ) : (
        <section className="editor-section">
          <Panel className="problem-panel">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <small>INTERVIEWER-ASSIGNED / PROBLEM DESCRIPTION</small>
              {(() => {
                const desc = activeQuestion?.description || "";
                const diffMatch = desc.match(/Difficulty:\s*(Easy|Medium|Hard)/i);
                const diff = diffMatch ? diffMatch[1] : null;
                return diff ? (
                  <span className="consent-badge teal">{diff.toUpperCase()}</span>
                ) : null;
              })()}
            </div>
            <h2 style={{ marginTop: 6 }}>
              {(activeQuestion?.title || "Merge overlapping intervals").replace(/^Title:\s*/i, "")}
            </h2>
            <div className="problem-description-body" style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
              {(activeQuestion?.description ||
                "Merge closed intervals, including touching endpoints. Return a new list sorted by start without mutating the input.")
                .replace(/Difficulty:\s*(Easy|Medium|Hard)\s*/i, "")
                .replace(/(Example\s+\d+:|Constraints:)/g, "\n$1")
                .split("\n")
                .map((line) => line.trim())
                .filter(Boolean)
                .map((line, idx) =>
                  /^(Example\s+\d+:|Constraints:)/i.test(line) ? (
                    <div key={idx} style={{ fontWeight: 700, fontSize: 13, color: "#17c3b2", marginTop: 6 }}>
                      {line}
                    </div>
                  ) : (
                    <p key={idx} style={{ margin: 0, fontSize: 13.5, lineHeight: 1.55 }}>
                      {line}
                    </p>
                  )
                )}
            </div>
            {((activeQuestion?.examples && activeQuestion.examples.length > 0) || !activeQuestion) && (
              <div className="examples" style={{ marginTop: 12 }}>
                {(activeQuestion?.examples && activeQuestion.examples.length > 0
                  ? activeQuestion.examples
                  : ["[[1,3],[2,6],[8,10]] → [[1,6],[8,10]]", "[[1,3],[3,5]] → [[1,5]]"]
                ).map((ex, i) => (
                  <code key={i}>{ex}</code>
                ))}
              </div>
            )}
          </Panel>
          <Panel className="editor-panel">
            <div className="editor-meta">
              <span className="editor-file-badge">
                ⌘ {activeLangConfig.file}
              </span>
              <div className="editor-lang-group">
                <select
                  aria-label="Programming language"
                  className="editor-lang-select"
                  value={editorLanguage}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setEditorLanguage(nextId);
                    const nextCode = getQuestionStarterForLang(activeQuestion, nextId);
                    setCode(nextCode);
                    if (aiWsRef.current && aiWsRef.current.readyState === WebSocket.OPEN) {
                      aiWsRef.current.send(JSON.stringify({ type: "SET_LANGUAGE", language: nextId, code: nextCode }));
                    }
                  }}
                >
                  {WORKSPACE_LANGUAGES.map((lang) => (
                    <option key={lang.id} value={lang.id}>
                      {lang.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="nemotron-chip-btn"
                  title="Reset editor to starter stub"
                  onClick={() => {
                    const nextCode = getQuestionStarterForLang(activeQuestion, editorLanguage);
                    setCode(nextCode);
                    if (aiWsRef.current && aiWsRef.current.readyState === WebSocket.OPEN) {
                      aiWsRef.current.send(JSON.stringify({ type: "SET_LANGUAGE", language: editorLanguage, code: nextCode }));
                    }
                  }}
                >
                  ↺ Reset
                </button>
                <span className="editor-charset">· UTF-8</span>
              </div>
            </div>
            <MonacoEditor
              value={code}
              onChange={setCode}
              sessionId={sessionId}
              language={activeLangConfig.monaco}
              preventClipboard={candidateWorkspace}
              onClipboardBlocked={(action) => {
                securityAuditLogger.append("CLIPBOARD_RESTRICTED", {
                  action,
                  user: candidateWorkspace ? "C-7K2" : "I-014",
                });
                api.logSecurityEvent({
                  session_id: sessionId,
                  event_type: "CLIPBOARD_RESTRICTED",
                  timestamp: new Date().toISOString(),
                  details: { action }
                }).catch(console.error);
                if (aiWsRef.current && aiWsRef.current.readyState === WebSocket.OPEN) {
                  aiWsRef.current.send(JSON.stringify({
                    type: "SECURITY_ALERT",
                    event_type: "CLIPBOARD_RESTRICTED",
                    detail: `Candidate attempted ${action} in the code editor.`,
                    timestamp: new Date().toISOString(),
                  }));
                }
              }}
            />
            <div className="editor-footer">
              MONACO / YJS · BOTH PARTICIPANTS SYNCHRONIZED{" "}
              <span>{editorLanguage.toUpperCase()} · LIVE SYNC</span>
            </div>
          </Panel>
          <TestResultsConsole
            tests={testResults}
            isRunning={isRunningCode}
            stdout={testStdout}
            stderr={testStderr}
            executionTimeMs={testExecMs}
            runNumber={runNumber}
            totalAvailable={activeQuestion?.test_cases?.length}
            runMode={runMode}
          />
        </section>
        )}

        {/* Column 2: WebRTC / Conversation Rail */}
        <aside className={`workspace-rail conversation-rail ${candidateWorkspace ? "candidate-rail" : ""}`}>
          <div className="rail-heading-row">
            <small>INTERVIEW ROOM / WEBRTC</small>
            <span className="live-pill">
              {interviewer
                ? candidateOnline
                  ? "▪ Candidate connected"
                  : "⏳ Waiting for candidate"
                : interviewerOnline
                  ? "▪ Interviewer in room"
                  : "⏳ Waiting for interviewer"}
            </span>
          </div>
          <Panel className="participant-panel">
            <div className="video-stack">
              <img
                src="/assets/participant-preview.jpeg"
                alt={candidateWorkspace ? "Interviewer video" : "Candidate video"}
                className="main-video-feed"
              />
              <span className="video-tag">{candidateWorkspace ? "Interviewer I-014" : "C-7K2 · Candidate"}</span>
            </div>
            <div className="self-video-row">
              <div className="self-video">
                {cameraEnabled && localCamActive ? (
                  <video
                    ref={localVideoRef}
                    autoPlay
                    playsInline
                    muted
                    className="self-video-stream is-live"
                  />
                ) : !cameraEnabled ? (
                  <div className="self-video-paused">
                    <span className="paused-cam-icon">📷</span>
                    <span>Cam Paused</span>
                  </div>
                ) : (
                  <img
                    src="/assets/candidate-preview.jpeg"
                    alt="Self video fallback"
                    className="self-video-fallback-img"
                  />
                )}
                <span className="self-video-badge">You · {candidateWorkspace ? "C-7K2" : "I-014"}</span>
              </div>
              <div className="self-video-info">
                <small>{`MIC ${microphoneEnabled ? "ON" : "OFF"} / CAM ${cameraEnabled ? "ON" : "OFF"} · WEBRTC`}</small>
                <p>
                  {cameraBusyOnHost
                    ? "Camera in use by another browser on this PC (local test mode)"
                    : !cameraEnabled
                      ? "Camera paused by user"
                      : !microphoneEnabled
                        ? "Microphone muted"
                        : "Live webcam feed active · encrypted stream"}
                </p>
              </div>
            </div>

            {/* Media Controls for Participants */}
            <div className="participant-controls">
              <button
                type="button"
                className={microphoneEnabled ? "device-control active" : "device-control muted"}
                onClick={toggleMicrophone}
                aria-pressed={microphoneEnabled}
                aria-label="Toggle microphone"
                title={microphoneEnabled ? "Mute microphone" : "Unmute microphone"}
              >
                <MicIcon />
              </button>
              <button
                type="button"
                className={cameraEnabled ? "device-control active" : "device-control muted"}
                onClick={toggleCamera}
                aria-pressed={cameraEnabled}
                aria-label="Toggle camera"
                title={cameraEnabled ? "Pause camera" : "Start camera"}
              >
                <CameraIcon />
              </button>
              <button type="button" className="device-control" aria-label="Open video settings">
                <SettingsIcon />
              </button>
              <button
                type="button"
                className="end-session"
                onClick={() => {
                  if (candidateWorkspace) {
                    navigate("/candidate");
                  } else {
                    handleEndInterview();
                  }
                }}
              >
                {candidateWorkspace ? "Leave" : "End session"}
              </button>
            </div>
          </Panel>

          {/* Conversation agenda card for Candidate */}
          {candidateWorkspace && (
            <Panel className="agenda-panel">
              <h3>Conversation agenda</h3>
              <div className="agenda-item active">
                <span className="agenda-title">Coding discussion</span>
                <span className="agenda-badge in-progress">In progress</span>
              </div>
              <div className="agenda-item">
                <span className="agenda-title">Wrap-up</span>
                <span className="agenda-badge up-next">Up next</span>
              </div>
              <p className="agenda-note">
                Explain your approach and discuss the result with your interviewer.
              </p>
            </Panel>
          )}

          {/* Interviewer-specific panels */}
          {interviewer && (
            <>
              <Panel className="ai-panel nemotron-ai-panel">
                <div className="nemotron-header">
                  <div className="nemotron-title-col">
                    <h2>Private AI assistance</h2>
                    <div className="nemotron-chip">
                      <span className="nvidia-tag">NVIDIA</span>
                      <span className="nemotron-tag">Nemotron 3</span>
                      <span className="nemotron-active-pulse" />
                    </div>
                  </div>
                  <div className="status-pill private-pill">
                    <span className="pill-dot">🔒</span> Only you can see this
                  </div>
                </div>

                <div className="nemotron-card">
                  <div className="nemotron-card-top">
                    <small>NEMOTRON LIVE CODE AUDIT</small>
                    <span className="nemotron-context-tag">Run #2 Telemetry</span>
                  </div>
                  <div className="nemotron-card-content">
                    {nemotronLoading ? (
                      <div className="nemotron-analyzing-indicator">
                        <span className="nemotron-spin-dot" />
                        <span>NVIDIA Nemotron 3 is analyzing code & execution trace...</span>
                      </div>
                    ) : (
                      <div className="nemotron-text-stream">
                        <FormattedAIText text={nemotronOutput} />
                      </div>
                    )}
                  </div>
                  {!nemotronLoading && (
                    <div className="nemotron-actions-row">
                      <button
                        type="button"
                        className="btn-stage-clarification"
                        onClick={() => handleStageClarification(nemotronOutput)}
                        title="Stage this advice into Candidate-safe sharing"
                      >
                        Stage as candidate hint ↗
                      </button>
                      {stagedToast && <span className="staged-toast-badge">{stagedToast}</span>}
                    </div>
                  )}
                </div>

                {/* Quick Prompts Bar */}
                <div className="nemotron-quick-section">
                  <small>QUICK NEMOTRON QUERIES</small>
                  <div className="nemotron-quick-chips">
                    <button
                      type="button"
                      className="nemotron-chip-btn"
                      onClick={() => handleRunNemotron("Explain boundary test failure on Run #2 and line 10 condition")}
                      disabled={nemotronLoading}
                    >
                      ✦ Boundary bug
                    </button>
                    <button
                      type="button"
                      className="nemotron-chip-btn"
                      onClick={() => handleRunNemotron("Evaluate time and space complexity of merge_intervals")}
                      disabled={nemotronLoading}
                    >
                      ✦ Complexity
                    </button>
                    <button
                      type="button"
                      className="nemotron-chip-btn"
                      onClick={() => handleRunNemotron("Generate 3 targeted Socratic questions to probe candidate")}
                      disabled={nemotronLoading}
                    >
                      ✦ Socratic Qs
                    </button>
                    <button
                      type="button"
                      className="nemotron-chip-btn"
                      onClick={() => handleRunNemotron("Draft concise pedagogical hint for candidate without revealing code")}
                      disabled={nemotronLoading}
                    >
                      ✦ Candidate hint
                    </button>
                  </div>
                </div>

                {/* Interactive Custom Query Box */}
                <form
                  className="nemotron-prompt-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (nemotronPrompt.trim()) {
                      handleRunNemotron(nemotronPrompt.trim());
                      setNemotronPrompt("");
                    }
                  }}
                >
                  <input
                    type="text"
                    className="nemotron-prompt-input"
                    placeholder="Ask Nemotron about code, hints, or questions..."
                    value={nemotronPrompt}
                    onChange={(e) => setNemotronPrompt(e.target.value)}
                    disabled={nemotronLoading}
                  />
                  <button
                    type="submit"
                    className="nemotron-run-btn"
                    disabled={nemotronLoading || !nemotronPrompt.trim()}
                  >
                    Run →
                  </button>
                </form>

                <div className="nemotron-note-section">
                  <small>PRIVATE EVALUATION / NEVER SHARED</small>
                  <textarea
                    className="ai-note"
                    value={privateNote}
                    onChange={(e) => setPrivateNote(e.target.value)}
                    placeholder="Add a private evidence-led note..."
                  />
                </div>
              </Panel>

              <Panel className="sharing-panel">
                <h2>Candidate-safe sharing</h2>
                <div className="ai-sharing-control-row">
                  <span className="sharing-label">Share AI window with candidate</span>
                  <button
                    type="button"
                    className={`ai-switch-toggle ${sharingEnabled ? "is-on" : "is-off"}`}
                    role="switch"
                    aria-checked={sharingEnabled}
                    onClick={updateSharing}
                    aria-label="Toggle AI visibility for candidate"
                  >
                    <span className="ai-switch-thumb" />
                  </button>
                </div>
                <small>
                  {sharingEnabled
                    ? "ON / CANDIDATE CAN SEE SHARED NOTES"
                    : "OFF / CANDIDATE ANONYMOUS"}
                </small>
                <p className="preview-note">
                  Share only selected clarification below. Private evaluation and
                  notes are excluded.
                </p>
                <div className="selected-clarification">
                  <small>SELECTED / APPROVED CLARIFICATION</small>
                  <div className="clarification-text nemotron-text-stream">
                    <FormattedAIText text={approvedClarification} />
                  </div>
                </div>
                <div className="shared-ai-messages-box" style={{ marginTop: 12 }}>
                  <small>CANDIDATE SHARED AI AUDIT ({sharedMessages.length})</small>
                  {sharedMessages.length === 0 ? (
                    <p className="preview-note" style={{ margin: 0 }}>
                      No questions asked by candidate in Shared AI yet.
                    </p>
                  ) : (
                    <div className="shared-ai-messages-list">
                      {sharedMessages.map((m, idx) => (
                        <div key={idx} className="shared-ai-msg-item">
                          <div className="shared-ai-msg-q">
                            <span className="shared-ai-role-tag">{m.sender}</span>
                            <span>{m.prompt}</span>
                          </div>
                          <div className="shared-ai-msg-a nemotron-text-stream">
                            <FormattedAIText text={m.response} />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </Panel>
            </>
          )}
        </aside>

        {/* Column 3: Approved Shared Assistance (Shared AI Window) when candidate has shared AI active */}
        {showCandidateAIRail && (
          <aside className="workspace-rail shared-ai-rail">
            <Panel className="approved-ai-panel">
              <div className="panel-title-row">
                <h2>Shared AI window</h2>
                <span className="shared-badge">▪ Shared by interviewer</span>
              </div>
              
              <div className="clarification-block">
                <small>INTERVIEWER-APPROVED CLARIFICATION</small>
                <div className="clarification-text nemotron-text-stream">
                  <FormattedAIText text={approvedClarification} />
                </div>
              </div>

              <div className="technical-feedback-box">
                <small>LIVE TEST TELEMETRY</small>
                <p>
                  {testResults && testResults.length > 0
                    ? `Run #${runNumber}: ${testResults.filter((t) => t.status === "passed").length} of ${testResults.length} tests passing.`
                    : "Run tests to see live sandbox feedback."}
                </p>
              </div>

              {sharedMessages.length > 0 && (
                <div className="shared-ai-messages-box">
                  <small>SHARED AI CONVERSATION</small>
                  <div className="shared-ai-messages-list">
                    {sharedMessages.map((m, idx) => (
                      <div key={idx} className="shared-ai-msg-item">
                        <div className="shared-ai-msg-q">
                          <span className="shared-ai-role-tag">{m.sender}</span>
                          <span>{m.prompt}</span>
                        </div>
                        <div className="shared-ai-msg-a nemotron-text-stream">
                          <FormattedAIText text={m.response} />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <form
                className="nemotron-prompt-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleAskSharedAi(sharedAiInput);
                }}
              >
                <input
                  type="text"
                  className="nemotron-prompt-input"
                  placeholder="Ask Shared AI a clarification..."
                  value={sharedAiInput}
                  onChange={(e) => setSharedAiInput(e.target.value)}
                  disabled={sharedAiLoading}
                />
                <button
                  type="submit"
                  className="nemotron-run-btn"
                  disabled={sharedAiLoading || !sharedAiInput.trim()}
                >
                  {sharedAiLoading ? "..." : "Ask →"}
                </button>
              </form>

              <p className="ai-disclaimer">
                The interviewer controls visibility. This approved clarification is visible to both participants. AI does not change your code or decide the interview outcome.
              </p>
            </Panel>

            <Panel className="human-led-panel">
              <small>HUMAN-LED CONVERSATION</small>
              <p>
                This window contains only the clarification approved by your interviewer.
              </p>
            </Panel>
          </aside>
        )}
      </div>

      {/* 1. Candidate Terminal Disqualification Modal (when 3 violations reached) */}
      {candidateWorkspace && isDisqualified && (
        <div className="anti-cheat-modal-backdrop terminal-backdrop">
          <div className="anti-cheat-modal terminal-disqualification-modal">
            <div className="terminal-icon-badge">
              <span>🚨</span>
            </div>
            <small className="terminal-eyebrow">SESSION LOCKED · PROCTOR DISQUALIFICATION</small>
            <h2 className="terminal-title">Interview Terminated (3 / 3 Violations)</h2>
            <p className="terminal-desc">
              You have exhausted the maximum limit of 3 tab switch / focus warnings. In accordance with strict competitive proctoring standards, your live interview session has been permanently locked.
            </p>

            <div className="terminal-audit-box">
              <div className="terminal-audit-row">
                <span>AUDIT RESULT:</span>
                <b className="red-tag">TERMINATED / DISQUALIFIED</b>
              </div>
              <div className="terminal-audit-row">
                <span>VIOLATIONS LOGGED:</span>
                <b>3 / 3 Warnings Exhausted</b>
              </div>
              <div className="terminal-audit-row">
                <span>HMAC CHAIN PROOF:</span>
                <span className="mono-audit-id">SEALED IN IDENTITY_VAULT</span>
              </div>
            </div>

            <p className="terminal-subtext">
              Your code snapshot, execution trace, and background away durations have been compiled and submitted to your interviewer for review.
            </p>

            <div className="terminal-actions-row">
              <button
                type="button"
                className="terminal-exit-btn"
                onClick={() => {
                  sessionStorage.removeItem("active_interview_code");
                  sessionStorage.removeItem("intervia_tab_switches");
                  navigate("/candidate");
                }}
              >
                Exit Proctored Interview →
              </button>
              <button
                type="button"
                className="terminal-reset-test-btn"
                onClick={resetViolations}
                title="Reset counter for testing and development"
              >
                ↺ Reset violations (test mode)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. Candidate Warning Modal for warnings 1 and 2 (when NOT disqualified) */}
      {candidateWorkspace && !isDisqualified && showWarningModal && (
        <div className="anti-cheat-modal-backdrop">
          <div className="anti-cheat-modal">
            <button
              type="button"
              className="anti-cheat-close-x"
              onClick={dismissWarning}
              aria-label="Close modal"
              title="Close warning modal"
            >
              ✕
            </button>
            <div className="anti-cheat-icon-badge">
              <span>⚠️</span>
            </div>
            <small className="anti-cheat-eyebrow">PROCTORED EXAM SECURITY · INTEGRITY ALERT</small>
            <h2 className="anti-cheat-title">
              {modalReason === "tab_switch"
                ? "Tab Switch Violation Detected"
                : modalReason === "fullscreen_exit"
                ? "Fullscreen Mode Exited"
                : "External Paste Blocked"}
            </h2>
            <p className="anti-cheat-desc">
              {modalReason === "tab_switch"
                ? `You navigated away from the proctored interview workspace for ${lastAwayDuration} seconds. Switching tabs during evaluation is strictly monitored.`
                : modalReason === "fullscreen_exit"
                ? "Intervia requires full-screen mode to ensure a focused, unassisted technical interview."
                : "Large external copy-paste blocks are intercepted and flagged in your integrity log."}
            </p>

            <div className="anti-cheat-attempts-box">
              <div className="attempts-header">
                <span>VIOLATION ATTEMPTS</span>
                <b>
                  {tabSwitchCount} / {maxAllowedSwitches}
                </b>
              </div>
              <div className="attempts-pips">
                {[1, 2, 3].map((num) => (
                  <div
                    key={num}
                    className={`attempt-pip ${num <= tabSwitchCount ? "violated" : ""}`}
                  />
                ))}
              </div>
              <small className="attempts-warning">
                Warning {tabSwitchCount} of 3. You have {maxAllowedSwitches - tabSwitchCount} warning(s) remaining before automatic session termination.
              </small>
            </div>

            <div className="anti-cheat-audit-notice">
              <span className="chain-shield">🔒</span>
              <span>
                This event has been recorded in your session’s tamper-evident HMAC-SHA256 audit chain and broadcast in real time to your interviewer.
              </span>
            </div>

            <div className="anti-cheat-btn-group">
              <button
                type="button"
                className="anti-cheat-return-btn"
                onClick={() => {
                  dismissWarning();
                  enterFullscreen();
                }}
              >
                Re-enter Fullscreen & Return →
              </button>
              <button
                type="button"
                className="anti-cheat-secondary-btn"
                onClick={dismissWarning}
              >
                Dismiss & Return to Code
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. Interviewer Live Security Alert Toast */}
      {interviewer && activeAlertToast && (
        <div className="interviewer-proctor-alert-toast" onClick={() => setShowSecurityDrawer(true)}>
          <div className="alert-toast-icon">⚠️</div>
          <div className="alert-toast-body">
            <b>Candidate Proctor Alert: {activeAlertToast.eventType}</b>
            <span>
              {activeAlertToast.payload} · Sequence #{activeAlertToast.sequenceId}
            </span>
          </div>
          <button type="button" className="alert-view-btn">
            View Audit Chain →
          </button>
        </div>
      )}

      {/* 3. Interviewer HMAC-SHA256 Cryptographic Audit Chain Drawer */}
      {interviewer && showSecurityDrawer && (
        <div className="proctor-drawer-backdrop" onClick={() => setShowSecurityDrawer(false)}>
          <aside className="proctor-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="proctor-drawer-header">
              <div>
                <small>PROCTORING & TAMPER-EVIDENT INTEGRITY</small>
                <h2>Cryptographic Audit Chain</h2>
              </div>
              <button
                type="button"
                className="close-drawer-btn"
                onClick={() => setShowSecurityDrawer(false)}
              >
                ✕
              </button>
            </div>

            {(() => {
              const entries = securityAuditLogger.getEntries();
              const verification = securityAuditLogger.verifyChain();
              return (
                <div className="proctor-drawer-content">
                  <div className={`chain-status-banner ${verification.valid ? "status-valid" : "status-compromised"}`}>
                    <span className="chain-icon">{verification.valid ? "🛡️" : "⚠️"}</span>
                    <div>
                      <b>{verification.valid ? "HMAC-SHA256 Chain 100% Valid" : "Tampering Detected"}</b>
                      <span>
                        {verification.valid
                          ? `${verification.totalEntries || entries.length} entries cryptographically verified against server seed.`
                          : verification.reason}
                      </span>
                    </div>
                  </div>

                  <div className="chain-actions-bar">
                    <span className="chain-count-label">Recorded Events ({entries.length})</span>
                    <button
                      type="button"
                      className="chain-simulate-btn"
                      onClick={handleSimulateViolation}
                    >
                      + Simulate Tab Switch
                    </button>
                  </div>

                  {entries.length === 0 ? (
                    <div className="empty-chain-state">
                      <p>No integrity violations recorded yet for this session.</p>
                      <small>Candidate is currently focused inside the proctored window.</small>
                    </div>
                  ) : (
                    <div className="chain-entries-list">
                      {[...entries].reverse().map((entry) => (
                        <div key={entry.sequenceId} className="chain-entry-card">
                          <div className="chain-entry-header">
                            <span className="entry-seq">#{entry.sequenceId}</span>
                            <span className="entry-type-pill">{entry.eventType}</span>
                            <span className="entry-time">{new Date(entry.timestamp).toLocaleTimeString()}</span>
                          </div>
                          <div className="chain-entry-payload">
                            <code>{entry.payload}</code>
                          </div>
                          <div className="chain-entry-hashes">
                            <small>
                              HASH: <span className="mono-hash">{entry.currentHash.substring(0, 16)}...</span>
                            </small>
                            <small>
                              PREV: <span className="mono-hash">{entry.previousHash.substring(0, 16)}...</span>
                            </small>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
          </aside>
        </div>
      )}

      {/* --- NEW: BLACK BOX SYNC TOAST --- */}
      {stagedToast && (
        <div style={{ position: "fixed", bottom: 24, right: 24, background: "#17c3b2", color: "#000", padding: "12px 20px", borderRadius: 8, fontWeight: 700, zIndex: 9999 }}>
          {stagedToast}
        </div>
      )}

      {candidateWorkspace && sessionEndedSummary && (
        <div className="anti-cheat-modal-backdrop" role="dialog" aria-modal="true" style={{ zIndex: 10001 }}>
          <div
            className="anti-cheat-modal"
            style={{ maxWidth: 480, width: "90vw", border: "1px solid #17c3b2", textAlign: "center" }}
          >
            <div style={{ fontSize: 34, marginBottom: 8 }}>✅</div>
            <small style={{ color: "#17c3b2", fontFamily: "IBM Plex Mono, monospace", letterSpacing: "0.08em" }}>
              SESSION COMPLETED BY INTERVIEWER
            </small>
            <h2 style={{ margin: "8px 0 10px", fontSize: 22 }}>Interview Ended</h2>
            <p style={{ fontSize: 14, lineHeight: 1.55, margin: "0 0 18px", color: "#e2e8f0" }}>
              Your interviewer has concluded the session for <b>{sessionEndedSummary.questionTitle || "this interview"}</b>.
              Your candidate feedback report is ready.
            </p>
            <div style={{ display: "flex", gap: 10, justifyContent: "center" }}>
              <Button onClick={() => navigate("/candidate/reports/detail")}>
                View My Report →
              </Button>
              <Button secondary onClick={() => navigate("/candidate")}>
                Back to Dashboard
              </Button>
            </div>
          </div>
        </div>
      )}

      {candidateWorkspace && cameraProctorWarning && !isDisqualified && (
        <div
          className="anti-cheat-modal-backdrop"
          role="alertdialog"
          aria-modal="true"
          style={{ zIndex: 10000 }}
        >
          <div
            className="anti-cheat-modal"
            style={{
              maxWidth: 460,
              width: "90vw",
              border: "1px solid #ef4444",
              textAlign: "center",
            }}
          >
            <div style={{ fontSize: 34, marginBottom: 8 }}>📷</div>
            <small style={{ color: "#f87171", fontFamily: "IBM Plex Mono, monospace", letterSpacing: "0.08em" }}>
              PROCTOR CAMERA WARNING
            </small>
            <h2 style={{ margin: "8px 0 10px", fontSize: 20 }}>{cameraProctorWarning.title}</h2>
            <p style={{ fontSize: 14, lineHeight: 1.55, margin: "0 0 18px", color: "#e2e8f0" }}>
              {cameraProctorWarning.detail}
            </p>
            <div style={{ display: "flex", gap: 10, justifyContent: "center" }}>
              {!cameraEnabled && (
                <Button onClick={toggleCamera}>
                  Turn Camera On →
                </Button>
              )}
              <Button secondary onClick={() => setCameraProctorWarning(null)}>
                Dismiss
              </Button>
            </div>
          </div>
        </div>
      )}

      {candidateWorkspace && candidateSubmitResult && (
        <div
          className="anti-cheat-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setCandidateSubmitResult(null)}
          style={{ zIndex: 10000 }}
        >
          <div
            className="anti-cheat-modal"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: 460,
              width: "90vw",
              border: `1px solid ${candidateSubmitResult.passed ? "#10b981" : "#f59e0b"}`,
              textAlign: "center",
            }}
          >
            <div style={{ fontSize: 34, marginBottom: 8 }}>
              {candidateSubmitResult.passed ? "✅" : "⚠️"}
            </div>
            <small
              style={{
                color: candidateSubmitResult.passed ? "#34d399" : "#fbbf24",
                fontFamily: "IBM Plex Mono, monospace",
                letterSpacing: "0.08em",
              }}
            >
              {candidateSubmitResult.passed ? "SUBMISSION ACCEPTED" : "SUBMISSION EVALUATED"}
            </small>
            <h2 style={{ margin: "8px 0 10px", fontSize: 21 }}>
              {candidateSubmitResult.passedCount} / {candidateSubmitResult.totalCount} Tests Passed
            </h2>
            <p style={{ fontSize: 14, lineHeight: 1.55, margin: "0 0 18px", color: "#e2e8f0" }}>
              <b>{candidateSubmitResult.questionTitle}</b> evaluated all {candidateSubmitResult.totalCount} sample &amp; hidden test cases in{" "}
              {candidateSubmitResult.executionTimeMs} ms. Results have been shared with your interviewer.
            </p>
            <Button onClick={() => setCandidateSubmitResult(null)}>
              View Test Console →
            </Button>
          </div>
        </div>
      )}

      {interviewer && liveAlertPopup && (
        <div
          className="anti-cheat-modal-backdrop"
          role="alertdialog"
          aria-modal="true"
          onClick={() => setLiveAlertPopup(null)}
          style={{ zIndex: 10000 }}
        >
          <div
            className="anti-cheat-modal"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: 480,
              width: "90vw",
              border: `1px solid ${liveAlertPopup.kind === "security" ? "#ef4444" : "#17c3b2"}`,
              textAlign: "center",
            }}
          >
            <div style={{ fontSize: 32, marginBottom: 8 }}>
              {liveAlertPopup.kind === "security" ? "🚨" : liveAlertPopup.kind === "submit" ? "📤" : "🤖"}
            </div>
            <small
              style={{
                color: liveAlertPopup.kind === "security" ? "#f87171" : "#17c3b2",
                fontFamily: "IBM Plex Mono, monospace",
                letterSpacing: "0.08em",
              }}
            >
              {liveAlertPopup.kind === "security"
                ? "PROCTOR SECURITY ALERT"
                : liveAlertPopup.kind === "submit"
                  ? "CANDIDATE CODE SUBMISSION"
                  : "CANDIDATE SHARED AI ACTIVITY"}
            </small>
            <h2 style={{ margin: "8px 0 10px", fontSize: 20 }}>
              {liveAlertPopup.title.replace(/^[🤖🚨📤]\s*/, "")}
            </h2>
            <p style={{ fontSize: 14, lineHeight: 1.55, margin: "0 0 18px", color: "#e2e8f0" }}>
              {liveAlertPopup.detail}
            </p>
            <div style={{ display: "flex", gap: 10, justifyContent: "center" }}>
              {liveAlertPopup.kind === "submit" && (
                <Button
                  onClick={() => {
                    setLiveAlertPopup(null);
                    setQuestionModalOpen(true);
                  }}
                >
                  📚 Assign Next Question →
                </Button>
              )}
              <Button secondary={liveAlertPopup.kind === "submit"} onClick={() => setLiveAlertPopup(null)}>
                Got it →
              </Button>
            </div>
          </div>
        </div>
      )}

      {interviewer && (
        <QuestionManagerModal
          open={questionModalOpen}
          onClose={() => setQuestionModalOpen(false)}
          activeQuestionId={activeQuestion?.id}
          onSelectQuestion={handleSelectQuestion}
        />
      )}
    </Page>
  );
}

function FormattedAIText({ text }: { text: string }) {
  const renderInline = (line: string) => {
    const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    return parts.map((part, idx) => {
      if (part.startsWith("**") && part.endsWith("**")) {
        return <strong key={idx}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith("`") && part.endsWith("`")) {
        return (
          <code key={idx} className="ai-inline-code">
            {part.slice(1, -1)}
          </code>
        );
      }
      return <span key={idx}>{part}</span>;
    });
  };

  const lines = text.split("\n").filter((raw) => !/^\s*\|?[\s:-]+\|[\s|:-]*$/.test(raw));

  return (
    <>
      {lines.map((raw, i) => {
        const trimmed = raw.trim();
        if (!trimmed) return null;

        if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
          const cells = trimmed
            .slice(1, -1)
            .split("|")
            .map((c) => c.trim())
            .filter(Boolean);
          return (
            <div key={i} className="ai-bullet-line">
              <span className="ai-bullet-dot">•</span>
              <span>{renderInline(cells.join(" — "))}</span>
            </div>
          );
        }

        if (/^#{1,4}\s+/.test(trimmed)) {
          return (
            <div key={i} className="ai-section-heading">
              {renderInline(trimmed.replace(/^#{1,4}\s+/, ""))}
            </div>
          );
        }

        if (/^[*•-]\s+/.test(trimmed)) {
          return (
            <div key={i} className="ai-bullet-line">
              <span className="ai-bullet-dot">•</span>
              <span>{renderInline(trimmed.replace(/^[*•-]\s+/, ""))}</span>
            </div>
          );
        }

        return <p key={i}>{renderInline(trimmed)}</p>;
      })}
    </>
  );
}

function RecoveryWorkspaceContent() {
  const [code, setCode] = useState(`def merge_intervals(intervals):
    """Merge closed intervals without changing the input."""
    if not intervals:
        return []

    ordered = sorted(intervals, key=lambda pair: pair[0])
    merged = [ordered[0][:]]

    for start, end in ordered[1:]:
        if start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])

    return merged

# Check touching endpoints and non-mutating behavior
print(merge_intervals([[1, 3], [3, 5]]))`);

  const recoverySubtitle = (
    <div className="recovery-status-pill">
      <span className="recovery-dot" /> Reconciliation in progress
    </div>
  );

  const recoveryHeaderActions = (
    <div className="workspace-header-actions">
      <span className="session-timer">26:10 / 45:00</span>
      <Button secondary className="recovery-action-btn">
        Run queued · 1 →
      </Button>
      <Button secondary className="recovery-action-btn">
        Submit after sync →
      </Button>
    </div>
  );

  return (
    <Page
      className="workspace-page recovery-page"
      eyebrow="IV-2048 / C-7K2 · BACKEND ENGINEERING"
      title="The interview room"
      subtitle={recoverySubtitle}
      headerRight={recoveryHeaderActions}
    >
      {/* Connection restored alert */}
      <div className="connection-restored-alert">
        <div className="recovery-message">
          <h2>Connection restored. Your progress stayed with you.</h2>
          <p>Offline 24:00–26:10 · code synced · media uploading. Keep this tab open.</p>
        </div>
        <div className="media-upload-progress">
          <div className="progress-label">
            <span>18 / 26 CHUNKS · 69%</span>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: "69%" }} />
          </div>
        </div>
      </div>

      {/* Main 2-column grid: Code/Console + Reconnecting Rail (Video + Saved Clarification) */}
      <div className="workspace-grid recovery-grid">
        {/* Column 1: Editor & Console */}
        <section className="editor-section">
          <Panel className="problem-panel">
            <small>INTERVIEWER-ASSIGNED / COLLABORATIVE CODING DISCUSSION</small>
            <h2>Merge overlapping intervals</h2>
            <p>
              Merge closed intervals, including touching endpoints. Return a new
              list sorted by start without mutating the input.
            </p>
            <div className="examples">
              <code>[[1,3],[2,6],[8,10]] → [[1,6],[8,10]]</code>
              <code>[[1,3],[3,5]] → [[1,5]]</code>
            </div>
          </Panel>

          <Panel className="editor-panel">
            <div className="editor-meta">
              <span className="editor-file-badge">⌘ solution.py</span>
              <div className="editor-lang-group">
                <select aria-label="Programming language" className="editor-lang-select">
                  <option>Python 3.11</option>
                  <option>TypeScript</option>
                  <option>Java 21</option>
                </select>
                <span className="editor-charset">· UTF-8</span>
              </div>
            </div>
            <MonacoEditor
              value={code}
              onChange={setCode}
              preventClipboard={true}
              onClipboardBlocked={(action) => {
                securityAuditLogger.append("CLIPBOARD_RESTRICTED", {
                  action,
                  user: "C-7K2",
                });
              }}
            />
            <div className="editor-footer">
              SERVER CODE ACKNOWLEDGED · LOCAL COPY RETAINED{" "}
              <span>Ln 18 · Col 39</span>
            </div>
          </Panel>

          <TestResultsConsole isRecovery />
        </section>

        {/* Column 2: Reconnecting Video + Reconnection Event Chain */}
        <aside className="workspace-rail recovery-rail">
          <div className="rail-heading-row">
            <small>INTERVIEW ROOM / WEBRTC</small>
            <span className="reconnecting-pill">▪ Reconnecting</span>
          </div>

          <Panel className="participant-panel recovery-participant-panel">
            <div className="video-stack">
              <img
                src="/assets/participant-preview.jpeg"
                alt="Interviewer video reconnecting"
                className="main-video-feed"
              />
              <span className="video-tag">Interviewer I-014 · Reconnecting / Last frame</span>
            </div>
            <div className="self-video-row">
              <div className="self-video">
                <span className="self-video-badge">You · C-7K2</span>
              </div>
              <div className="self-video-info">
                <small>MIC ON / CAM ON</small>
                <p>Local capture active. Remote media reconnecting.</p>
              </div>
            </div>
            <div className="candidate-media-footer">
              <div className="proctor-stream-status">
                <span className="proctor-dot warning" />
                <span>LOCAL BUFFER ACTIVE · RECONNECTING</span>
              </div>
              <button
                type="button"
                className="leave-session-btn"
                onClick={() => navigate("/candidate")}
              >
                Leave
              </button>
            </div>
          </Panel>

          {/* Approved clarification panel retained during offline buffer */}
          <Panel className="approved-ai-panel recovery-ai-panel">
            <div className="panel-title-row">
              <h2>Shared AI window</h2>
              <span className="shared-badge">▪ Shared by interviewer</span>
            </div>
            
            <div className="clarification-block">
              <small>23:40 / APPROVED CLARIFICATION</small>
              <p className="clarification-text">
                Closed intervals [1,3] and [3,5] share an endpoint and belong in
                one interval.
              </p>
            </div>

            <div className="technical-feedback-box">
              <small>TECHNICAL FEEDBACK</small>
              <p>
                Run #2 verifies 6 of 8 tests. Review equality at the boundary; the latest edit has not been evaluated.
              </p>
            </div>

            <p className="ai-disclaimer">
              Saved clarification remains available. New remote AI requests are paused until reconciliation completes.
            </p>
          </Panel>
        </aside>
      </div>

      {/* Bottom Offline Event Chain & Audit Grid */}
      <div className="recovery-audit-grid">
        <Panel className="audit-card">
          <small>OFFLINE HISTORY / BUFFERED ACTIONS</small>
          <h3>Your local history, in order.</h3>
          <ul className="offline-event-list">
            <li><span>24:00</span> Local buffering started</li>
            <li><span>25:40–26:10</span> Code, events and media retained</li>
            <li><span>26:10</span> Connection returned; run #3 awaiting sync</li>
          </ul>
          <p className="audit-card-footer">
            2m 10s buffered locally. 5m 50s remained in this session's 8-minute buffer. Supported buffering range: 5–10 minutes.
          </p>
          <small className="audit-legal-note">
            No remote AI or Judge0 execution occurred while disconnected. New requests wait until reconciliation completes.
          </small>
        </Panel>

        <Panel className="audit-card">
          <small>HMAC-SHA256 / TAMPER-EVIDENT EVENT CHAIN</small>
          <h3>Your work is catching up.</h3>
          <div className="chain-stats-list">
            <div className="chain-stat-row">
              <span>Code edits</span>
              <b>46 / 46 synced</b>
            </div>
            <div className="chain-stat-row">
              <span>Tab events</span>
              <b>2 / 2 synced</b>
            </div>
            <div className="chain-stat-row">
              <span>5-second media chunks</span>
              <b>18 / 26 uploaded</b>
            </div>
            <div className="chain-stat-row">
              <span>Event chain</span>
              <b>46 / 46 verified</b>
            </div>
          </div>
          <p className="audit-card-footer">
            Local copies are retained during upload. Chain verification supports continuity checks; it cannot prove all activity was captured. Network disruption alone is not misconduct.
          </p>
        </Panel>
      </div>

      <div className="recovery-footer-status">
        <span>LOCAL SAVE 26:10 / CODE ACKNOWLEDGED / KEEP THIS TAB OPEN</span>
      </div>
    </Page>
  );
}

function MicIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>
      <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
      <line x1="12" y1="19" x2="12" y2="23"/>
      <line x1="8" y1="23" x2="16" y2="23"/>
    </svg>
  );
}

function CameraIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M23 7l-7 5 7 5V7z"/>
      <rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>
    </svg>
  );
}

function SettingsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="12" r="3"/>
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>
    </svg>
  );
}