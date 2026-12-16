"""Seed idempotent demo interviewer and candidate accounts for local verification."""

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from intervia.core.database import VaultSessionLocal, vault_engine
from intervia.domains.auth.models import User, UserRole
from intervia.domains.auth.repository import UserRepository
from intervia.domains.auth.service import AuthService

DEMO_USERS = [
    {
        "email": "interviewer@intervia.dev",
        "full_name": "Alex Rivera (Demo Interviewer)",
        "password": "InterviaDemo#2026",
        "role": UserRole.INTERVIEWER,
        "organization_name": "Intervia Demo Corp",
    },
    {
        "email": "candidate@intervia.dev",
        "full_name": "Jordan Patel (Demo Candidate)",
        "password": "InterviaDemo#2026",
        "role": UserRole.STUDENT,
        "organization_name": None,
    },
]


async def seed() -> None:
    try:
        async with VaultSessionLocal() as session:
            repo = UserRepository(session)
            auth_service = AuthService(session)

            for spec in DEMO_USERS:
                existing = await repo.get_by_email(spec["email"])
                if existing:
                    existing.full_name = spec["full_name"]
                    existing.hashed_password = auth_service._hash_password(spec["password"])
                    existing.role = spec["role"]
                    existing.organization_name = spec["organization_name"]
                    existing.is_active = True
                    existing.terms_accepted = True
                    await session.commit()
                    await session.refresh(existing)
                    print(f"Updated demo user: {existing.email} ({existing.role.value}) id={existing.id}")
                else:
                    user = User(
                        email=spec["email"],
                        full_name=spec["full_name"],
                        hashed_password=auth_service._hash_password(spec["password"]),
                        role=spec["role"],
                        organization_name=spec["organization_name"],
                        is_active=True,
                        terms_accepted=True,
                    )
                    created = await repo.create(user)
                    print(f"Created demo user: {created.email} ({created.role.value}) id={created.id}")
    finally:
        await vault_engine.dispose()


if __name__ == "__main__":
    asyncio.run(seed())
