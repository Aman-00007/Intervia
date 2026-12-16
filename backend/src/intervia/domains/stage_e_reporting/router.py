# src/intervia/domains/stage_e_reporting/router.py
import asyncio
import os
from typing import Any, Dict, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from intervia.core.database import get_ops_db
from intervia.domains.stage_e_reporting.doc_exporter import DocumentExporterService
from intervia.domains.stage_e_reporting.repository import ReportingRepository
from intervia.domains.stage_e_reporting.service import ReportingService
from intervia.domains.stage_e_reporting.session_store import (
    compile_session_report,
    get_session_record,
    record_human_evaluation,
)

router = APIRouter(tags=["Stage E: Reporting"])


def get_reporting_repo(db_session: AsyncSession = Depends(get_ops_db)) -> ReportingRepository:
    return ReportingRepository(db_session)


def get_reporting_service(repo: ReportingRepository = Depends(get_reporting_repo)) -> ReportingService:
    return ReportingService(repo)


def _build_pdf_payload(rec: Dict[str, Any]) -> Dict[str, Any]:
    ai = rec.get("ai_assessment") or {}
    return {
        "session_id": rec.get("session_id"),
        "candidate_name": "Candidate (Tokenized C-7K2)",
        "question_title": rec.get("question_title", "Technical Interview"),
        "language": rec.get("language", "Python 3.11"),
        "duration_formatted": rec.get("duration_formatted", "00:00"),
        "passed_count": rec.get("passed_count", 0),
        "total_count": rec.get("total_count", 0),
        "questions_attempted": rec.get("questions_attempted", []),
        "composite_score": ai.get("composite_score", "N/A"),
        "hiring_recommendation": ai.get("hiring_recommendation", "Pending"),
        "human_evaluation": rec.get("human_evaluation"),
        "human_notes": rec.get("human_notes", ""),
        "transcript_summary": ai.get("transcript_summary", "Interview completed."),
        "strengths": ai.get("strengths", []),
        "weaknesses": ai.get("weaknesses", []),
        "risk_flags": ai.get("risk_flags", ["None"]),
        "security_alerts": rec.get("security_alerts", []),
        "shared_ai_messages": rec.get("shared_ai_messages", []),
        "latest_code": rec.get("latest_code", ""),
    }


class FinalizeReportDTO(BaseModel):
    question_title: Optional[str] = None
    language: Optional[str] = None
    duration_formatted: Optional[str] = None
    latest_code: Optional[str] = None
    passed_count: Optional[int] = None
    total_count: Optional[int] = None


class HumanEvaluationDTO(BaseModel):
    session_id: str
    evaluation: str
    notes: str = ""


@router.post("/{session_id}/finalize")
async def finalize_session_report(session_id: str, payload: FinalizeReportDTO):
    """Compiles the full interview report from recorded activity and renders the PDF."""
    rec = await compile_session_report(session_id, overrides=payload.model_dump())
    pdf_path = f"/tmp/report_{session_id}.pdf"
    await asyncio.to_thread(DocumentExporterService.render_report_pdf, _build_pdf_payload(rec), pdf_path)
    return {"status": "ready", "report": rec}


@router.post("/{session_id}/generate")
async def trigger_report_generation(
    session_id: str,
    candidate_id: str,
    background_tasks: BackgroundTasks,
):
    """Triggers compilation & PDF generation for a completed session."""
    async def _run():
        rec = await compile_session_report(session_id)
        pdf_path = f"/tmp/report_{session_id}.pdf"
        await asyncio.to_thread(DocumentExporterService.render_report_pdf, _build_pdf_payload(rec), pdf_path)

    background_tasks.add_task(_run)
    return {"message": "Report generation started", "session_id": session_id, "candidate_id": candidate_id}


@router.get("/{session_id}/student")
async def get_student_report(session_id: str):
    """Returns the candidate's real interview report based on recorded session activity."""
    rec = get_session_record(session_id)
    if not rec.get("ai_assessment"):
        rec = await compile_session_report(session_id)
    ai = rec.get("ai_assessment") or {}
    return {
        "session_id": session_id,
        "question_title": rec.get("question_title"),
        "language": rec.get("language"),
        "duration_formatted": rec.get("duration_formatted"),
        "passed_count": rec.get("passed_count", 0),
        "total_count": rec.get("total_count", 0),
        "questions_attempted": rec.get("questions_attempted", []),
        "test_runs": rec.get("test_runs", []),
        "latest_code": rec.get("latest_code", ""),
        "transcript_summary": ai.get("transcript_summary", ""),
        "strengths": ai.get("strengths", []),
        "weaknesses": ai.get("weaknesses", []),
        "skill_radar": [],
        "growth_roadmap": [],
    }


@router.get("/{session_id}/executive")
async def get_executive_report(session_id: str):
    """Returns the interviewer's full executive report including proctor alerts, AI audit, and code."""
    rec = get_session_record(session_id)
    if not rec.get("ai_assessment"):
        rec = await compile_session_report(session_id)
    ai = rec.get("ai_assessment") or {}
    return {
        "session_id": session_id,
        "question_title": rec.get("question_title"),
        "language": rec.get("language"),
        "duration_formatted": rec.get("duration_formatted"),
        "passed_count": rec.get("passed_count", 0),
        "total_count": rec.get("total_count", 0),
        "questions_attempted": rec.get("questions_attempted", []),
        "test_runs": rec.get("test_runs", []),
        "security_alerts": rec.get("security_alerts", []),
        "shared_ai_messages": rec.get("shared_ai_messages", []),
        "latest_code": rec.get("latest_code", ""),
        "human_evaluation": rec.get("human_evaluation"),
        "human_notes": rec.get("human_notes", ""),
        "hiring_recommendation": rec.get("human_evaluation") or ai.get("hiring_recommendation", "Pending"),
        "composite_score": ai.get("composite_score", "N/A"),
        "risk_flags": ai.get("risk_flags", ["None"]),
        "transcript_summary": ai.get("transcript_summary", ""),
        "strengths": ai.get("strengths", []),
        "weaknesses": ai.get("weaknesses", []),
    }


@router.post("/human-evaluation")
async def save_human_evaluation(payload: HumanEvaluationDTO):
    """Saves the interviewer's final decision and notes, and refreshes the PDF."""
    rec = record_human_evaluation(payload.session_id, payload.evaluation, payload.notes)
    if not rec.get("ai_assessment"):
        rec = await compile_session_report(payload.session_id)
    pdf_path = f"/tmp/report_{payload.session_id}.pdf"
    await asyncio.to_thread(DocumentExporterService.render_report_pdf, _build_pdf_payload(rec), pdf_path)
    return {"status": "saved", "evaluation": payload.evaluation}


@router.get("/{session_id}/download-pdf")
async def download_pdf(session_id: str, role: str = "executive"):
    """Generates and downloads either the candidate reflection PDF or private executive PDF."""
    safe_role = "student" if role == "student" else "executive"
    pdf_path = f"/tmp/report_{session_id}_{safe_role}.pdf"
    rec = get_session_record(session_id)
    if not rec.get("ai_assessment"):
        rec = await compile_session_report(session_id)
    await asyncio.to_thread(DocumentExporterService.render_report_pdf, _build_pdf_payload(rec), pdf_path, safe_role)

    if not os.path.exists(pdf_path):
        raise HTTPException(status_code=500, detail="PDF generation failed.")

    return FileResponse(
        pdf_path,
        media_type="application/pdf",
        filename=f"Intervia_{safe_role.capitalize()}_Report_{session_id}.pdf",
    )
