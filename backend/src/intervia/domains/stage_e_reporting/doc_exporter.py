# src/intervia/domains/stage_e_reporting/doc_exporter.py
import fitz
import jinja2


class DocumentExporterService:
    """Compiles structured interview report data into separate Candidate or Executive PDFs using PyMuPDF."""

    @staticmethod
    def render_report_pdf(report_data: dict, output_filepath: str, role: str = "executive") -> str:
        is_student = role == "student"
        env = jinja2.Environment(autoescape=True)
        html_template = env.from_string("""
        <html>
          <head>
            <meta charset="utf-8" />
            <style>
              body { font-family: sans-serif; color: #111827; font-size: 11pt; line-height: 1.45; }
              .eyebrow { font-size: 9pt; color: #0f766e; font-weight: bold; text-transform: uppercase; }
              h1 { margin: 4pt 0 6pt; font-size: 18pt; color: #111827; }
              .meta { color: #4b5563; font-size: 9.5pt; margin-bottom: 14pt; }
              table.metrics { width: 100%; border-collapse: collapse; margin: 12pt 0 16pt; }
              table.metrics td { border: 1px solid #cbd5e1; background: #f8fafc; padding: 8pt 10pt; }
              .m-val { font-size: 13pt; font-weight: bold; color: #0f172a; }
              .m-lbl { font-size: 8pt; color: #64748b; text-transform: uppercase; }
              h2 { font-size: 12pt; margin: 16pt 0 6pt; border-bottom: 1px solid #cbd5e1; padding-bottom: 3pt; color: #0f172a; }
              ul { margin: 4pt 0; padding-left: 16pt; }
              li { margin-bottom: 3pt; }
              .flag { color: #b91c1c; }
              pre { background: #f1f5f9; color: #0f172a; padding: 8pt; border: 1px solid #cbd5e1; font-size: 8.5pt; white-space: pre-wrap; }
              .qa { background: #f9fafb; border: 1px solid #e5e7eb; padding: 6pt 8pt; margin-bottom: 6pt; }
            </style>
          </head>
          <body>
            <div class="eyebrow">
              {% if is_student %}Intervia · Candidate Reflection Report{% else %}Intervia · Private Executive Report{% endif %}
            </div>
            <h1>{{ report.question_title or "Technical Interview" }}</h1>
            <div class="meta">
              Session: {{ report.session_id }} |
              Language: {{ report.language or "Python 3.11" }} |
              {% if not is_student %}Candidate: {{ report.candidate_name or "Candidate" }}{% else %}Private Candidate Copy{% endif %}
            </div>

            <table class="metrics">
              <tr>
                <td>
                  <div class="m-val">{{ report.passed_count or 0 }} / {{ report.total_count or 0 }}</div>
                  <div class="m-lbl">Final Tests</div>
                </td>
                <td>
                  <div class="m-val">{{ report.duration_formatted or "00:00" }}</div>
                  <div class="m-lbl">Duration</div>
                </td>
                <td>
                  <div class="m-val">{{ (report.questions_attempted or [])|length or 1 }}</div>
                  <div class="m-lbl">Questions</div>
                </td>
                {% if not is_student %}
                <td>
                  <div class="m-val">{{ report.human_evaluation or report.hiring_recommendation or "Pending" }}</div>
                  <div class="m-lbl">Decision</div>
                </td>
                {% endif %}
              </tr>
            </table>

            <h2>Session Summary</h2>
            <p>{{ report.transcript_summary }}</p>

            {% if report.questions_attempted %}
            <h2>Questions Covered ({{ report.questions_attempted|length }})</h2>
            {% for q in report.questions_attempted %}
            <div class="qa">
              <div><b>{{ loop.index }}. {{ q.title }}</b> ({{ q.language }}) — {{ q.passed_count }} / {{ q.total_count }} tests passed ({{ q.runs_count }} run(s))</div>
              {% if q.latest_code %}
              <pre style="margin-top:6pt;">{{ q.latest_code }}</pre>
              {% endif %}
            </div>
            {% endfor %}
            {% endif %}

            <h2>Strengths &amp; Growth Areas</h2>
            <ul>
              {% for s in report.strengths or [] %}
              <li><b>Strength:</b> {{ s }}</li>
              {% endfor %}
              {% for w in report.weaknesses or [] %}
              <li><b>Growth area:</b> {{ w }}</li>
              {% endfor %}
            </ul>

            {% if not is_student %}
              {% if report.human_notes %}
              <h2>Private Interviewer Notes</h2>
              <p>{{ report.human_notes }}</p>
              {% endif %}

              <h2>Proctor &amp; Security Audit ({{ (report.security_alerts or [])|length }} alert(s))</h2>
              <ul>
                {% for flag in report.risk_flags or ["None"] %}
                <li class="{% if flag != 'None' %}flag{% endif %}">{{ flag }}</li>
                {% endfor %}
              </ul>

              {% if report.shared_ai_messages %}
              <h2>Shared AI Q&amp;A Audit ({{ report.shared_ai_messages|length }})</h2>
              {% for m in report.shared_ai_messages %}
              <div class="qa">
                <div><b>{{ m.sender }}:</b> {{ m.prompt }}</div>
                <div>{{ m.response }}</div>
              </div>
              {% endfor %}
              {% endif %}
            {% endif %}

            {% if not report.questions_attempted and report.latest_code %}
            <h2>Final Code Snapshot</h2>
            <pre>{{ report.latest_code }}</pre>
            {% endif %}
          </body>
        </html>
        """)

        rendered_html = html_template.render(report=report_data, is_student=is_student)
        story = fitz.Story(html=rendered_html)
        writer = fitz.DocumentWriter(output_filepath)
        mediabox = fitz.paper_rect("a4")
        where = mediabox + (36, 36, -36, -36)
        more = True
        while more:
            device = writer.begin_page(mediabox)
            more, _ = story.place(where)
            story.draw(device, None)
            writer.end_page()
        writer.close()
        return output_filepath
