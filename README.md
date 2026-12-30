# Legal Integrity System — KISP × GDSAI 2026

An AI-assisted case-management prototype for the Advocates Complaints Commission challenge. This repository builds on the existing ACC-01 public complaint experience and adds a Node.js/Express API, SQLite case records, Groq-powered intake classification, public tracking/statistics, and a protected staff workspace.

> **Prototype notice:** This is a hackathon prototype, not an official Commission deployment. Confirm institutional authority, approved branding, legal workflow, retention periods and operational procedures before production use.
>
> **Technical documentation and source-based readiness review:** [KISP × GDSAI technical documentation](docs/KISP-GDSAI-TECHNICAL-DOCUMENTATION.md).

## Product capabilities

### Public access
- Guided, mobile-first ACC-01 complaint form with conditional sections and browser-side draft saving.
- Optional two-sided ID capture with rear camera, supported-device flashlight, in-browser image compression and local Tesseract.js OCR. The ID-extraction endpoint processes images in memory and does not store them; OCR suggestions must be checked against the original and are not identity verification.
- Transactional complaint submission, generated ACC reference and idempotent retry handling.
- Optional neutral pending-complaint email notice to the advocate when an advocate email address is supplied; this is a notice, not a full complaint/evidence disclosure.
- Dedicated private case-tracking portal at `/track`. The tracking reference identifies the complaint but does not unlock it by itself: the complainant must request and verify a six-digit code sent to the email address recorded on the complaint. Codes expire after 24 hours, are stored as hashes, have attempt/rate limits and are exchanged for a short-lived reference-bound session token. The portal shows submitted complaint particulars, respondent, recorded handling stage, evidence-file register, published activity and staff responses. Internal notes, private contact details and identity numbers are not exposed.
- Complainants can send a concern to the Commission, follow up with the advocate, or notify both. Advocate disclosure requires explicit consent and an advocate email address on file. Messages are encrypted in the case-request table and in the notification outbox.
- Formal withdrawal requests are sent to the Commission for review. A tracking request does not itself withdraw or close a complaint. An authorised staff member must approve it; approval records the `Withdrawn` case outcome and publishes a response.
- Optional AI progress evaluation explains only the status and published activity visible in the tracking portal. The complainant must consent before case context is sent to Groq. The evaluation is encrypted at rest and is not a finding about delay, misconduct or the merits of the complaint.
- Complainant email is required. The system sends an immediate receipt with the tracking reference and follow-up emails when staff change the case status, provided Resend API credentials and a verified sender are configured.
- Aggregated public statistics for total intake, new submissions, processed/concluded cases, current matters and withdrawals. Synthetic demo records are included in totals and disclosed separately; no personal identities or complaint particulars are exposed.
- Optional WhatsApp Cloud API assistance with English/Swahili guided complaint intake, public-information answers, phone-matched public tracking and a human-assistance handoff to the staff Operations workspace. The bot is text-centric; submit identity scans and evidence through the secure web portal. It does not directly query or certify the LSK register.
- Public and staff reporting maps render all 47 Kenyan county boundaries from a locally served TopoJSON asset. County markers use geographic centroids and are sized by recorded complaint volume. Boundary source: DebunkTech Kenya Map (MIT licence).

### Case management
- Staff authentication using bcrypt password hashes and signed JWTs bound to a live session version. Role, office or account-state changes revoke existing staff tokens. Access is scoped to assigned cases in the user's current ACC division.
- Roles: admin, reviewer, officer and investigator. Administrators manage accounts and configuration; reviewers supervise and approve routing/decisions; officers handle assigned division work; investigators conduct assigned investigative work. Advocate access remains a separate external portal identity, not a staff role.
- Case register with search, status/priority filters, operational scoring, structured stage transitions, case tasks, due-date reminders, workload-based assignment recommendations and operational reports.
- Unified Commission dashboard at `/staff`: case register and casework share one sign-in and navigation with operational KPIs, monthly trends, county/category analytics, case-stage distribution charts, officer workload, task queues, scoring, email retry, legal research and staff account management. Stage changes require an on-page reason and create a durable complainant email notification in the same database transaction. `/operations` redirects into the unified dashboard (the embedded operations view is internal).
- Case detail view, encrypted complaint payload and encrypted evidence files, case history, assignment, internal notes, public progress updates and review of complainant follow-up / withdrawal requests.
- ACC-aligned division workflow: Registry receives and opens the file; Review & Investigations assesses the complaint, obtains the advocate's explanation where appropriate and completes the investigation; a human supervisor records whether the file is closed, referred to IHADR or referred to Prosecution; IHADR records invitations, attendance, executed agreement and compliance; an unsuccessful IHADR process or a verified default moves to Prosecution; the Tribunal outcome and final closure are separately recorded. IHADR is a conditional branch, never a compulsory stage for every complaint. Workflow steps are based on ACC's published process and still require institutional validation before production use.
- Auditable stage history with actor, timestamp and reason; division hand-off clears the former assignment and requires a new supervisor-approved assignment in the destination division.
- Mandatory milestone ledger for every stage. Staff record actual actions and submit proof; supervisors verify, return for correction or mark genuinely inapplicable with reasons. Formal physical, external, in-person, official filing and Tribunal milestones require actual dates and traceable references.
- Tasks use a submit–review–accept lifecycle with completion notes, deliverable references/documents, separate supervisory verification and an append-only task event trail. Deadline reminders stop once work is submitted for review.
- Physical evidence register assigns exhibit references and records item condition, seal, location and responsible custodian. Transfers require the outgoing custodian's release and the incoming custodian's separate acknowledgement; external court/Tribunal receipt is recorded with its official reference.
- A resolved matter is handed to the Commission for a final closure review before the file can be closed. Generic case edits cannot bypass the supervised assignment or stage-transition routes.
- Digital office register for mandatory stage milestones, with separate officer submission and supervisor verification. Physical, in-person, manual-report, external and court/Tribunal milestones require actual occurrence dates and traceable evidence or official/physical references; a digital record does not perform or replace the underlying act.
- Registry incoming register for hand-delivered, couriered, scanned-email and official material. Every incoming item gets an intake reference and is linked to one existing complaint or opens one new case; supplementary reports, evidence and responses are attached to the existing file rather than creating duplicate complaints.
- Registry can preserve encrypted PDF, JPG, PNG and DOCX scans against an incoming-item reference before deciding its classification. When the item is linked to an existing complaint or opened as a new complaint, the scan is linked to the permanent case-document register and queued for extraction; the original paper remains subject to physical custody controls.
- Physical office records for interviews, witness statements, evidence receipt/inspection, site visits, IHADR and conciliation sessions, court/Tribunal filings and hearings, official correspondence and other office actions.
- Physical file retrieval and custody register records requests, Registry release, receipt, transit, return and shelving, including the actual location and responsible staff.
- Receiving officers must acknowledge a division or person-to-person handover. The handover records the reason and a snapshot of documents/open tasks; a recipient may accept or decline with reasons. Work remains locked until receipt is acknowledged.
- Milestone histories, incoming-intake decisions and handover/file-movement events use append-only event records during ordinary application operation. AI may prioritise, organise, summarise and draft for review; it cannot mark a physical or official milestone complete, certify evidence, hold an ADR/conciliation session, file a charge, conduct a hearing or make a statutory decision.
- Separate IHADR participation, session, settlement and compliance records. A settlement is not treated as complied with until an authorised human officer records evidence; a failed process/default must be recorded before Prosecution referral.
- Structured human-recorded outcomes and reasons; AI cannot make legal findings, determine misconduct, close complaints or approve a settlement.
- Admin API for creating staff users using single-use password setup links, role/office validation, last-admin protection, supervisor-line cycle prevention and session revocation.

### Groq AI
- Groq Chat Completions API for complaint category, priority and administrative triage recommendations. In production, all remote AI processing is blocked unless `AI_EXTERNAL_PROCESSING_APPROVED=true` is explicitly set after the controller has completed the DPIA, processor due diligence/contract, transfer assessment and institutional authorisation. The default is disabled.
- Evidence image OCR and public ID-image extraction use local Tesseract.js in the current implementation. Remote Groq vision OCR is not currently wired into the runtime.
- Officer-facing AI case brief and casework assistant, including a Kenyan legal issue-analysis mode that retrieves only human-verified legal-source records and constrains citations to those supplied sources.
- Case-grounded AI casework assistant with five workflows: ask questions about a case, build an administrative action plan, review extracted evidence, build an event chronology, and draft neutral correspondence for officer approval.
- The assistant uses the encrypted complaint record, recorded case events and available extracted evidence. It redacts contact details and common identity-number patterns before sending context to Groq, labels source references, and says when the file does not contain an answer.
- Each case-specific AI operation requires an officer to confirm authority to use the configured processor, and production processing is additionally blocked by the deployment-level approval gate above. The officer checkbox is an operational authorisation check, not a substitute for a lawful basis, a DPIA, a data-processing agreement or data-subject rights.
- AI prompts and responses are encrypted at rest in `ai_case_interactions`; staff member, mode, timestamp and source manifest are available in the case's AI history and audit trail. AI does not change case status, assign officers or send correspondence automatically.
- AI outputs are recommendations. AI-assisted IHADR wording is limited to neutral administrative invitations for low-priority files only after a supervisor has approved the IHADR referral and separately enabled that limited feature. A human officer reviews and sends every draft. AI does not mediate, negotiate, propose settlement terms, decide ADR suitability, determine liability, issue sanctions or file tribunal charges.
- If GROQ_API_KEY is absent or production external AI processing is not approved, complaint intake uses a rules-based fallback and remote case AI endpoints are disabled. Local document OCR remains available.

## Technology
- Node.js 22.23.4+
- Express
- SQLite (`node:sqlite`, built into the supported Node.js runtime)
- Groq API (OpenAI-compatible Chat Completions endpoint)
- JWT + bcryptjs
- AES-256-GCM encryption for the full complaint payload at rest

## Run locally

1. Install Node.js 22.23.4 or newer.
2. Clone the repository.
3. Install dependencies with: npm install
4. Build the production CSS with: npm run build:css (the start script runs this automatically).
5. Copy .env.example to .env and set:
   - SQLITE_DB_PATH (defaults to `./data/acc.sqlite`; the directory is created automatically)
   - JWT_SECRET (at least 32 characters; use a cryptographically random value)
   - APP_ENCRYPTION_KEY (64 hexadecimal characters; generate with: openssl rand -hex 32)
   - ADMIN_EMAIL and a strong ADMIN_PASSWORD
   - GROQ_API_KEY and optionally GROQ_MODEL (optional for local/demo use)
   - Keep AI_EXTERNAL_PROCESSING_APPROVED=false unless the production DPIA, processor due diligence/contract, international-transfer safeguards and institutional authorisation have been approved
6. Start with: npm start

The server runs on port 3000 by default. The SQLite database and schema are created automatically at startup. The default local database is `./data/acc.sqlite`. The initial admin user is created once if the configured email does not already exist.

- Public portal: http://localhost:3000
- Staff workspace: http://localhost:3000/staff
- Health check: http://localhost:3000/api/health

## Deploy on Render

1. Create a Render Web Service from this repository.
2. Runtime: Node. Build command: `npm install`. Start command: `npm start`.
3. Attach a **persistent disk** to the web service and mount it at `/var/data`. Set `SQLITE_DB_PATH=/var/data/acc.sqlite`. Without a persistent disk, SQLite data in the container filesystem is ephemeral and will be lost on redeploy/restart.
4. Keep the service to **one instance**. The application serializes database transactions in-process; do not scale it horizontally or run multiple app workers against this file.
5. Set `NODE_ENV=production`, `JWT_SECRET`, `APP_ENCRYPTION_KEY`, `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Keep AI_EXTERNAL_PROCESSING_APPROVED=false until ACC/OAG has approved the DPIA, processor agreement, data-transfer safeguards and use of the selected AI provider. When approved, set it explicitly to true and configure GROQ_API_KEY. Optional OCR settings: `OCR_LANGUAGE`, `OCR_MAX_PAGES` and `DOCUMENT_QUEUE_POLL_MS`. Optional email queue settings: `EMAIL_MAX_ATTEMPTS` (default 8) and `EMAIL_QUEUE_POLL_MS` (default 30000). Use `npm start` as the Render start command so the compiled Tailwind CSS is generated on deploy/start.
6. Add RESEND_API_KEY, RESEND_FROM_EMAIL, RESEND_FROM_NAME, PUBLIC_APP_URL and optionally COMMISSION_NOTIFICATION_EMAIL in Render. Set RESEND_FROM_EMAIL to a sender on the verified Resend domain, for example notifications@advocatescomplain.lexshub.xyz. Set COMMISSION_NOTIFICATION_EMAIL to the mailbox that should receive public escalations and withdrawal requests; when blank, ADMIN_EMAIL is used. The application calls Resend over HTTPS and does not use SMTP. Do not add a second SPF record; use the exact DNS records shown for the sending domain in Resend.
7. Deploy and confirm `/api/health` returns `database: connected`. Check the Render disk is mounted at `/var/data` before accepting real complaints. AI may correctly report disabled while the production approval gate is false.

Never commit .env, database credentials, Groq keys, JWT secrets or encryption keys. Keep a secure backup of APP_ENCRYPTION_KEY: losing it makes encrypted complaint records unreadable. Do not rotate it without a planned re-encryption migration.


## PostgreSQL-to-SQLite data import

The application runtime uses SQLite. Existing Aiven/PostgreSQL data is not deleted or changed by this migration. To import an existing database into a **new, empty** SQLite file, run the migration command once from an environment that can reach PostgreSQL and can write to the destination disk:

~~~bash
SQLITE_DB_PATH=/var/data/acc.sqlite npm run migrate:sqlite
~~~

Configure `DATABASE_URL` and, for Aiven, the trusted CA settings only for this one-time import. The importer stops if the destination already contains application records, if the source schema has columns that the SQLite schema does not recognise, or if row-count, foreign-key or integrity checks fail. It preserves encrypted complaint/evidence bytes as stored; keep the exact existing `APP_ENCRYPTION_KEY`. Retain the original PostgreSQL database and a secure backup until the imported data has been verified in the application. Remove `DATABASE_URL` and the temporary PostgreSQL CA settings from the live web service after import.

Render persistent disks are required for durable SQLite storage. Keep one application instance attached to the disk.

## Synthetic casework test dataset

The repository includes a **300-report synthetic dataset generator** covering 30 complaint patterns across all nine intake categories, all 47 counties, 35 courts and forums, and seven fictional advocate seniority profiles. Records include fabricated court references, sample evidence PDFs, workflow histories, tasks, and public concern/withdrawal requests. No real person, complaint, or court proceeding is represented.

After the application has deployed and its SQLite schema has been created, use the Render Shell or the same local SQLite file used by the application. Seed only a test deployment.

**Local Windows setup**

Pull the latest repository changes, then create a `.env` file in the repository root. Point `SQLITE_DB_PATH` to the same test database file you intend to seed. Keep the `.env` file out of Git.

~~~env
SQLITE_DB_PATH=./data/acc.sqlite
APP_ENCRYPTION_KEY=<the exact APP_ENCRYPTION_KEY configured on the application>
GROQ_API_KEY=<your Groq API key>
GROQ_MODEL=openai/gpt-oss-120b
~~~

The encryption key must be the same key used by the application; otherwise it may be unable to decrypt the synthetic complaint details. Never paste API keys into source files, commits, or chat. On Render, run the command in the service Shell with `SQLITE_DB_PATH=/var/data/acc.sqlite` and the persistent disk attached.

**Commands**

- npm run seed:demo — insert 300 demo records using transparent rule-based intake classifications.
- npm run seed:demo:ai — classify the synthetic reports with Groq before inserting them. AI requests use smaller batches, observe token-reset headers, retry HTTP 429 responses, and split oversized HTTP 413 batches. Any batch that still fails uses the rule-based fallback; the final summary reports AI and fallback counts.
- npm run reset:demo — remove only the batch created by this seeder (ACC-DEMO-300-V1); it does not delete ordinary cases.

The seeder requires explicit confirmation, checks the database connection and demo schema **before making AI requests**, refuses to duplicate an existing batch, encrypts complaint particulars and sample PDF evidence using the application's APP_ENCRYPTION_KEY, and creates **no email notifications**. It assigns cases across existing active officers/investigators when available. If no officers exist, cases remain unassigned until a supervisor assigns them.

All references begin with DEMO-ACC; case summaries and tasks are labelled [SYNTHETIC DEMO] / [DEMO]. Due dates and stage histories are artificial workload fixtures, not statutory deadlines, real court events, or proof of service. Seed only a test database: sample records appear in normal dashboards and aggregate reports. Use the visible DEMO-ACC references to identify records in the interface; run npm run reset:demo to remove this batch.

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
| GET | /api/staff/operations/overview | Staff | Operational KPIs, workload, county/category trends and stage durations |
| GET/POST | /api/staff/tasks | Staff | List/create operational tasks |
| PATCH | /api/staff/tasks/:id | Staff | Update task status, assignee or due date |
| GET | /api/staff/assignment/recommendations | Admin/reviewer | Workload-based assignment recommendations |
| POST | /api/staff/cases/:id/assign | Admin/reviewer | Approve recommended case assignment |
| POST | /api/staff/cases/:id/workflow/transition | Staff | Record validated case-stage transition |
| POST/GET | /api/staff/cases/:id/score | Staff | Calculate/read operational score |
| GET/POST | /api/staff/legal/sources | Staff/admin/reviewer | List or add legal source records |
| PATCH | /api/staff/legal/sources/:id/verify | Admin/reviewer | Verify, supersede or reject legal authority |
| POST | /api/staff/legal/research | Staff + provider consent | Search verified legal library and generate cited analysis |
| POST | /api/staff/management/ask | Staff + provider consent | Answer management questions from aggregated operational data |
| GET | /api/staff/legal/research/history | Staff | View research-run metadata |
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
- Email receipts, status-change notices and advocate invitations use the Resend HTTPS API. A database-backed worker retries queued/failed deliveries with increasing delays and a configurable attempt limit. Administrators can inspect delivery states and manually retry exhausted failures. Each notification uses a stable Resend idempotency key to reduce duplicate sends on retries within Resend's 24-hour idempotency window; inspect older ambiguous retries in Resend before manually retrying. Advocate invitation mail requires an authenticated Resend sender and PUBLIC_APP_URL set to the public HTTPS application URL.
- Public filing accepts up to five PDF, JPG, PNG or DOCX evidence files (8 MB each). Files are encrypted with AES-256-GCM before storage. Evidence extraction runs in a background queue: PDF.js reads PDF text and Tesseract.js OCRs scanned pages and image files locally; Mammoth extracts DOCX text. Extracted text is encrypted at rest and visible only to authenticated staff.
- Assignment recommendations rank active officers by recorded active-case load, open tasks, declared speciality and configured capacity. Assignment remains a human supervisor decision; the system does not autonomously allocate cases.
- Intake creates administrative review tasks. Stage transitions create stage-specific tasks. Staff-set task due dates trigger email reminders 24 hours before due and once after becoming overdue. These are operational reminders, not statutory deadlines.
- Operational case scores separately estimate urgency, complexity, intake completeness, evidence extraction readiness and processing risk. They are not credibility, liability or misconduct scores.
- The county map is an illustrative centroid plot, not an official county-boundary GIS layer. Reports are derived from recorded case data.
- Public dashboard uses aggregated totals and category/month series; suppress small groups before publication to reduce re-identification risk.
- ADR and tribunal workflows currently create structured review tasks and record stage transitions; approved templates, statutory timelines, statutory powers and authorised human decisions must be validated with ACC/legal subject-matter experts.
- No public advocate rankings or guilt scores. Complaint volume is not proof of misconduct.
- Add integration tests, CSRF strategy if cookie sessions are adopted, backup/restore drills, monitoring, retention/deletion policies, DPIA, access reviews and security testing before real personal data is processed.

## Operations Centre and legal-source governance

The legal library accepts source text and metadata from recognised official HTTPS domains, including Kenya Law, the Judiciary, Parliament and other listed institutions. New records remain Pending until an admin or reviewer verifies the citation, source text, court/authority classification and effective dates. AI legal research and case legal-analysis retrieve only Verified sources; outputs are saved with a source manifest and require human legal review. The application does not automatically scrape or refresh legislation, so reviewers must re-check amendments, current versions, repeals and subsequent judicial treatment. A limited Advocates Act Part X extract from a Kenya Law publication dated 31 December 2022 is preloaded as Pending; it is deliberately excluded from AI retrieval until a reviewer confirms the current law. Kenya Law identifies itself as the official source of Law Reports and Consolidated Laws of Kenya: https://new.kenyalaw.org/.

The unified Commission dashboard uses the browser session created by staff sign-in. Open `/staff`; use its dashboard navigation to switch between Complaints & casework and Operations & reporting. `/operations` redirects to `/staff?view=operations`. The county plot uses selected county centroids for orientation; it is not a surveyed boundary map. Email task reminders are based only on due dates entered by staff.

## Privacy and AI governance

Complaint data can contain sensitive personal and legal information. The server encrypts the full submitted form payload with AES-256-GCM before persistence. Staff access is authenticated and audited. Do not send identity numbers, identity scans or unnecessary personal details to Groq. Current intake AI receives the complaint narrative, respondent name/firm, matter type and remedies to classify the allegation. Review this data minimisation policy with counsel and the data protection lead before production.

AI recommendations are not legal determinations. An authorised officer must verify source documents, procedural fairness, jurisdiction, applicable law and any proposed action.


## Role-based ACC workspaces

The prototype now exposes three role-specific workspaces over the same case record:

- **Commission dashboard — /staff:** administrator and reviewer access to the complaint register, case detail, formal workflow, assignment, reporting, legal-source governance, staff accounts and advocate service/review controls. The Operations & reporting view is integrated in the same dashboard.
- **Officer workspace — /agent:** officer/investigator accounts use their existing staff credentials. They see only cases assigned to their account and tasks connected to those cases. They can update permitted task progress, record internal notes, review case material and use consent-gated AI to organise work. Formal case-stage changes, priority changes, assignments and due dates remain supervisor-controlled.
- **Advocate portal — /advocate:** no public self-registration. An administrator/reviewer issues access after independently verifying advocate identity and authorising service of an approved notice. The current prototype gates formal advocate access issuance to cases in the 'Awaiting response' stage, after preliminary review. The advocate sees the notice and only the case documents explicitly disclosed to that advocate. The advocate can submit an initial or supplementary response, procedural request or reconciliation proposal, and upload supporting documents. Submissions are stored separately from the complainant's narrative and are not automatically published as findings or public timeline updates.

### ACC procedure and human decisions

The workspace supports an administrative sequence consistent with the Commission's published process: Registry/intake and Review & Investigation; an explanation from the advocate where the Commission considers it appropriate; completion of investigation and a human decision on the handling route; referral to IHADR for suitable reconciliation matters or to the Prosecution Division for the disciplinary route. IHADR agreements and compliance are handled as Commission decisions; a proposal submitted by an advocate does not itself place a case in IHADR or settle it.

The ACC's current public descriptions say complaints start in Review and Investigation, where they are reviewed against the Commission's mandate and evidence; if there is substance and sufficient evidence, the Commission writes to the advocate seeking an explanation; after investigation, matters can be directed to IHADR or Prosecution. See the [ACC review and investigation stage](https://mygov.go.ke/review-and-investigation-stage), [ACC divisions](https://www.mygov.go.ke/divisions), and [ACC IHADR procedure](https://acc.go.ke/alternative-dispute-resolution). The Advocates Act, Part X (section 53) establishes the Complaints Commission; Part XI governs discipline. Check the [official Kenya Law publication](https://new.kenyalaw.org/akn/ke/act/1989/18/eng@2022-12-31/publication) and later amendments before relying on any statutory text.

The prototype does **not** calculate or invent statutory response deadlines. A response date is optional and must be entered by authorised staff from the actual approved Commission notice, including where that recorded date has already passed. Before creating advocate portal access, authorised staff must record the completed service method, actual service date/time and official service reference from the Commission service record and attest that service is complete. The invitation email only provides digital access to the notice; it is not itself proof of formal service. Only encrypted case documents can be disclosed through this portal. AI does not determine credibility, misconduct, liability, jurisdiction, investigation outcome, IHADR suitability or referral. Commission officers retain those decisions.

### Advocate portal environment configuration

Set these in the Render environment before issuing advocate invitations:

- PUBLIC_APP_URL=https://your-public-https-domain — used to generate the secure invitation link. It must be the deployed HTTPS URL.
- RESEND_API_KEY, RESEND_FROM_EMAIL and optionally RESEND_FROM_NAME — used to deliver invitations and notices. Set RESEND_FROM_EMAIL to an address on the verified Resend domain. RESEND_REPLY_TO_EMAIL is optional.
- COMMISSION_NOTIFICATION_EMAIL — optional mailbox to notify when an advocate submits a response. If omitted, ADMIN_EMAIL is used.

The invitation token is stored as a hash and expires after seven days. Existing advocate accounts sign in and accept the matter invitation; first-time invitees activate a password of at least 12 characters. A revoked matter access cannot be restored by the advocate; a new Commission invitation is required.

### Access model and deployment checks

- Staff JWTs and advocate JWTs are separate. Advocate tokens are rejected by staff API authentication.
- Officers/investigators are scoped server-side to assigned cases and their related task queue. Hiding controls in the browser is not the security boundary.
- Advocates are scoped to active case-access records. Evidence access is controlled by separate disclosure records.
- Advocate submissions and their attachments are stored in dedicated encrypted tables, with separate audit events.
- On deployment, the schema.sql migration creates the advocate identity, matter-access, invitation, disclosure, submission and supporting-document tables. Confirm the Render service starts successfully and the migration completes before testing the new routes.
- Test with separate administrator, reviewer, officer, investigator and advocate accounts. Confirm that an officer cannot open another officer's case, and that one advocate cannot open another advocate's matter or an undisclosed document.
- This is still a hackathon prototype. Run SQLite migration/integration tests, validate ACC-approved notice templates and service protocols, review disclosure/redaction rules, and complete privacy, security, retention and accessibility reviews before handling real Commission files.
