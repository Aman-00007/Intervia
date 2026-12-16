# src/intervia/domains/stage_b_workspace/router.py
import time
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from sqlalchemy.ext.asyncio import AsyncSession
from typing import Any, Dict, List, Optional
import json
from pydantic import BaseModel
from datetime import datetime
from uuid import UUID
from sqlalchemy import insert
from intervia.domains.stage_b_workspace.models import Transcript 
from fastapi import BackgroundTasks
from intervia.workers.job_compile_reports import compile_interview_reports


from intervia.core.database import get_ops_db
from intervia.domains.stage_b_workspace.schemas import (
    CodeRunDTO, CodeRunResponseDTO, SharedAIPromptDTO, SharedAIResponseDTO
)
from intervia.domains.stage_b_workspace.models import SecurityLog
from intervia.domains.stage_b_workspace.service import WorkspaceService
from intervia.domains.stage_b_workspace.repository import WorkspaceRepository
from intervia.infrastructure.sandbox_exec.yjs_crdt_hub import yjs_crdt_hub

router = APIRouter(tags=["Stage B: Live Workspace"])

def get_workspace_service(db_session: AsyncSession = Depends(get_ops_db)) -> WorkspaceService:
    repo = WorkspaceRepository(db_session)
    return WorkspaceService(repo)

# ==========================================
# 1. STANDARD HTTP ENDPOINTS
# ==========================================

@router.post("/run", response_model=CodeRunResponseDTO)
async def run_candidate_code(
    payload: CodeRunDTO,
    service: WorkspaceService = Depends(get_workspace_service)
):
    """Executes candidate code via Judge0 and logs telemetry."""
    return await service.execute_code(payload)


class RunTestsDTO(BaseModel):
    session_id: UUID
    language: str = "python"
    source_code: str
    question_id: Optional[str] = None
    function_name: Optional[str] = None
    test_cases: Optional[List[Dict[str, Any]]] = None
    mode: str = "sample"  # "sample" runs first 3 tests; "submit" runs all tests


@router.post("/run-tests")
async def run_workspace_tests(
    payload: RunTestsDTO,
    service: WorkspaceService = Depends(get_workspace_service),
):
    """Executes candidate code against sample (3) or full submit test suite."""
    from intervia.domains.stage_b_workspace.question_bank import load_questions

    fn_name = payload.function_name or "merge_intervals"
    t_cases = payload.test_cases
    if payload.question_id and not t_cases:
        questions = load_questions()
        matched = next((q for q in questions if q.get("id") == payload.question_id), None)
        if matched:
            fn_name = payload.function_name or matched.get("function_name", "merge_intervals")
            t_cases = matched.get("test_cases")

    return await service.run_test_suite(
        session_id=payload.session_id,
        language=payload.language,
        source_code=payload.source_code,
        function_name=fn_name,
        custom_test_cases=t_cases,
        mode=payload.mode,
    )


class QuestionSaveDTO(BaseModel):
    id: Optional[str] = None
    title: str
    description: str
    examples: List[str] = []
    function_name: str = "solve"
    starter_python: str = ""
    starter_js: str = ""
    starter_cpp: str = ""
    source: str = "custom"
    source_url: str = ""
    test_cases: List[Dict[str, Any]] = []


class QuestionUrlDTO(BaseModel):
    url: str


@router.get("/questions")
async def list_questions():
    """Returns all saved interview questions from the Question Bank."""
    from intervia.domains.stage_b_workspace.question_bank import load_questions
    return {"questions": load_questions()}


@router.post("/questions")
async def save_question(payload: QuestionSaveDTO):
    """Creates or updates a custom/imported question with test cases."""
    from intervia.domains.stage_b_workspace.question_bank import add_or_update_question
    saved = add_or_update_question(payload.model_dump())
    return {"question": saved}


@router.delete("/questions/{question_id}")
async def remove_question(question_id: str):
    """Deletes a question from the Question Bank."""
    from intervia.domains.stage_b_workspace.question_bank import delete_question
    if not delete_question(question_id):
        raise HTTPException(status_code=404, detail="Question not found")
    return {"status": "deleted"}


@router.post("/questions/parse-pdf")
async def parse_question_pdf(file: UploadFile = File(...)):
    """Extracts a coding question and test cases from an uploaded PDF or TXT/MD file."""
    from intervia.domains.stage_b_workspace.question_bank import _structure_with_nemotron, extract_text_from_pdf
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Empty file")
    filename = (file.filename or "").lower()
    if filename.endswith((".txt", ".md")):
        raw_text = raw_bytes.decode("utf-8", errors="ignore").strip()
        source = "txt"
    else:
        raw_text = extract_text_from_pdf(raw_bytes)
        source = "pdf"
    if not raw_text:
        raise HTTPException(status_code=400, detail="Could not extract text from file")
    structured = await _structure_with_nemotron(raw_text, source=source)
    return {"question": structured}


@router.post("/questions/parse-url")
async def parse_question_url(payload: QuestionUrlDTO):
    """Fetches a coding problem from LeetCode or another platform URL and auto-structures it."""
    from intervia.domains.stage_b_workspace.question_bank import parse_question_from_url
    try:
        structured = await parse_question_from_url(payload.url.strip())
        return {"question": structured}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Failed to import from URL: {str(exc)}")

@router.post("/ai-chat", response_model=SharedAIResponseDTO)
async def ask_shared_ai(
    payload: SharedAIPromptDTO,
    service: WorkspaceService = Depends(get_workspace_service)
):
    """Sends candidate query to Nebius AI and returns strict pedagogical hints."""
    return await service.handle_ai_chat(payload)

# ==========================================
# 2. ANTI-CHEAT TELEMETRY (Figma: Tab Switching)
# ==========================================

class SecurityEventDTO(BaseModel):
    session_id: UUID
    event_type: str  # "TAB_SWITCH", "PASTE_BLOCKED", "FULLSCREEN_EXIT"
    timestamp: datetime
    details: dict = {}

@router.post("/security-event")
async def log_security_event(
    payload: SecurityEventDTO,
    db: AsyncSession = Depends(get_ops_db)
):
    """
    Receives anti-cheat telemetry from the frontend and saves it.
    """
    new_log = SecurityLog(
        session_id=payload.session_id,
        event_type=payload.event_type,
        details=payload.details
    )
    db.add(new_log)
    await db.commit()
    
    return {"status": "logged", "event": payload.event_type}

# ==========================================
# 3. REAL-TIME WEBSOCKETS
# ==========================================

# --- A. Yjs Collaborative Code Editor ---
@router.websocket("/ws/yjs/{session_id}")
async def yjs_websocket_endpoint(websocket: WebSocket, session_id: str):
    """Real-time collaborative editing endpoint (Yjs)."""
    await yjs_crdt_hub.handle_websocket(session_id, websocket)

# --- B. WebRTC Video/Audio Signaling ---
class WebRTCManager:
    def __init__(self):
        self.rooms: Dict[str, List[WebSocket]] = {}
    
    async def connect(self, ws: WebSocket, room_id: str):
        await ws.accept()
        if room_id not in self.rooms: 
            self.rooms[room_id] = []
        self.rooms[room_id].append(ws)
        
    def disconnect(self, ws: WebSocket, room_id: str):
        if room_id in self.rooms and ws in self.rooms[room_id]:
            self.rooms[room_id].remove(ws)
            if not self.rooms[room_id]:
                del self.rooms[room_id]

    async def broadcast(self, message: str, room_id: str):
        for connection in self.rooms.get(room_id, []):
            await connection.send_text(message)

webrtc_manager = WebRTCManager()

@router.websocket("/ws/webrtc/{session_id}")
async def webrtc_signaling(websocket: WebSocket, session_id: str):
    """
    Handles WebRTC Offer/Answer/ICE candidates for the live video feed.
    """
    await webrtc_manager.connect(websocket, session_id)
    try:
        while True:
            data = await websocket.receive_text()
            await webrtc_manager.broadcast(data, session_id)
    except WebSocketDisconnect:
        webrtc_manager.disconnect(websocket, session_id)

# --- C. Private vs Shared AI Window & Live Room State ---
class SharedAIManager:
    def __init__(self):
        self.sessions: Dict[str, dict] = {}

    def _get_session(self, session_id: str) -> dict:
        if session_id not in self.sessions:
            from intervia.domains.stage_b_workspace.question_bank import load_questions
            questions = load_questions()
            self.sessions[session_id] = {
                "is_shared": False,
                "coding_window_open": False,
                "session_ended": False,
                "session_summary": None,
                "editor_language": "python",
                "started_at_ms": None,
                "active_question": questions[0] if questions else None,
                "approved_clarification": "Closed intervals [1,3] and [3,5] share an endpoint and belong in one interval.",
                "shared_messages": [],
                "latest_tests": None,
                "INTERVIEWER": [],
                "CANDIDATE": [],
            }
        return self.sessions[session_id]

    async def _send_to_role(self, session_id: str, role: str, payload: dict):
        session = self._get_session(session_id)
        dead: list[WebSocket] = []
        raw = json.dumps(payload)
        for ws in list(session[role]):
            try:
                await ws.send_text(raw)
            except Exception:
                dead.append(ws)
        for ws in dead:
            if ws in session[role]:
                session[role].remove(ws)

    async def broadcast_all(self, session_id: str, payload: dict):
        await self._send_to_role(session_id, "INTERVIEWER", payload)
        await self._send_to_role(session_id, "CANDIDATE", payload)

    async def connect(self, ws: WebSocket, session_id: str, role: str):
        await ws.accept()
        session = self._get_session(session_id)
        # Reset stale ended state when interviewer starts/rejoins a fresh session
        if role == "INTERVIEWER" and session.get("session_ended"):
            session["session_ended"] = False
            session["session_summary"] = None
            session["coding_window_open"] = False
            session["started_at_ms"] = None
            session["latest_tests"] = None

        if ws not in session[role]:
            session[role].append(ws)

        interviewer_online = len(session["INTERVIEWER"]) > 0
        candidate_online = len(session["CANDIDATE"]) > 0
        if interviewer_online and candidate_online and not session.get("started_at_ms"):
            session["started_at_ms"] = int(time.time() * 1000)

        # Send current room state immediately on connect
        await ws.send_text(json.dumps({
            "type": "AI_SHARING_STATE",
            "is_shared": session["is_shared"],
            "coding_window_open": session["coding_window_open"],
            "session_ended": session["session_ended"],
            "session_summary": session["session_summary"],
            "editor_language": session.get("editor_language", "python"),
            "started_at_ms": session.get("started_at_ms"),
            "interviewer_online": interviewer_online,
            "candidate_online": candidate_online,
            "active_question": session["active_question"],
            "approved_clarification": session["approved_clarification"],
            "shared_messages": session["shared_messages"],
            "latest_tests": session["latest_tests"],
        }))
        await self.broadcast_all(session_id, {
            "type": "PRESENCE_STATE",
            "interviewer_online": interviewer_online,
            "candidate_online": candidate_online,
            "started_at_ms": session.get("started_at_ms"),
        })

    async def disconnect_and_notify(self, ws: WebSocket, session_id: str, role: str):
        if session_id in self.sessions and ws in self.sessions[session_id][role]:
            self.sessions[session_id][role].remove(ws)
            session = self.sessions[session_id]
            await self.broadcast_all(session_id, {
                "type": "PRESENCE_STATE",
                "interviewer_online": len(session["INTERVIEWER"]) > 0,
                "candidate_online": len(session["CANDIDATE"]) > 0,
                "started_at_ms": session.get("started_at_ms"),
            })

    async def toggle_sharing(self, session_id: str, is_shared: bool):
        session = self._get_session(session_id)
        session["is_shared"] = is_shared
        await self.broadcast_all(session_id, {
            "type": "AI_SHARING_STATE",
            "is_shared": is_shared,
            "approved_clarification": session["approved_clarification"],
            "shared_messages": session["shared_messages"],
        })

    async def relay_message(self, session_id: str, sender_role: str, raw_message: str):
        session = self._get_session(session_id)
        try:
            data = json.loads(raw_message)
        except Exception:
            data = {"type": "CHAT", "text": raw_message}

        msg_type = data.get("type")

        if msg_type == "SET_LANGUAGE":
            lang = data.get("language")
            if isinstance(lang, str) and lang:
                session["editor_language"] = lang
                await self.broadcast_all(session_id, {
                    "type": "LANGUAGE_STATE",
                    "language": lang,
                    "code": data.get("code"),
                })
            return

        if msg_type == "END_SESSION" and sender_role == "INTERVIEWER":
            session["session_ended"] = True
            session["session_summary"] = data.get("summary")
            await self.broadcast_all(session_id, {
                "type": "SESSION_ENDED",
                "summary": session["session_summary"],
            })
            return

        if msg_type == "TOGGLE_CODING_WINDOW" and sender_role == "INTERVIEWER":
            session["coding_window_open"] = bool(data.get("is_open"))
            await self.broadcast_all(session_id, {
                "type": "CODING_WINDOW_STATE",
                "coding_window_open": session["coding_window_open"],
                "active_question": session["active_question"],
            })
            return

        if msg_type == "SET_ACTIVE_QUESTION" and sender_role == "INTERVIEWER":
            session["active_question"] = data.get("question")
            session["latest_tests"] = None
            try:
                from intervia.domains.stage_e_reporting.session_store import record_active_question
                q_title = (session["active_question"] or {}).get("title", "")
                if q_title:
                    record_active_question(session_id, q_title)
            except Exception:
                pass
            await self.broadcast_all(session_id, {
                "type": "ACTIVE_QUESTION_STATE",
                "active_question": session["active_question"],
            })
            return

        if msg_type == "STAGE_CLARIFICATION" and sender_role == "INTERVIEWER":
            session["approved_clarification"] = data.get("text", "")
            await self.broadcast_all(session_id, {
                "type": "AI_SHARING_STATE",
                "is_shared": session["is_shared"],
                "approved_clarification": session["approved_clarification"],
                "shared_messages": session["shared_messages"],
            })
            return

        if msg_type == "TEST_RESULTS":
            session["latest_tests"] = data.get("results")
            await self.broadcast_all(session_id, {
                "type": "TEST_RESULTS",
                "results": session["latest_tests"],
            })
            return

        if msg_type == "SECURITY_ALERT" and sender_role == "CANDIDATE":
            try:
                from intervia.domains.stage_e_reporting.session_store import record_security_alert
                record_security_alert(
                    session_id,
                    data.get("event_type", "SECURITY_EVENT"),
                    data.get("detail", ""),
                    data.get("timestamp", ""),
                )
            except Exception:
                pass
            await self._send_to_role(session_id, "INTERVIEWER", {
                "type": "SECURITY_ALERT",
                "event_type": data.get("event_type", "SECURITY_EVENT"),
                "detail": data.get("detail", ""),
                "timestamp": data.get("timestamp", ""),
            })
            return

        if msg_type == "SHARED_AI_MESSAGE":
            entry = {
                "sender": sender_role,
                "prompt": data.get("prompt", ""),
                "response": data.get("response", ""),
            }
            session["shared_messages"].append(entry)
            session["shared_messages"] = session["shared_messages"][-20:]
            try:
                from intervia.domains.stage_e_reporting.session_store import record_shared_ai_message
                record_shared_ai_message(session_id, sender_role, entry["prompt"], entry["response"])
            except Exception:
                pass
            await self.broadcast_all(session_id, {
                "type": "SHARED_AI_MESSAGE",
                "entry": entry,
                "shared_messages": session["shared_messages"],
            })
            return

        # Generic fallback relay
        if sender_role == "INTERVIEWER":
            await self._send_to_role(session_id, "INTERVIEWER", data)
            if session["is_shared"]:
                await self._send_to_role(session_id, "CANDIDATE", data)
        elif sender_role == "CANDIDATE" and session["is_shared"]:
            await self.broadcast_all(session_id, data)


ai_manager = SharedAIManager()


class AIToggleDTO(BaseModel):
    session_id: str
    is_shared: bool


@router.post("/ai-toggle")
async def toggle_ai_sharing(payload: AIToggleDTO):
    """Toggles whether the AI window is visible to the candidate and broadcasts over WebSocket."""
    await ai_manager.toggle_sharing(payload.session_id, payload.is_shared)
    return {"status": "success", "is_shared": payload.is_shared}


@router.websocket("/ws/ai/{session_id}/{role}")
async def websocket_shared_ai(websocket: WebSocket, session_id: str, role: str):
    """
    Role-based WebSocket for the AI Window & live test sync.
    Role must be 'INTERVIEWER' or 'CANDIDATE'.
    """
    if role not in ["INTERVIEWER", "CANDIDATE"]:
        await websocket.close(code=1008)
        return

    await ai_manager.connect(websocket, session_id, role)
    try:
        while True:
            data = await websocket.receive_text()
            await ai_manager.relay_message(session_id, role, data)
    except WebSocketDisconnect:
        await ai_manager.disconnect_and_notify(websocket, session_id, role)

@router.post("/end-interview")
async def end_interview(
    session_id: UUID, 
    candidate_id: str, 
    background_tasks: BackgroundTasks
):
    """
    Called when the interviewer clicks 'End interview'.
    It immediately returns success to the UI, while the heavy AI report generation 
    happens in the background so the interviewer doesn't have to wait.
    """
    # This tells FastAPI to run your worker in the background
    background_tasks.add_task(compile_interview_reports, session_id, candidate_id)
    
    return {
        "status": "success", 
        "message": "Interview ended. Report generation started in the background."
    }
class TranscriptDTO(BaseModel):
    session_id: UUID
    speaker: str # "STUDENT" or "INTERVIEWER"
    text_content: str

@router.post("/transcript")
async def receive_transcript(
    payload: TranscriptDTO,
    db: AsyncSession = Depends(get_ops_db)
):
    """Receives local STT text from the frontend, applies PII shield, and saves."""
    from intervia.infrastructure.privacy.presidio_engine import pii_shield
    
    # 1. Scrub any PII that slipped through the browser
    safe_text = pii_shield.scrub_text(payload.text_content)
    
    # 2. Save to DB
    await db.execute(insert(Transcript).values(
        session_id=payload.session_id,
        speaker=payload.speaker,
        text_content=safe_text
    ))
    await db.commit()
    return {"status": "saved"}