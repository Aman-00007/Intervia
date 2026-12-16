from enum import Enum
import jwt
from jwt.exceptions import InvalidTokenError
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials

from intervia.core.config import settings

security = HTTPBearer()


class UserRole(str, Enum):
    STUDENT = "student"
    INTERVIEWER = "interviewer"
    ADMIN = "admin"


class RequireRole:
    """Dependency that verifies JWT tokens and checks user roles."""

    def __init__(self, allowed_roles: list[UserRole]):
        self.allowed_roles = allowed_roles

    async def __call__(self, credentials: HTTPAuthorizationCredentials = Depends(security)) -> dict:
        token = credentials.credentials
        try:
            payload = jwt.decode(
                token,
                settings.JWT_SECRET_KEY,
                algorithms=[settings.JWT_ALGORITHM],
            )
            user_id = payload.get("sub")
            raw_role = str(payload.get("role", "")).lower()
            if not user_id or not raw_role:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Invalid token payload",
                )
        except InvalidTokenError as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Could not validate credentials",
            ) from exc

        normalized_role = "student" if raw_role == "candidate" else raw_role
        allowed = {r.value.lower() for r in self.allowed_roles}
        if normalized_role not in allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Role '{raw_role}' is not authorized for this endpoint.",
            )

        return {
            "user_id": user_id,
            "role": normalized_role,
        }