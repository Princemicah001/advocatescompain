# Legal Integrity System — KISP × GDSAI 2026

An AI-assisted case-management prototype for the Advocates Complaints Commission challenge. This repository builds on the existing ACC-01 public complaint experience and adds a Node.js/Express API, PostgreSQL case records, Groq-powered intake classification, public tracking/statistics, and a protected staff workspace.

> **Prototype notice:** This is a hackathon prototype, not an official Commission deployment. Confirm institutional authority, approved branding, legal workflow, retention periods and operational procedures before production use.

## Product capabilities

### Public access
- Guided, mobile-first ACC-01 complaint form with conditional sections and browser-side draft saving.
- Optional two-sided ID capture with rear camera, supported-device flashlight, in-browser image compression and transient Groq Qwen 3.8 vision extraction. ID images are not stored by this application; explicit consent is required before sending them to Groq.
- Transactional complaint submission, generated ACC reference and idempotent retry handling.
- Optional neutral pending-complaint email notice to the advocate when an advocate email address is supplied; this is a notice, not a full complaint/evidence disclosure.
- Dedicated private case-tracking portal at `/track`. The reference acts as a bearer access key; new references contain 128 bits of random entropy. The portal shows the submitted complaint particulars, respondent, recorded handling stage, evidence-file register, published activity and staff responses. Internal notes, private contact details and identity numbers are not exposed.
- Complainants can send a concern to the Commission, follow up with the advocate, or notify both. Advocate disclosure requires explicit consent and an advocate email address on file. Messages are encrypted in the case-request table and in the notification outbox.
- Formal withdrawal requests are sent to the Commission for review. A tracking request does not itself withdraw or close a complaint. An authorised staff member must approve it; approval records the `Withdrawn` case outcome and publishes a response.
- Optional AI progress evaluation explains only the status and published activity visible in the tracking portal. The complainant must consent before case context is sent to Groq. The evaluation is encrypted at rest and is not a finding about delay, misconduct or the merits of the complaint.
- Complainant email is required. The system sends an immediate receipt with the tracking reference and follow-up emails when staff change the case status, provided Brevo API credentials and a verified sender are configured.
- Aggregated public statistics; no personal identities are exposed.

### Case management
- Staff authentication using bcrypt password hashes and signed JWTs.
- Roles: admin, officer, investigator and reviewer.
- Case register with search, status/priority filters, triage-score ranking and operational reports grouped by category, county, status and open-case age.
- Case detail view, encrypted complaint payload and encrypted evidence files, case history, assignment, internal notes, public progress updates and review of complainant follow-up / withdrawal requests.
- Status progression: Received → Under review → Awaiting response → Investigation → ADR review / Tribunal referral → Resolved / Closed.
- Audit log for sign-in, case views, updates and AI brief generation.
- Admin API for creating staff users.

### Groq AI
- Groq Chat Completions API for complaint category, priority and administrative triage recommendations.
- Groq vision model `qwen/qwen3.8-27b` for ID and consented image-evidence OCR, using the existing `GROQ_API_KEY`.
- Officer-facing AI case brief with allegations, supplied facts, investigation issues, evidence gaps, fair-process checks and suggested next administrative steps.
- Case-grounded AI casework assistant with five workflows: ask questions about a case, build an administrative action plan, review extracted evidence, build an event chronology, and draft neutral correspondence for officer approval.
- The assistant uses the encrypted complaint record, recorded case events and available extracted evidence. It redacts contact details and common identity-number patterns before sending context to Groq, labels source references, and says when the file does not contain an answer.
- Each case-specific AI operation requires an explicit officer confirmation before material is sent to the configured Groq provider; the confirmation is recorded with the encrypted interaction. The existing AI brief action uses the same confirmation.
- AI prompts and responses are encrypted at rest in `ai_case_interactions`; staff member, mode, timestamp and source manifest are available in the case's AI history and audit trail. AI does not change case status, assign officers or send correspondence automatically.
- AI outputs are recommendations. The system does not determine liability, decide ADR suitability, issue sanctions or file tribunal charges.
- If GROQ_API_KEY is absent, complaint intake uses a rules-based fallback and the AI brief endpoint returns 503.

## Technology
- Node.js 20+
- Express
- PostgreSQL
- Groq API (OpenAI-compatible Chat Completions endpoint)
- JWT + bcryptjs
- AES-256-GCM encryption for the full complaint payload at rest

## Run locally

1. Install Node.js 20 or newer and PostgreSQL.
2. Clone the repository.
3. Install dependencies with: npm install
4. Build the production CSS with: npm run build:css (the start script runs this automatically).
5. Create a PostgreSQL database.
6. Copy .env.example to .env and set:
   - DATABASE_URL
   - JWT_SECRET (at least 32 characters; use a cryptographically random value)
   - APP_ENCRYPTION_KEY (64 hexadecimal characters; generate with: openssl rand -hex 32)
   - ADMIN_EMAIL and a strong ADMIN_PASSWORD
   - GROQ_API_KEY and optionally GROQ_MODEL
   - `GROQ_API_KEY` and optionally `GROQ_VISION_MODEL=qwen/qwen3.8-27b` for image OCR
7. Start with: npm start

The server runs on port 3000 by default. The database schema is applied automatically at startup. The initial admin user is created once if the configured email does not already exist.

- Public portal: http://localhost:3000
- Staff workspace: http://localhost:3000/staff
- Health check: http://localhost:3000/api/health

## Deploy on Render

1. Create a managed PostgreSQL database in Render.
2. Create a Web Service from this repository.
3. Runtime: Node.
4. Build command: npm install
5. Start command: npm start
6. Add environment variables from .env.example. Use the Render internal database URL when the web service and database are in the same region.
7. Set NODE_ENV=production, JWT_SECRET, APP_ENCRYPTION_KEY, ADMIN_EMAIL, ADMIN_PASSWORD and GROQ_API_KEY. Optional vision/OCR settings: `GROQ_VISION_MODEL`, `OCR_LANGUAGE`, `OCR_MAX_PAGES` and `DOCUMENT_QUEUE_POLL_MS`. Optional email queue settings: `EMAIL_MAX_ATTEMPTS` (default 8) and `EMAIL_QUEUE_POLL_MS` (default 30000). Use `npm start` as the Render start command so the compiled Tailwind CSS is generated on deploy/start.
8. Add BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME, PUBLIC_APP_URL and optionally COMMISSION_NOTIFICATION_EMAIL in Render. Set COMMISSION_NOTIFICATION_EMAIL to the mailbox that should receive public escalations and withdrawal requests; when blank, ADMIN_EMAIL is used. Verify the sender address/domain in Brevo before expecting delivery. The application calls Brevo over HTTPS and does not use SMTP.
9. Deploy and confirm /api/health returns database connected and AI enabled.

Never commit .env, database credentials, Groq keys, JWT secrets or encryption keys. Keep a secure backup of APP_ENCRYPTION_KEY: losing it makes encrypted complaint records unreadable. Do not rotate it without a planned re-encryption migration.

## API overview

| Method | Endpoint | Access | Purpose |
|---|---|---|---|
| GET | /api/health | Public | Service and database health |
| POST | /api/public/complaints | Public, rate limited | Submit a complaint |
| GET | /api/public/track/:reference | Public, rate limited | Open the private case tracking record |
| POST | /api/public/track/:reference/requests | Public, rate limited | Submit Commission / advocate follow-up or withdrawal request |
| POST | /api/public/track/:reference/ai-progress | Public + Groq consent | Evaluate recorded case progress |
| GET | /api/public/statistics | Public | Aggregated statistics |
| POST | /api/auth/login | Public, rate limited | Staff login |
| GET | /api/auth/me | Staff | Current token identity |
| GET | /api/staff/overview | Staff | Dashboard metrics |
| GET | /api/staff/cases | Staff | Search/filter case register |
| GET | /api/staff/cases/:id | Staff | Case record and internal history |
| PATCH | /api/staff/cases/:id | Staff | Update status, priority, assignment or due date |
| POST | /api/staff/cases/:id/events | Staff | Add internal note |
| GET | /api/staff/cases/:id/public-requests | Staff | Review complainant follow-up and withdrawal requests |
| POST | /api/staff/cases/:id/public-updates | Staff | Publish a complainant-visible update and email it |
| PATCH | /api/staff/public-requests/:id | Staff | Respond to a request or approve / decline withdrawal |
| POST | /api/staff/cases/:id/ai-brief | Staff + Groq | Generate encrypted AI case brief |
| POST | /api/staff/cases/:id/ai-assistant | Staff + Groq | Ask case questions, plan work, review evidence, create chronology or draft correspondence |
| GET | /api/staff/cases/:id/ai-history | Staff | Read encrypted saved AI casework interactions |
| GET | /api/staff/notifications?status=failed | Admin | Inspect email delivery failures |
| POST | /api/staff/notifications/:id/retry | Admin | Manually retry a failed email |
| GET/POST | /api/staff/users | Admin | List/create staff users |

Staff endpoints require Authorization: Bearer <token>.

## Important implementation notes / next increments

This is a working foundation, not yet a production-ready case-management deployment:
- Email receipts and status-change notifications use the Brevo HTTPS API. A database-backed worker retries queued/failed deliveries with increasing delays and a configurable attempt limit. Administrators can inspect delivery states and manually retry exhausted failures. Delivery is at-least-once: a rare timeout after provider acceptance can produce a duplicate. The advocate response portal is not implemented yet.
- Public filing accepts up to five PDF, JPG, PNG or DOCX evidence files (8 MB each). Files are encrypted with AES-256-GCM before storage. Evidence extraction runs in a background queue: PDF.js reads PDF text and Tesseract.js OCRs scanned pages locally; Mammoth extracts DOCX text; Groq Qwen 3.8 reads image evidence only when the user consents. Extracted text is encrypted at rest and visible only to authenticated staff.
- Staff assignment is available in the case detail workspace; workload balancing and automatic routing are not implemented yet.
- Public dashboard uses aggregated totals and category/month series; suppress small groups before publication to reduce re-identification risk.
- ADR and tribunal are workflow statuses only; approved templates, statutory timelines and authorised human decisions must be validated with ACC/legal subject-matter experts.
- No public advocate rankings or guilt scores. Complaint volume is not proof of misconduct.
- Add integration tests, CSRF strategy if cookie sessions are adopted, backup/restore drills, monitoring, retention/deletion policies, DPIA, access reviews and security testing before real personal data is processed.

## Privacy and AI governance

Complaint data can contain sensitive personal and legal information. The server encrypts the full submitted form payload with AES-256-GCM before persistence. Staff access is authenticated and audited. Do not send identity numbers, identity scans or unnecessary personal details to Groq. Current intake AI receives the complaint narrative, respondent name/firm, matter type and remedies to classify the allegation. Review this data minimisation policy with counsel and the data protection lead before production.

AI recommendations are not legal determinations. An authorised officer must verify source documents, procedural fairness, jurisdiction, applicable law and any proposed action.
