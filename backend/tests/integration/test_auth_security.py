from datetime import datetime, timedelta, timezone
import uuid
import jwt
from fastapi.testclient import TestClient

from intervia.core.config import settings
from intervia.core.database import get_ops_db, get_vault_db
from intervia.domains.auth.models import UserRole as AuthUserRole
from intervia.domains.auth.router import get_current_user
from intervia.domains.auth.schemas import UserResponse
from intervia.domains.auth.service import AuthService
from intervia.main import app

client = TestClient(app)


async def _dummy_db():
    yield None


def test_register_rejects_invalid_email_and_short_password():
    res = client.post(
        "/v1/auth/register/recruiter",
        json={
            "full_name": "Test Admin",
            "organization_name": "Test Org",
            "email": "not-an-email",
            "password": "short",
            "terms_accepted": True,
        },
    )
    assert res.status_code == 422
    locs = [err["loc"][-1] for err in res.json()["detail"]]
    assert "email" in locs
    assert "password" in locs


def test_protected_endpoint_rejects_missing_and_invalid_jwt():
    res_missing = client.get("/v1/auth/me")
    assert res_missing.status_code == 401

    res_bad = client.get("/v1/auth/me", headers={"Authorization": "Bearer invalid.jwt.token"})
    assert res_bad.status_code == 401


def test_rbac_blocks_student_from_interviewer_routes():
    async def _mock_candidate_user():
        return UserResponse(
            id=uuid.uuid4(),
            email="student@example.com",
            full_name="Student User",
            role=AuthUserRole.STUDENT,
            organization_name=None,
            created_at=datetime.now(timezone.utc),
        )

    app.dependency_overrides[get_current_user] = _mock_candidate_user
    app.dependency_overrides[get_ops_db] = _dummy_db
    try:
        res = client.get("/v1/dashboard/interviewer", headers={"Authorization": "Bearer dummy"})
        assert res.status_code == 403
    finally:
        app.dependency_overrides.clear()


def test_rbac_blocks_interviewer_from_student_onboarding_routes():
    token = jwt.encode(
        {
            "sub": str(uuid.uuid4()),
            "role": "INTERVIEWER",
            "exp": datetime.now(timezone.utc) + timedelta(minutes=15),
        },
        settings.JWT_SECRET_KEY,
        algorithm=settings.JWT_ALGORITHM,
    )
    app.dependency_overrides[get_vault_db] = _dummy_db
    try:
        res = client.post(
            "/v1/onboarding/consent",
            headers={"Authorization": f"Bearer {token}"},
            json={
                "real_full_name": "Test",
                "real_email": "test@example.com",
                "is_above_18_verified": True,
                "purposes_accepted": {"camera_audio": True, "ai_processing": True, "data_retention": True},
            },
        )
        assert res.status_code == 403
    finally:
        app.dependency_overrides.clear()


def test_bcrypt_password_hashing_and_verification():
    svc = AuthService(session=None)  # type: ignore[arg-type]
    hashed = svc._hash_password("InterviaDemo#2026")
    assert hashed != "InterviaDemo#2026"
    assert svc._verify_password("InterviaDemo#2026", hashed) is True
    assert svc._verify_password("WrongPassword#2026", hashed) is False
