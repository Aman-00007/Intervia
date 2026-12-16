import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from intervia.domains.stage_d_reconciliation.router import router, get_reconciliation_repo

app = FastAPI()
app.include_router(router)


class _DummyReconRepo:
    async def create_reconnect_audit(self, **kwargs):
        return None


app.dependency_overrides[get_reconciliation_repo] = lambda: _DummyReconRepo()
client = TestClient(app)


def test_sync_chain_endpoint_rejects_tampering():
    payload = {
        "session_id": "test-123",
        "offline_duration_sec": 12,
        "events": [
            {"seq": 1, "timestamp_ms": 500, "event_type": "INSERT", "hmac_hash": "invalid"}
        ],
    }
    response = client.post("/sync-chain", json=payload)

    # Must explicitly reject with HTTP 403 Forbidden
    assert response.status_code == 403
    assert "tampering detected" in response.json()["detail"]