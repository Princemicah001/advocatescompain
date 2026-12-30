# Legal Integrity System
## KISP × GDSAI 2026 — Technical, Functional and Readiness Documentation

**Repository:** `Princemicah001/advocatescompain`  
**Reviewed branch:** `main`  
**Reviewed commit:** `5b28d348cc9e30818f57680550bca904387e2aa4`  
**Commit date:** 11 December 2026  
**Product:** AI-assisted case-management prototype for the Advocates Complaints Commission (ACC)  
**Document status:** Source-based review of the repository snapshot above. This is not an ACC-approved system specification, penetration-test report, legal opinion, or production certification.

---

## 1. Executive summary

The Legal Integrity System is a web-based complaint intake and case-management prototype intended to support the Advocates Complaints Commission's work. It extends a public complaint experience into a multi-role workflow covering complaint intake, Registry handling, review and investigation, advocate response, IHADR, prosecution/Tribunal referral, evidence custody, staff task management, public tracking, operational reporting and AI-assisted administration.

The repository is materially more developed than a simple chatbot or complaint form. Its strongest design choices are:

- A single SQLite case record with encrypted complaint particulars and evidence files.
- Distinct public, staff, officer/investigator and advocate experiences.
- Server-side role, assignment and division checks rather than relying only on hidden browser controls.
- Explicit workflow transitions, required milestones, handovers and human verification.
- A verified-source legal library that keeps unverified sources out of AI legal retrieval.
- AI safeguards intended to prevent the model from determining misconduct, liability, credibility, jurisdiction or outcomes.
- Separate WhatsApp Cloud API intake and human-assistance handoff.
- Synthetic demo-data tagging and a controlled 300-record test-data seeder.

**Overall assessment:** The codebase presents a credible hackathon prototype with a strong institutional-workflow concept. It must not be represented as a fully deployed or production-authorised ACC system. Runtime integration, security assurance, legal-source maintenance, data-protection governance and real-world operational validation remain necessary.

## 2. Competition and problem alignment

The project is framed around the KISP × GDSAI 2026 challenge to build an AI-powered case-management system for the Advocates Complaints Commission. This document maps the implementation to the challenge's problem and expected qualities; it does **not** invent or claim an official weighted judging rubric.

| Challenge dimension | Evidence in this repository | Assessment |
|---|---|---|
| Institutional problem relevance | ACC complaint intake, tracking, staff workspaces, Registry, review/investigation, IHADR and prosecution workflow | Strong |
| End-to-end case management | Case register, stage transitions, tasks, milestones, handovers, outcomes, advocate responses and evidence records | Strong prototype coverage |
| Responsible AI | Consent gates, production external-processing gate, verified legal sources, advisory outputs and human approval | Strong design; needs live validation |
| Legal accuracy | Legal-source register with verification status and effective dates; official ACC procedure references | Good architecture; source currency remains a human responsibility |
| Accountability | Audit events, transition history, milestone verification, task review, evidence custody and service records | Strong design; audit tamper-resistance needs hardening |
| Public access and inclusion | Mobile-first filing, private tracking, English/Swahili WhatsApp flow, email notices | Good; channel and accessibility testing required |
| Security and privacy | AES-256-GCM encrypted records/files, hashed OTPs and reset tokens, separate advocate tokens, role/assignment checks | Promising; not independently security-tested |
| Operational usefulness | Workload recommendations, operational scores, task reminders, county/category/month reporting | Useful; scores are administrative indicators only |
| Deployment and maintainability | Node/Express, SQLite persistence, CI workflow and deployment instructions | Basic delivery path exists; reproducibility and CI evidence need improvement |
| Demonstrability | Public portal, role-based workspaces, 300 synthetic reports and test scripts | Strong demo foundation; use a clean test database |

### Recommended competition narrative

Present the system as an **accountable digital casework platform with AI assistance**, not as an AI judge. The differentiator is the combination of public intake, institutional workflow controls, evidence and physical-file accountability, advocate due process, source-governed legal research and human-supervised AI.

## 3. Institutional and legal context

The official ACC website describes the Commission as a statutory body established under section 53 of the Advocates Act and administratively located within the Office of the Attorney General and Department of Justice.

The current public ACC materials describe a process that includes:

1. Receipt and opening of a complaint through Registry.
2. Review and investigation of the complaint and supporting material.
3. Where appropriate, notification to the advocate and a request for an explanation.
4. Investigation and a human decision on the appropriate route.
5. Referral to IHADR where reconciliation is appropriate, or to the Prosecution Division / Advocates Disciplinary Committee or Tribunal where the disciplinary route is appropriate.
6. Monitoring of any IHADR agreement or Tribunal outcome and compliance.

The Advocates Act, Part X, section 53 establishes the Complaints Commission and sets out its complaint-handling functions and possible routes. Part XI addresses disciplinary proceedings. The software must not substitute its configured workflow for the current Act, applicable rules, approved ACC procedures or a decision of an authorised Commission officer.

**Primary institutional references**

- ACC complaints procedure: https://www.acc.go.ke/complaints-procedure
- ACC review and investigation stage: https://acc.go.ke/review-and-investigation-stage
- ACC divisions: https://acc.go.ke/divisions
- ACC IHADR procedure: https://acc.go.ke/alternative-dispute-resolution
- ACC prosecution stage: https://acc.go.ke/prosecution-stage
- ACC FAQs and service-charter guidance: https://acc.go.ke/faqs
- Kenya Law — Advocates Act, 1989, current published version linked by Kenya Law: https://kenyalaw.org/akn/ke/act/1989/18/eng@2024-04-26

The legal-source seed currently included in `schema.sql` points to a **31 December 2022** Kenya Law publication and is deliberately inserted as **Pending**. A reviewer must compare it against the current consolidated law and amendments before verification. Do not change that seed to Verified merely to make the chatbot answer legal questions.

## 4. Product capabilities and user journeys

### 4.1 Public complainant portal

The public portal supports:

- Guided ACC-01-style complaint intake with conditional form sections.
- Browser-side draft handling.
- Complainant identity and contact particulars.
- Advocate/respondent particulars, including optional P.105 information and self-reported identity-check status.
- Complaint narrative, requested remedy and supporting evidence.
- Up to five PDF, JPG, PNG or DOCX evidence files, subject to the server's upload limits.
- Server-generated complaint references and idempotent submission handling.
- Email receipt and later status notices when the email provider is configured.
- A separate tracking portal at `/track`.

The public ID-extraction endpoint uses local Tesseract-based OCR and returns suggested fields for the complainant to review. The ID image is handled in memory by that endpoint and is not stored as an uploaded case document. OCR output is not identity verification; the user must check and correct it.

### 4.2 Private complaint tracking

The tracking flow requires a complaint reference plus a six-digit code delivered to the email address recorded on the complaint. The code is stored as a hash, has an expiry, attempt controls and device binding. A reference by itself does not grant access.

The tracking view is designed to expose selected public case information, public updates, an evidence-file register and published staff responses while withholding internal notes, private contact details and identity numbers. Complainants can submit follow-up or withdrawal requests. A withdrawal request is not an automatic withdrawal: an authorised staff member must review and approve or decline it.

### 4.3 Commission staff workspace

The staff workspace at `/staff` provides administrator and reviewer functions, including:

- Case register, filtering, search and case detail.
- Staff account creation, roles, office/division and reporting lines.
- Assignment recommendations and supervisor-approved assignment.
- Formal stage transitions and workflow history.
- Task creation, assignment, due dates, completion submission and review.
- Registry intake, milestones, manual/physical records and handovers.
- Evidence register and custody transfer history.
- Advocate service/access controls and review of advocate submissions.
- Legal-source administration and verification.
- Operational reports, workload and management analysis.
- Notification failure inspection and retry.

### 4.4 Officer and investigator workspace

The officer portal at `/agent` is intended to expose only assigned work and related tasks. The server applies assignment and division checks. Officers can record work, update permitted tasks, submit milestone proof for supervisor verification and use consent-gated AI to organise assigned work.

Formal case-stage changes, case assignments and other consequential decisions remain supervisor-controlled according to the workflow module.

### 4.5 Advocate portal

The advocate portal at `/advocate` is invitation-only. A Commission administrator or reviewer records identity verification and formal service particulars before issuing access. The portal is scoped to active matter-access records and only documents explicitly disclosed for that advocate.

An advocate can review the served notice and permitted documents, submit an initial or supplementary response, make procedural requests and upload supporting documents. These submissions are stored separately from the complainant's account and are not automatically treated as findings or public updates.

The invitation email provides digital access; the code correctly states that the email itself is not proof of formal service.

### 4.6 Registry and physical-office operations

The digital-office module supports:

- Registration of hand-delivered, couriered, scanned or other incoming material.
- Temporary intake references and document preservation before classification.
- Linking supplementary material to an existing case rather than creating a duplicate file.
- Opening a permanent case from a classified Registry intake.
- Physical file movement and retrieval records.
- Required stage milestones, including physical or external actions.
- Separate proof submission and supervisor verification.
- Inter-office handover bundles and receiving-officer acknowledgement.
- Item-level physical evidence records, sealing, storage location, custodian and transfer events.

The application records and tracks these activities; it does **not** perform the physical act, file a court document, summon a witness, serve a notice or authenticate a real-world event by itself.

### 4.7 WhatsApp public assistance

The WhatsApp module integrates with Meta's WhatsApp Cloud API when credentials are configured. It supports:

- Webhook verification and request-signature validation.
- Encrypted inbound message queue and conversation state.
- English/Swahili guided complaint intake.
- Public-information FAQ responses and retrieval from the verified legal-source library.
- Complaint tracking only where the sender's WhatsApp number matches the phone number stored on the complaint.
- Human-assistance handoff into the staff Operations workspace.
- A 24-hour WhatsApp customer-service window check for outbound replies.
- Deduplication using provider message IDs.

The current bot does not directly query or certify the LSK register. It asks the complainant to use the official LSK search and records the result as a self-report pending Registry verification. It is not a document-upload channel; identity scans and evidence should be submitted through the secure web portal.

## Database architecture update — SQLite runtime

The application runtime now uses the Node.js built-in `node:sqlite` module. No separate database server is required by the running application. The shared adapter in `sqlite-database.js` preserves the existing `pool.query()`, `pool.connect()`, transaction and result contracts while translating the SQL used by the application to SQLite-compatible statements. The authoritative schema remains in `schema.sql`; PostgreSQL-specific DDL is adapted during SQLite initialization, including the append-only event and audit protections.

The runtime database file is configured with `SQLITE_DB_PATH`. Local development defaults to `./data/acc.sqlite`. Render must attach a persistent disk at `/var/data` and use `SQLITE_DB_PATH=/var/data/acc.sqlite`; a container's ordinary filesystem is not durable. Run one service instance only. The adapter serializes access and transactions for the single application process.

PostgreSQL remains a one-time import source only. `npm run migrate:sqlite` copies rows into an empty SQLite file, verifies table row counts, checks foreign keys and runs SQLite integrity validation. It does not delete or modify the source PostgreSQL database. The importer preserves AES-GCM ciphertext and requires the exact existing `APP_ENCRYPTION_KEY`. Keep PostgreSQL backups until application-level verification is complete.

## 5. Architecture and technology

### 5.1 Stack

- **Runtime:** Node.js 22.23.4 or later.
- **HTTP server:** Express 4.
- **Database:** SQLite through Node.js `node:sqlite`; PostgreSQL `pg` is retained only for the optional one-time import utility.
- **Authentication:** JWT bearer tokens, bcrypt password hashes.
- **Encryption:** Node.js crypto, AES-256-GCM.
- **Uploads:** Multer 2.5.0 memory storage with file-signature checks and bounded multipart field nesting and array indices.
- **PDF extraction:** PDF.js.
- **Image OCR:** Tesseract.js.
- **DOCX extraction:** Mammoth.
- **AI provider:** Groq-compatible chat-completions API.
- **Transactional email:** Resend HTTPS API.
- **Styling:** Tailwind CSS build.
- **Messaging:** Meta WhatsApp Cloud API.

### 5.3 One-time PostgreSQL import

The running application does not connect to PostgreSQL. For an optional one-time import from the previous Aiven/PostgreSQL database, set `DATABASE_URL` and configure certificate-verified TLS with `PGSSL_CA_CERT_PATH` or `PGSSL_CA_CERT`, then run `npm run migrate:sqlite`. These PostgreSQL connection settings are only for that import utility and should be removed from the live application service afterwards.

### 5.2 Runtime structure

`server.js` is the application composition root. It configures Express, security middleware, rate limits, upload handling, encryption, authentication, AI calls, database initialization and background workers. It registers the feature modules:

- `staff-security.js`
- `case-workflow.js`
- `digital-office.js`
- `operations.js`
- `advocate-portal.js`
- `agent-portal.js`
- `test-generator.js`
- `whatsapp-bot.js`

The HTML files contain the browser interfaces and client-side application logic. This is a largely server-rendered/static HTML plus vanilla JavaScript architecture rather than a React/Vue component application.

### 5.4 Main repository file map

| File | Responsibility |
|---|---|
| `server.js` | Express bootstrap, SQLite initialization, public routes, authentication, encryption, AI gateway, upload/OCR queues, email worker and module registration |
| `schema.sql` | Canonical table/index/constraint definitions adapted at startup for SQLite, including append-only event protections |
| `staff-security.js` | Staff account lifecycle, live session/role checks, division-aware access and administrator safeguards |
| `case-workflow.js` | Allowed stage transitions, human approvals, task lifecycle, assignments, handovers and workflow history |
| `digital-office.js` | Registry intake, office records, milestones, physical files, evidence register and custody transfers |
| `operations.js` | Operational reporting, legal-source library, legal research, management AI and operational scoring |
| `agent-portal.js` | Officer/investigator queue, AI work organisation and restricted IHADR administrative drafting |
| `advocate-portal.js` | Separate advocate authentication, invitation, disclosure, submissions and supporting documents |
| `whatsapp-bot.js` | Meta webhook, encrypted conversation state, public assistant, WhatsApp complaint intake and human handoff |
| `test-generator.js` | Test-only API support |
| `sqlite-database.js` | SQLite schema adaptation, PostgreSQL SQL compatibility, serialized transactions and integrity triggers |
| `scripts/migrate-postgres-to-sqlite.js` | Guarded one-time import from the retained PostgreSQL source |
| `scripts/seed-demo-cases.js` | Controlled synthetic dataset seeding/reset |
| `scripts/demo-case-fixtures.js` | Fabricated test case and evidence fixtures |
| `scripts/check-*.js` | Static regression assertions for workflow, access, security, email, demo data and UI behaviour |
| `index.html` | Public complaint portal |
| `tracking.html` | Complainant tracking portal |
| `staff.html` | Commission staff workspace |
| `agent.html` | Officer/investigator workspace |
| `advocate.html` | Advocate response portal |
| `operations.html` | Operations/reporting interface |
| `password-setup.html`, `password-change.html` | Staff password lifecycle screens |
| `package.json` | Runtime dependencies and scripts |
| `.env.example` | Configuration template; contains no production secrets |
| `.github/workflows/ci.yml` | Node 20/22 check and CSS-build workflow |

### 5.4 Database domains

The schema currently defines 44 tables. They can be grouped into:

- **Core records:** `staff_users`, `cases`, `case_events`, `case_documents`.
- **Identity and access:** `case_tracking_otps`, `staff_password_setup_tokens`, `advocate_users`, `case_advocate_access`, `advocate_invitations`, `case_advocate_disclosures`.
- **Workflow and accountability:** `case_tasks`, `case_task_events`, `case_workflow_transitions`, `case_scores`, `case_outcomes`, `case_milestones`, `case_milestone_events`.
- **Registry and physical office:** `case_manual_intakes`, `case_manual_intake_documents`, `case_manual_intake_events`, `case_office_records`, `case_file_movements`, `case_file_movement_events`, `case_handoffs`, `case_handoff_events`.
- **Evidence custody:** `case_evidence_items`, `case_evidence_events`, `case_evidence_transfers`, `case_evidence_transfer_events`.
- **AI and legal governance:** `ai_case_interactions`, `legal_sources`, `legal_research_runs`, `management_ai_runs`, `case_progress_evaluations`.
- **Communications:** `notifications`, `case_public_requests`, `whatsapp_conversations`, `whatsapp_inbox`, `whatsapp_handoffs`.
- **Audit and migration:** `audit_logs`, `acc_schema_migrations`.

The schema includes indexes for case status, priority, intake time, case history, task queues, legal-source retrieval, advocate access, evidence custody and WhatsApp queues.

## 6. Case lifecycle and human decision controls

The workflow module defines these case statuses:

`Received → Under review → Awaiting response → Investigation → ADR review → Tribunal referral → Resolved → Closed`

The actual allowed transition graph is narrower than a simple linear sequence and is enforced by the server. `Withdrawn` is a separate concluded outcome.

Important controls include:

- A transition requires a reason and a locked case row.
- Required milestones for the current stage must be completed or marked not applicable before transition.
- A supervisor must approve the IHADR suitability decision.
- ADR-to-Tribunal progression requires the recorded unsuccessful process or verified settlement default.
- Resolution requires a recorded settlement-compliance or Tribunal-outcome basis.
- Closure requires an authorised outcome and reasons.
- Division changes create a handover; the next office must allocate and acknowledge the work.
- The generic case editor is intended not to bypass the authoritative transition and assignment routes.
- Task completion is submitted for review and accepted by a supervisor; the officer does not unilaterally approve their own work.
- Physical evidence release and receipt are distinct events.

The database and user interface should be demonstrated with these controls visible. Do not describe a digital milestone as proof that a physical hearing, filing, service or inspection actually occurred; the record is only as reliable as the official evidence entered and verified by authorised personnel.

## 7. AI design and limitations

### 7.1 AI functions present

- Intake classification and initial priority suggestion.
- Rule-based fallback when Groq is unavailable or returns unusable output.
- Case brief and casework assistance.
- Evidence review, chronology, correspondence and action-plan modes.
- Legal research over human-verified source records.
- Management analysis over aggregated operational statistics.
- Officer workload organisation.
- Limited administrative IHADR invitation drafting under explicit restrictions.
- Public tracking progress explanation.
- Optional WhatsApp AI question-answering when enabled and consented.

### 7.2 AI safety boundaries

AI output is advisory. The system's intended boundaries are:

- No determination of guilt, professional misconduct, credibility, liability or jurisdiction.
- No autonomous case assignment or stage transition.
- No AI decision that a matter is suitable for IHADR.
- No AI negotiation, settlement or agreement decision.
- No invented statutory deadlines.
- No final legal opinion or unsupported legal citation.
- No automatic disclosure of confidential case records to complainants or advocates.
- Human review before an AI-generated communication is sent.
- Verified legal-source retrieval for legal research; sources in Pending, Rejected or Superseded state are excluded from retrieval.

### 7.3 AI configuration and production gate

The server's external AI processing gate permits remote processing in non-production environments, but in production it requires:

`AI_EXTERNAL_PROCESSING_APPROVED=true`

The default in `.env.example` is false. The gate should remain false until the data controller has approved the DPIA, processor terms, international-transfer safeguards, data minimisation and institutional authority. Configure `GROQ_API_KEY` only after those approvals.

WhatsApp AI additionally requires `WHATSAPP_AI_ENABLED=true`, a Groq key, the external-AI approval gate in production and the user's AI consent state.

### 7.4 AI source currency

The legal-source library is manually curated. The application does not automatically scrape or refresh Kenyan statutes, regulations or judgments. Reviewers must verify the full authority, version, amendment history, effective dates, court hierarchy and subsequent treatment. A citation appearing in an AI answer is not a substitute for opening and checking the primary source.

## 8. Security and privacy controls observed

The source includes the following controls:

- Password hashing with bcrypt.
- Staff JWTs checked against the live account and session version.
- Session revocation after password or access changes.
- Single-use, hashed, expiring staff password-reset tokens.
- Separate advocate portal tokens and active case-access records.
- Server-side role, case assignment and division checks.
- Last-active-administrator protection.
- Parameterised SQL queries through the SQLite compatibility adapter in the reviewed core routes.
- Public/auth/advocate responses marked no-store where configured.
- Rate limits for authentication, public endpoints, complaint submission and ID extraction.
- AES-256-GCM encryption for complaint payloads, uploaded files, AI interactions and selected communications.
- OTP and password-reset token hashing.
- File-size, file-count, MIME and magic-byte/signature checks.
- Encrypted email outbox bodies and retry handling.
- WhatsApp webhook HMAC signature verification, message deduplication and encrypted payload queue.
- Synthetic demo-data tagging and separation controls.
- Append-only update triggers on selected event-history tables.

### Security gaps and hardening work

These are review findings, not proof of an exploitable vulnerability:

1. **Durable database storage:** SQLite must reside on a persistent disk in production. Confirm the disk is mounted at `/var/data`, keep one service instance and test backup/restore procedures.
2. **Content Security Policy:** Helmet is enabled, but CSP is explicitly disabled. Add a restrictive CSP compatible with the actual UI and remove unsafe inline script patterns where feasible.
3. **Upload resource controls:** Multer uses memory storage. Five 8 MB files per request can create substantial concurrent memory pressure. Add request/concurrency limits, streaming or temporary encrypted storage, and resource monitoring.
4. **File safety:** signature checks are useful but are not malware scanning or full parser hardening. Add quarantine, malware scanning, decompression-bomb limits and safe document processing.
5. **Audit immutability:** the SQLite adapter installs update/delete rejection triggers for selected event tables and protects `audit_logs`, but this is not a tamper-proof audit architecture. Anyone with direct filesystem/database access can alter the SQLite file; retain protected external backups and access controls.
6. **Retention and deletion:** define approved retention periods, lawful basis, data-subject request handling, secure deletion and backup expiry for complaint records, evidence, OTPs, AI histories, email outbox and WhatsApp conversations.
7. **Backups and recovery:** document encrypted backups, key escrow, restore tests, recovery objectives and key-rotation/re-encryption procedures.
8. **Operational monitoring:** add structured logs, alerting, queue-depth monitoring, error tracking, uptime checks and incident response.
9. **Security testing:** add dependency scanning, secret scanning, SAST, DAST, independent penetration testing and abuse-case tests.
10. **Access-control consistency:** keep division checks consistent on every staff endpoint that retrieves a case-linked resource, including endpoints addressed by document/submission ID rather than case ID.

## 9. Source-review findings and engineering actions

The following issues should be addressed before describing the repository as production-ready:

| Priority | Finding | Evidence / impact | Recommended action |
|---|---|---|---|
| Critical | No runtime verification in this review | Repository source is readable, but live database, Resend, Groq and Meta credentials/services were not exercised | Run clean deployment and end-to-end tests against a dedicated staging database |
| High | No committed dependency lockfile | The repository tree has no `package-lock.json`; CI uses `npm install` | Commit a lockfile and use `npm ci` in CI/deployment |
| High | WhatsApp module omitted from syntax-check script | `npm run check` does not include `node --check whatsapp-bot.js` | Add WhatsApp syntax and dedicated webhook/conversation regression tests |
| High | CI status for reviewed commit is unverified | The reviewed commit had no reported status checks at review time; historical runs shown by the API belonged to a deleted `BuildFailed` workflow | Confirm the current `.github/workflows/ci.yml` runs successfully on the reviewed HEAD |
| High | Legal-source seed is an older version | Seeded Advocates Act extract is 2022-12-31 and Pending | Replace or supplement it with a checked current source; verify manually before retrieval |
| High | LSK lookup is not an API integration | Bot records complainant self-report and links to LSK/JAMS; no direct registry query exists | Describe this accurately; integrate only through an authorised official API or approved data feed |
| Medium | Documentation/config mismatch on vision OCR | `.env.example` and README refer to `GROQ_VISION_MODEL`, but the reviewed server code does not reference that variable; public ID extraction uses local Tesseract | Correct README/configuration or implement and test the documented feature under consent and approval controls |
| Medium | Duplicate assignment-recommendation route | Both `case-workflow.js` and `operations.js` register `GET /api/staff/assignment/recommendations` | Keep one authoritative implementation and remove stale duplicate code |
| Medium | Duplicate workflow constants in operations module | `operations.js` retains legacy transition/task constants while `case-workflow.js` is authoritative | Remove dead definitions to reduce ambiguity |
| Medium | CSP disabled | Helmet's CSP is disabled in `server.js` | Introduce a tested Content Security Policy |
| Medium | SQLite durability depends on host storage | Render container filesystem is ephemeral without a persistent disk | Attach a persistent disk, use one instance and test backups/restores |
| Medium | Static checks are not integration tests | Current scripts assert source patterns and syntax; they do not prove database transactions, external provider behaviour or browser journeys | Add database-backed integration and browser E2E tests |
| Medium | WhatsApp scope is text-centric | The webhook parser handles text and interactive/button replies; it is not a general media/document intake channel | State the limitation in user-facing instructions and test unsupported message types |
| Medium | No formal LSK API / court / email provider integration assurance | Integrations depend on external accounts and credentials | Obtain official access, test credentials, processor terms and service approval |

### Source anchors for the principal findings

Line numbers below refer to the reviewed application-code snapshot at commit `5b28d348cc9e30818f57680550bca904387e2aa4`; the documentation and README commits do not alter those application files.

- `package.json:10` — `npm run check` omits `node --check whatsapp-bot.js`.
- `server.js` and `sqlite-database.js` — the application runtime opens the local SQLite database; Render must provide the persistent disk.
- `server.js:7` — Helmet is configured with `contentSecurityPolicy:false`.
- `server.js:174` and `server.js:357` — the public ID-extraction path uses `extractIdentityLocally` and the `/api/public/id-extract` route.
- `.env.example:10` — `GROQ_VISION_MODEL` is documented in configuration although the reviewed server runtime does not reference it.
- `case-workflow.js:251` and `operations.js:102` — both modules register `GET /api/staff/assignment/recommendations`.
- `operations.js:3` — legacy workflow transition constants remain in the operations module.
- `schema.sql:350` — the seeded Advocates Act Part X record identifies the 2022-12-31 publication and is Pending.
- `schema.sql` creates `audit_logs`; `sqlite-database.js` installs an equivalent runtime SQLite protection trigger.
- `schema.sql:804` — selected milestone-history records receive update-rejection triggers; this should not be described as tamper-proof audit storage.
- `server.js:333` — the Groq request helper applies the production external-processing approval gate.
- `whatsapp-bot.js:671` — the Meta webhook route is implemented separately from the web complaint API.

### Important distinction about the test suite

`npm run check` runs Node syntax checks, source-level regression assertions and a database-backed SQLite adapter/schema test. These checks do not replace testing a real PostgreSQL import, permissions with multiple accounts, uploads, email delivery, WhatsApp webhooks or browser workflows.

## 10. Configuration and deployment

The main configuration variables are documented in `.env.example`:

- `SQLITE_DB_PATH` (persistent path; `/var/data/acc.sqlite` on Render)
- `DATABASE_URL` and PostgreSQL CA settings only for optional one-time import
- `JWT_SECRET` (minimum 32 characters)
- `APP_ENCRYPTION_KEY` (documented as 64 hexadecimal characters)
- `ADMIN_EMAIL` and `ADMIN_PASSWORD`
- `GROQ_API_KEY`
- `AI_EXTERNAL_PROCESSING_APPROVED`
- `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `PUBLIC_APP_URL`
- WhatsApp Cloud API credentials: `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN`, `META_APP_SECRET`
- Optional queue/OCR configuration.

Never commit secrets or place them in browser code. Losing `APP_ENCRYPTION_KEY` makes encrypted records unreadable; store it in an approved secrets manager and maintain a protected recovery copy. Do not rotate it without a migration plan.

The repository's documented Render path is:

1. Create a Node web service and attach a persistent disk mounted at `/var/data`.
2. Set `SQLITE_DB_PATH=/var/data/acc.sqlite` and keep one service instance.
3. Install dependencies and run `npm start`.
4. Configure the application's environment variables in the hosting provider.
5. Keep production external AI processing disabled until governance approvals exist.
6. Confirm `/api/health` reports the database connected and verify the persistent disk is mounted.
7. Test administrator, reviewer, officer, investigator and advocate accounts separately.
8. Confirm email, WhatsApp and AI integrations independently; a healthy web server does not prove those providers are configured.

Before production, add a reproducible lockfile-based build, encrypted backups and tested restores, monitoring, data-protection documentation, retention schedules and independent security testing.

## 11. Synthetic demonstration dataset

The repository documents a 300-report synthetic dataset covering 30 fabricated complaint patterns, all nine intake categories, all 47 counties, 35 courts/forums and seven fictional advocate seniority profiles.

The seeder provides:

- `npm run seed:demo`
- `npm run seed:demo:ai`
- `npm run reset:demo`

The scripts require explicit confirmation and use a named demo batch. Demo records are tagged and disclosed in aggregate statistics. The dataset is not real Commission caseload data, not evidence of actual misconduct, and not a performance benchmark for live ACC operations.

Seed only a dedicated test database. Verify the database URL before seeding. Do not seed a production database containing real complaints.

## 12. Recommended hackathon demonstration

A concise demonstration should show the complete lifecycle rather than a sequence of disconnected screens:

1. **Public filing:** submit a fictional complaint with synthetic evidence and show the generated reference.
2. **Private tracking:** request and verify the OTP; show that a reference alone is insufficient.
3. **Registry:** show intake registration, document preservation and opening/linking the permanent file.
4. **Review:** show the complaint register, initial AI classification and the explicit advisory disclaimer.
5. **Assignment:** show workload recommendations and a supervisor's approval.
6. **Investigation:** create a task, record a milestone and submit proof for independent review.
7. **Advocate due process:** record formal service particulars, disclose only selected documents, issue the advocate invitation and submit an advocate response.
8. **IHADR:** show the human suitability approval, party consent, session record and compliance milestone.
9. **Prosecution/Tribunal route:** show the alternative route and required referral record without implying that the software itself files a case in court.
10. **Closure:** show the human-recorded outcome and final closure review.
11. **Audit and reporting:** show workflow history, evidence custody events and synthetic-data disclosure.
12. **WhatsApp:** show a separate text-based public-information or human-handoff journey if Meta credentials are configured.

Use fictional data, a staging database and preconfigured accounts. Do not display real identity documents, phone numbers, complaint narratives or API secrets during the presentation.

## 13. Prioritised roadmap

### P0 — Before final submission/demo

- Commit `package-lock.json`; change CI to `npm ci`.
- Add WhatsApp-specific behavioural regression tests (the bot syntax check is now included).
- Run the actual CI workflow on the latest main commit and retain successful logs (still outstanding; manual dispatch has now been enabled).
- Correct README/config mismatch for `GROQ_VISION_MODEL` and describe WhatsApp capabilities accurately (completed; unused variable removed from `.env.example`).
- Remove duplicate assignment recommendation route (completed; one authoritative route remains in `case-workflow.js`). The unused legacy transition constants have been removed; retain the operations task templates/helper, which are still used.
- Update the legal-source seed to a current official publication and retain Pending until human verification.
- Prepare a clean staging database and test each role with independent accounts.
- Confirm that demo records are clearly marked and never presented as real ACC statistics.

### P1 — Before any real personal data

- Complete a DPIA and controller/processor assessment.
- Approve the lawful basis, notices, consent wording, retention schedule and data-subject procedures.
- Verify cross-border processing and transfer safeguards for Groq, Resend and Meta.
- Implement and test CSP, upload quarantine/scanning and infrastructure-level resource limits. Certificate verification is now the default in code but still needs a successful managed-database runtime test.
- Add independent penetration testing and database-backed/browser end-to-end tests.
- Implement backup/restore drills and encryption-key recovery.
- Establish incident response, monitoring and privileged access review.

### P2 — Institutional integration

- Obtain formal ACC process-owner sign-off for statuses, divisions, notices, service, evidence custody and closure rules.
- Obtain an authorised LSK data integration route if live advocate-register lookup is required.
- Obtain approved notice templates, forms and procedural rules.
- Define the official source-refresh and legal verification process.
- Establish integration requirements with Judiciary/Tribunal systems only through authorised interfaces.
- Validate accessibility, Kiswahili coverage, low-bandwidth use and assisted Registry workflows with actual users.

## 14. Follow-up source review and remediation (11 December 2026)

This addendum records the follow-up inspection and repository changes made after the initial documentation commit. The follow-up review continued through source/configuration commits `f271d4ec7935f38db3a3998ebf33f561dff585d0`, `7286ffbedfeaa84f0655c568c8315f39f0d80689`, `be467ab9fdf398b8aecef8e013ba886f8e33fc22` and `869dd932ca221ec3cbc6ca16ec96eabd690b4919`; the manual CI trigger is in `9558ea40f7252971d800a8cb2e99dbc5099c6722`.

### Changes committed

- `3cf85408475435899a42890021f3e5d917851e48`: added `node --check whatsapp-bot.js` to the existing `npm run check` chain.
- `6fb53b4b6705bef629e40476714604a83c3b4b53`: removed the duplicate `GET /api/staff/assignment/recommendations` registration from `operations.js`. The route in `case-workflow.js` remains the single registration.
- `9d733a6c9c714c420c37fd85c106491463011c62`: removed the unused `GROQ_VISION_MODEL` setting from `.env.example`. Current ID extraction is local Tesseract OCR; the removed variable was not wired into the reviewed runtime.
- `9558ea40f7252971d800a8cb2e99dbc5099c6722`: added `workflow_dispatch` to `.github/workflows/ci.yml` so an authorised maintainer can manually start the existing Node 20/22 check matrix.
- `f271d4ec7935f38db3a3998ebf33f561dff585d0` and `7286ffbedfeaa84f0655c568c8315f39f0d80689`: changed production PostgreSQL TLS to verify certificates by default and documented `PGSSL_REJECT_UNAUTHORIZED=true`. An explicit `false` override remains possible only as a temporary compatibility exception; the correct managed-database CA should be trusted instead.
- `be467ab9fdf398b8aecef8e013ba886f8e33fc22`: added a database trigger protecting `audit_logs` from routine UPDATE/DELETE. It permits only `actor_id` anonymisation required by the existing `ON DELETE SET NULL` relationship. This is not protection against a privileged database owner/superuser.
- `869dd932ca221ec3cbc6ca16ec96eabd690b4919`: removed unused legacy status-transition constants and helper declarations from `operations.js`. The authoritative transition rules remain in `case-workflow.js`; the operations task templates/helper remain because they are still used.

### Rechecked controls and remaining findings

- Staff API authentication verifies JWTs against the current staff account and session version. The shared `/api/staff/cases/:id` middleware checks assignment for officer/investigator roles; administrator/reviewer roles bypass that assignment check. Document access has a corresponding case-assignment check.
- Private tracking uses a six-digit email OTP, hashed OTP storage, expiry and attempt limits, and a device-bound short-lived token. A complaint reference alone is not sufficient to open the private tracking record.
- Uploaded files are held in memory, limited by Multer size/count/field limits, checked against declared MIME type and basic file signatures, then encrypted before database storage. These controls do not replace malware scanning, quarantine, safe document parsing, archive-bomb controls or infrastructure-level memory limits.
- Production PostgreSQL TLS now verifies certificates by default. The actual Render/managed PostgreSQL connection still needs a successful runtime test with verification enabled; do not use the `PGSSL_REJECT_UNAUTHORIZED=false` escape hatch as the normal configuration.
- Helmet is installed, but the application explicitly disables Content Security Policy in `server.js`. A restrictive CSP must be implemented with the actual inline-script/style and asset requirements tested; simply enabling the default policy may break the existing frontend.
- The `audit_logs` table now has a trigger blocking routine UPDATE/DELETE, while allowing the foreign-key-driven `actor_id` anonymisation transition. This protects against ordinary application-level mutation, not a privileged database owner/superuser or someone able to disable triggers. Production audit integrity still requires restricted database roles, external log export/monitoring and backup controls.
- No `package-lock.json` is present. The current CI uses `npm install`, so dependency resolution is not locked/reproducible. Generate and commit a lockfile from a trusted clean environment, review the dependency diff and audit output, then switch CI and deployment installs to `npm ci`. Do not invent or hand-author a lockfile.
- The latest observed Actions run for commit `9d733a6` was named `BuildFailed`, pointed to a workflow whose state is `deleted`, ended with `startup_failure`, and contained zero jobs. It is not evidence that the active `.github/workflows/ci.yml` passed. The current workflow file is active, but no successful run of it was verified during this review. Use Actions → Application checks → Run workflow after the latest commit and retain both Node matrix results.
- The legal-source seed for Advocates Act Part X remains Pending and uses a 2022 publication snapshot. It must not be treated as current verified law until an authorised reviewer checks the latest official Kenya Law publication, amendments, effective dates and subsequent treatment.
- There is still no direct LSK register API integration. Advocate details/status gathered through the bot or complaint form remain complainant-reported until independently checked by authorised Registry staff.
- No live PostgreSQL, Groq, Resend, Meta WhatsApp, browser end-to-end or deployment smoke test was performed as part of this follow-up. The changes above are source edits, not a production certification.

### Updated release gate

The repository is better documented and now uses a local SQLite runtime with a schema/adapter regression check and protected audit/event triggers. It is **not yet cleared for production personal data**. The outstanding blockers include a committed dependency lockfile and successful deployment smoke test, verified persistent-disk backups/restores, a tested CSP, upload quarantine/scanning and resource controls, independent audit-log protection, current verified legal sources, privacy/DPIA and processor approvals, and end-to-end role/workflow tests.

---

## 15. Review scope and limitations

The initial review used source snapshot `5b28d348cc9e30818f57680550bca904387e2aa4`. The follow-up source inspection and changes are recorded above, with the latest reviewed code/configuration commits identified in the addendum. The review covered repository files and targeted source sections; it is not a literal manual verification of every line in every file.

The review is source-based. It does not claim that:

- The application was executed locally or in a clean staging environment during this review.
- The current production deployment was authenticated or penetration-tested.
- The configured Groq, Resend or Meta accounts are operational; PostgreSQL is only an optional one-time import source.
- Every browser journey has passed an end-to-end test.
- The ACC has approved the software, branding, workflows, legal notices or data processing.
- The repository implements a direct LSK API or an automated court/Tribunal integration.
- The challenge organisers have published a weighted judging rubric that this document reproduces.

A final production assurance review must include complete line-by-line review of the final frozen source, runtime testing, dependency and secret scanning, independent security testing, and institutional/legal sign-off. Any code change after the reviewed commit requires this document and the audit findings to be revalidated.

---

**Project positioning:** Legal Integrity System — an AI-assisted, human-governed digital workflow for accessible complaints, accountable case handling and institutional transparency.
