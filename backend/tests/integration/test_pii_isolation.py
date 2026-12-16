import pytest
from intervia.infrastructure.privacy.leak_scanner import ZeroPIILeakScanner
from fastapi import HTTPException

def test_pii_isolation_blocks_emails():
    leaky_transcript = "The candidate's email is john.doe@gmail.com, they did well."
    
    with pytest.raises(HTTPException) as exc_info:
        ZeroPIILeakScanner.assert_no_pii(leaky_transcript)
        
    assert exc_info.value.status_code == 500
    assert "Zero-PII Policy Violation" in exc_info.value.detail

def test_pii_isolation_allows_clean_data():
    clean_transcript = "The candidate explained binary search trees perfectly."
    
    # Should not raise an exception
    ZeroPIILeakScanner.assert_no_pii(clean_transcript)


def test_presidio_redacts_pii_but_preserves_degrees_tools_and_projects():
    from intervia.infrastructure.privacy.presidio_engine import pii_shield

    sample = (
        "Aman Rawat\n"
        "Bhopal, Madhya Pradesh, India\n"
        "+91 9876543210 | aman@example.com | github.com/amanrawat | 2024BCS0123\n"
        "Integrated B.Tech + M.Tech in Information Technology\n"
        "Full Stack Developer Intern – Budding Mariners\n"
        "Tools: Git, GitHub, VS Code, Postman, Vercel\n"
        "Intervia – AI Technical Interview Platform"
    )
    scrubbed, mapping = pii_shield.scrub_text_and_return_map(sample)
    assert "Aman Rawat" not in scrubbed
    assert "Bhopal" not in scrubbed
    assert "9876543210" not in scrubbed
    assert "aman@example.com" not in scrubbed
    assert "2024BCS0123" not in scrubbed
    assert "B.Tech" in scrubbed and "M.Tech" in scrubbed
    assert "Postman" in scrubbed and "Vercel" in scrubbed
    assert "Intervia" in scrubbed
    assert "Budding Mariners" in scrubbed
    assert len(mapping) >= 5