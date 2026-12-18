import re
from presidio_analyzer import AnalyzerEngine, RecognizerRegistry, PatternRecognizer, Pattern
from presidio_analyzer.nlp_engine import NlpEngineProvider
from presidio_anonymizer import AnonymizerEngine
from presidio_anonymizer.entities import OperatorConfig

PII_ENTITIES = [
    "PERSON",
    "LOCATION",
    "EMAIL_ADDRESS",
    "IN_PHONE",
    "PHONE_NUMBER",
    "ROLL_NUMBER",
    "GITHUB_HANDLE",
    "URL",
]

TECH_DOTTED_TERMS = {
    "node.js",
    "react.js",
    "next.js",
    "express.js",
    "vue.js",
    "nuxt.js",
    "three.js",
    "chart.js",
    "d3.js",
    "socket.io",
    "b.tech",
    "m.tech",
    "b.sc",
    "m.sc",
    "b.e",
    "m.e",
    "b.com",
    "m.com",
    "ph.d",
}

NON_PII_ALLOWLIST = {
    "vercel",
    "render",
    "netlify",
    "heroku",
    "railway",
    "supabase",
    "firebase",
    "postman",
    "monaco",
    "docker",
    "kubernetes",
    "fastapi",
    "django",
    "flask",
    "pytorch",
    "tensorflow",
    "numpy",
    "pandas",
    "matplotlib",
    "networkx",
    "presidio",
    "nemotron",
    "nvidia",
    "qwen",
    "halueval",
    "truthfulqa",
    "leetcode",
    "hackerrank",
    "codeforces",
    "codechef",
    "geeksforgeeks",
    "forage",
    "coursera",
    "udemy",
    "mongodb",
    "postgresql",
    "mysql",
    "github",
    "linkedin",
    "android studio",
    "vs code",
    "visual studio code",
}


class PrivacyEngine:
    def __init__(self) -> None:
        # 1. Define custom Regex Patterns
        indian_phone_pattern = Pattern(
            name="indian_phone",
            regex=r"(?:\+91|91)?[-\s]?[6-9]\d{9}",
            score=0.85,
        )
        # Require at least one digit so normal English words (e.g. "developer") never match
        roll_number_pattern = Pattern(
            name="roll_number",
            regex=r"\b(?=[A-Z0-9]*\d)[A-Z0-9]{7,15}\b",
            score=0.65,
        )
        github_pattern = Pattern(
            name="github_handle",
            regex=r"github\.com\/([a-zA-Z0-9-]+)",
            score=0.95,
        )

        # 2. Create Recognizers
        phone_recognizer = PatternRecognizer(supported_entity="IN_PHONE", patterns=[indian_phone_pattern])
        roll_recognizer = PatternRecognizer(supported_entity="ROLL_NUMBER", patterns=[roll_number_pattern])
        github_recognizer = PatternRecognizer(supported_entity="GITHUB_HANDLE", patterns=[github_pattern])

        # 3. Load into Registry
        self.registry = RecognizerRegistry()
        self.registry.load_predefined_recognizers()
        self.registry.add_recognizer(phone_recognizer)
        self.registry.add_recognizer(roll_recognizer)
        self.registry.add_recognizer(github_recognizer)

        import spacy

        model_name = "en_core_web_sm" if spacy.util.is_package("en_core_web_sm") else (
            "en_core_web_lg" if spacy.util.is_package("en_core_web_lg") else "en_core_web_sm"
        )
        nlp_engine = NlpEngineProvider(
            nlp_configuration={
                "nlp_engine_name": "spacy",
                "models": [{"lang_code": "en", "model_name": model_name}],
            }
        ).create_engine()
        self.analyzer = AnalyzerEngine(registry=self.registry, nlp_engine=nlp_engine)
        self.anonymizer = AnonymizerEngine()

    @staticmethod
    def _is_valid_url_entity(val: str) -> bool:
        low = val.lower().strip()
        if low in TECH_DOTTED_TERMS:
            return False
        if low.startswith(("http://", "https://", "www.")):
            return True
        if "/" in low:
            return True
        # Require a common web TLD for bare domains (prevents B.Tech / M.Tech matching)
        return bool(re.search(r"\.(com|org|net|io|dev|ai|co|in|me|app|xyz|edu|gov)$", low))

    @staticmethod
    def _is_non_pii_context(text: str, start: int, end: int, entity_type: str) -> bool:
        """Skips project titles, company names on role lines, and tech tools misclassified as PERSON/LOCATION."""
        if entity_type not in {"PERSON", "LOCATION"}:
            return False

        line_start = text.rfind("\n", 0, start) + 1
        line_end = text.find("\n", end)
        if line_end == -1:
            line_end = len(text)
        line = text[line_start:line_end].strip()

        # Project title pattern: "<ProjectName> – <Description>" or "<ProjectName> - <Description>"
        after_on_line = text[end:line_end].lstrip()
        if re.match(r"^[–—-]\s+\S+", after_on_line) and start - line_start <= 3:
            return True

        # Company name after role separator: "Full Stack Developer Intern – <Company>"
        before_on_line = text[line_start:start].strip()
        if re.search(r"(intern|developer|engineer|lead|manager|analyst|architect)\s*[–—-]$", before_on_line, re.IGNORECASE):
            return True

        # Tools/Skills/Databases list lines: "Tools: Git, GitHub, Postman, ..."
        if re.match(r"^(tools|skills|languages|frontend|backend|stacks|databases|python libraries|core subjects|certifications)\s*:", line, re.IGNORECASE):
            return True

        # Inline tech editor/library mention like "Monaco editor"
        if entity_type == "LOCATION" and re.match(r"^editor\b", after_on_line, re.IGNORECASE):
            return True

        return False

    def _filter_and_resolve_overlaps(self, text: str, results: list) -> list:
        """Filters false-positive tech terms, degrees, and project/tool names, then resolves overlaps."""
        filtered = []
        for r in results:
            val = text[r.start:r.end].strip()
            if not val:
                continue
            if r.entity_type == "URL" and not self._is_valid_url_entity(val):
                continue
            if r.entity_type in {"PERSON", "LOCATION"} and val.lower() in NON_PII_ALLOWLIST:
                continue
            if self._is_non_pii_context(text, r.start, r.end, r.entity_type):
                continue
            filtered.append(r)

        # Pick highest-score (and longest) span first, then discard overlapping lower-priority spans
        prioritized = sorted(filtered, key=lambda r: (r.score, r.end - r.start), reverse=True)
        kept = []
        for candidate in prioritized:
            if any(not (candidate.end <= k.start or candidate.start >= k.end) for k in kept):
                continue
            kept.append(candidate)

        return sorted(kept, key=lambda r: r.start)

    def scrub_text(self, text: str) -> str:
        """Analyzes and replaces sensitive PII with anonymous tokens (Legacy method)."""
        if not text:
            return ""

        results = self.analyzer.analyze(
            text=text,
            entities=PII_ENTITIES,
            language="en",
        )
        results = self._filter_and_resolve_overlaps(text, results)

        anonymized_result = self.anonymizer.anonymize(
            text=text,
            analyzer_results=results,
            operators={
                "DEFAULT": OperatorConfig("replace", {"new_value": "<REDACTED>"})
            },
        )
        return anonymized_result.text

    def scrub_text_and_return_map(self, text: str) -> tuple[str, dict]:
        """
        Analyzes PII, replaces it with unique tokens (e.g., [PERSON_1], [EMAIL_ADDRESS_1]),
        and returns BOTH the scrubbed text and the mapping dictionary.
        """
        if not text:
            return "", {}

        results = self.analyzer.analyze(
            text=text,
            entities=PII_ENTITIES,
            language="en",
        )
        results = self._filter_and_resolve_overlaps(text, results)

        pii_map: dict[str, str] = {}
        value_to_token: dict[tuple[str, str], str] = {}
        type_counts: dict[str, int] = {}
        spans_with_tokens = []

        for result in results:
            entity_value = text[result.start:result.end]
            key = (result.entity_type, entity_value)
            if key in value_to_token:
                token = value_to_token[key]
            else:
                count = type_counts.get(result.entity_type, 0) + 1
                type_counts[result.entity_type] = count
                token = f"[{result.entity_type}_{count}]"
                value_to_token[key] = token
                pii_map[token] = entity_value
            spans_with_tokens.append((result.start, result.end, token))

        scrubbed_text = text
        for start, end, token in reversed(spans_with_tokens):
            scrubbed_text = scrubbed_text[:start] + token + scrubbed_text[end:]

        return scrubbed_text, pii_map


pii_shield = PrivacyEngine()