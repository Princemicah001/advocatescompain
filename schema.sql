CREATE TABLE IF NOT EXISTS staff_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'officer' CHECK (role IN ('admin','officer','investigator','reviewer')),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL DEFAULT 'Other',
  county TEXT,
  advocate_name TEXT,
  firm_name TEXT,
  status TEXT NOT NULL DEFAULT 'Received' CHECK (status IN ('Received','Under review','Awaiting response','Investigation','ADR review','Tribunal referral','Resolved','Closed','Withdrawn')),
  priority TEXT NOT NULL DEFAULT 'Normal' CHECK (priority IN ('Low','Normal','High','Urgent')),
  summary TEXT,
  complaint_data_enc TEXT NOT NULL,
  ai_analysis JSONB NOT NULL DEFAULT '{}'::jsonb,
  assigned_to UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  due_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS cases_status_idx ON cases(status);
CREATE INDEX IF NOT EXISTS cases_priority_idx ON cases(priority);
CREATE INDEX IF NOT EXISTS cases_received_idx ON cases(received_at DESC);
CREATE INDEX IF NOT EXISTS cases_category_idx ON cases(category);

-- Six-digit complainant verification codes for private case tracking. Never store the code itself.
CREATE TABLE IF NOT EXISTS case_tracking_otps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  device_hash TEXT,
  otp_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 6),
  verified_at TIMESTAMPTZ,
  invalidated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE case_tracking_otps ADD COLUMN IF NOT EXISTS device_hash TEXT;
-- Invalidate any pre-device OTPs; new verification codes are tied to one browser profile.
UPDATE case_tracking_otps SET invalidated_at=NOW()
WHERE device_hash IS NULL AND verified_at IS NULL AND invalidated_at IS NULL;
CREATE INDEX IF NOT EXISTS case_tracking_otps_case_idx
  ON case_tracking_otps(case_id,created_at DESC);
CREATE INDEX IF NOT EXISTS case_tracking_otps_device_idx
  ON case_tracking_otps(case_id,device_hash,created_at DESC);
DROP INDEX IF EXISTS case_tracking_otps_one_active_idx;
CREATE UNIQUE INDEX IF NOT EXISTS case_tracking_otps_one_active_device_idx
  ON case_tracking_otps(case_id,device_hash)
  WHERE verified_at IS NULL AND invalidated_at IS NULL AND device_hash IS NOT NULL;


-- Explicitly tag synthetic fixtures so a test batch can be audited and removed safely.
ALTER TABLE cases ADD COLUMN IF NOT EXISTS is_demo_data BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE cases ADD COLUMN IF NOT EXISTS demo_batch_id TEXT;
ALTER TABLE cases ADD COLUMN IF NOT EXISTS demo_sequence INTEGER;
CREATE INDEX IF NOT EXISTS cases_demo_batch_idx ON cases(demo_batch_id) WHERE is_demo_data=TRUE;
CREATE UNIQUE INDEX IF NOT EXISTS cases_demo_sequence_unique_idx ON cases(demo_batch_id,demo_sequence) WHERE is_demo_data=TRUE AND demo_sequence IS NOT NULL;

CREATE TABLE IF NOT EXISTS case_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  description TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_events_case_idx ON case_events(case_id, created_at);

CREATE TABLE IF NOT EXISTS case_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  content BYTEA NOT NULL,
  iv BYTEA,
  auth_tag BYTEA,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID REFERENCES cases(id) ON DELETE CASCADE,
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'in_app',
  status TEXT NOT NULL DEFAULT 'queued',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_id UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  ip_address INET,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS iv BYTEA;
ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS auth_tag BYTEA;

-- Background evidence text extraction metadata. Existing documents are not reprocessed automatically.
ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS extraction_status TEXT NOT NULL DEFAULT 'not_requested';
ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS extraction_progress INTEGER NOT NULL DEFAULT 0;
ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS extraction_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS next_extraction_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS extraction_error TEXT;
ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS extraction_method TEXT;
ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS extracted_text_enc TEXT;
ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS extraction_completed_at TIMESTAMPTZ;
ALTER TABLE case_documents ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX IF NOT EXISTS case_documents_extraction_queue_idx
  ON case_documents(next_extraction_at, uploaded_at)
  WHERE extraction_status IN ('queued','failed');

ALTER TABLE cases ADD COLUMN IF NOT EXISTS submission_key UUID;
CREATE UNIQUE INDEX IF NOT EXISTS cases_submission_key_unique ON cases(submission_key) WHERE submission_key IS NOT NULL;

ALTER TABLE cases ADD COLUMN IF NOT EXISTS ai_brief_enc TEXT;

-- Durable email delivery queue metadata. Existing notifications are migrated in place.
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS last_error TEXT;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX IF NOT EXISTS notifications_delivery_idx
  ON notifications(next_attempt_at, created_at)
  WHERE channel='email' AND status IN ('queued','failed');


-- Encrypted, auditable AI casework interactions. Prompts and responses are never stored in plaintext.
CREATE TABLE IF NOT EXISTS ai_case_interactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  mode TEXT NOT NULL CHECK (mode IN ('ask','action_plan','evidence_review','chronology','correspondence','legal_analysis')),
  interaction_enc TEXT NOT NULL,
  source_manifest JSONB NOT NULL DEFAULT '[]'::jsonb,
  provider_consent BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ai_case_interactions_case_idx
  ON ai_case_interactions(case_id, created_at DESC);

ALTER TABLE ai_case_interactions ADD COLUMN IF NOT EXISTS provider_consent BOOLEAN NOT NULL DEFAULT FALSE;



-- Keep existing deployments compatible while adding the formal withdrawal outcome.
ALTER TABLE cases DROP CONSTRAINT IF EXISTS cases_status_check;
ALTER TABLE cases ADD CONSTRAINT cases_status_check
  CHECK (status IN ('Received','Under review','Awaiting response','Investigation','ADR review','Tribunal referral','Resolved','Closed','Withdrawn'));

-- Public follow-up, escalation and withdrawal requests. Messages and staff responses are AES-GCM encrypted.
CREATE TABLE IF NOT EXISTS case_public_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  request_type TEXT NOT NULL CHECK (request_type IN ('concern','withdrawal')),
  recipient_scope TEXT NOT NULL CHECK (recipient_scope IN ('committee','advocate','both')),
  message_enc TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Submitted'
    CHECK (status IN ('Submitted','Acknowledged','Under review','Action taken','Declined','Approved')),
  response_enc TEXT,
  responded_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS case_public_requests_case_idx
  ON case_public_requests(case_id,created_at DESC);
CREATE INDEX IF NOT EXISTS case_public_requests_status_idx
  ON case_public_requests(status,created_at DESC);

-- Progress explanations are encrypted because they are derived from individual complaint records.
CREATE TABLE IF NOT EXISTS case_progress_evaluations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  evaluation_enc TEXT NOT NULL,
  provider_consent BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_progress_evaluations_case_idx
  ON case_progress_evaluations(case_id,created_at DESC);

-- Protect request-specific email content in the transactional outbox.
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS body_enc TEXT;

-- Structured case-processing workflow, auditable transitions and operational scoring.
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS max_active_cases INTEGER NOT NULL DEFAULT 25;
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS speciality TEXT;
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS preferences JSONB NOT NULL DEFAULT '{"email_notifications":true,"task_reminders":true,"compact_layout":false}'::jsonb;
CREATE TABLE IF NOT EXISTS staff_password_setup_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_user_id UUID NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS staff_password_setup_tokens_user_idx
  ON staff_password_setup_tokens(staff_user_id,created_at DESC);
-- Office structure and reporting lines. Roles continue to define permissions;
-- office identifies the handling team and supervisor_id records line management.
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS office TEXT NOT NULL DEFAULT 'Review & Investigations';
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS supervisor_id UUID REFERENCES staff_users(id) ON DELETE SET NULL;
ALTER TABLE cases ADD COLUMN IF NOT EXISTS handling_office TEXT NOT NULL DEFAULT 'Registry & Intake';
CREATE INDEX IF NOT EXISTS staff_users_office_active_idx ON staff_users(office,active,role);
CREATE INDEX IF NOT EXISTS staff_users_supervisor_idx ON staff_users(supervisor_id) WHERE supervisor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS cases_handling_office_idx ON cases(handling_office,status);
CREATE TABLE IF NOT EXISTS acc_schema_migrations (
 version TEXT PRIMARY KEY,
 applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM acc_schema_migrations WHERE version='2026-12-office-routing-v1') THEN
  UPDATE staff_users SET office='Administration' WHERE role='admin';
  UPDATE cases SET handling_office=CASE
   WHEN status='ADR review' THEN 'IHADR'
   WHEN status='Tribunal referral' THEN 'Prosecution'
   WHEN status IN ('Resolved','Closed','Withdrawn') THEN 'Commission'
   WHEN status='Received' THEN 'Registry & Intake'
   ELSE 'Review & Investigations'
  END;
  INSERT INTO acc_schema_migrations(version) VALUES('2026-12-office-routing-v1');
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS case_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  task_type TEXT NOT NULL DEFAULT 'review',
  stage TEXT NOT NULL DEFAULT 'Intake',
  status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open','In progress','Blocked','Completed','Cancelled')),
  priority TEXT NOT NULL DEFAULT 'Normal' CHECK (priority IN ('Low','Normal','High','Urgent')),
  assigned_to UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  created_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  due_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_tasks_queue_idx ON case_tasks(status, due_at, priority);
CREATE INDEX IF NOT EXISTS case_tasks_case_idx ON case_tasks(case_id, created_at DESC);
CREATE INDEX IF NOT EXISTS case_tasks_assignee_idx ON case_tasks(assigned_to, status, due_at);

CREATE TABLE IF NOT EXISTS case_workflow_transitions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  from_status TEXT NOT NULL,
  to_status TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_workflow_transitions_case_idx
  ON case_workflow_transitions(case_id, created_at DESC);

CREATE TABLE IF NOT EXISTS case_scores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  urgency_score INTEGER NOT NULL CHECK (urgency_score BETWEEN 0 AND 100),
  complexity_score INTEGER NOT NULL CHECK (complexity_score BETWEEN 0 AND 100),
  completeness_score INTEGER NOT NULL CHECK (completeness_score BETWEEN 0 AND 100),
  evidence_readiness_score INTEGER NOT NULL CHECK (evidence_readiness_score BETWEEN 0 AND 100),
  processing_risk_score INTEGER NOT NULL CHECK (processing_risk_score BETWEEN 0 AND 100),
  overall_score INTEGER NOT NULL CHECK (overall_score BETWEEN 0 AND 100),
  rationale JSONB NOT NULL DEFAULT '{}'::jsonb,
  calculated_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_scores_latest_idx ON case_scores(case_id, created_at DESC);

-- Legal authorities are ingested and verified by authorised human reviewers before AI retrieval.
CREATE TABLE IF NOT EXISTS legal_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  citation TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('Constitution','Act','Regulation','Judgment','Practice direction','Other')),
  authority_level TEXT NOT NULL CHECK (authority_level IN ('Binding','Persuasive','Primary legislation','Secondary legislation','Reference')),
  court TEXT,
  jurisdiction TEXT NOT NULL DEFAULT 'Kenya',
  source_url TEXT NOT NULL,
  source_text TEXT NOT NULL,
  search_text TEXT NOT NULL,
  version_label TEXT,
  effective_from DATE,
  effective_to DATE,
  verification_status TEXT NOT NULL DEFAULT 'Pending' CHECK (verification_status IN ('Pending','Verified','Superseded','Rejected')),
  verified_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  created_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS legal_sources_status_idx ON legal_sources(verification_status, source_type);
CREATE INDEX IF NOT EXISTS legal_sources_search_idx ON legal_sources USING GIN (to_tsvector('english', search_text));

CREATE TABLE IF NOT EXISTS legal_research_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  case_id UUID REFERENCES cases(id) ON DELETE SET NULL,
  query TEXT NOT NULL,
  source_manifest JSONB NOT NULL DEFAULT '[]'::jsonb,
  result_enc TEXT,
  provider_consent BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS legal_research_runs_created_idx ON legal_research_runs(created_at DESC);

ALTER TABLE case_tasks ADD COLUMN IF NOT EXISTS reminder_sent_at TIMESTAMPTZ;
ALTER TABLE case_tasks ADD COLUMN IF NOT EXISTS overdue_notice_sent_at TIMESTAMPTZ;

ALTER TABLE ai_case_interactions DROP CONSTRAINT IF EXISTS ai_case_interactions_mode_check;
ALTER TABLE ai_case_interactions ADD CONSTRAINT ai_case_interactions_mode_check
  CHECK (mode IN ('ask','action_plan','evidence_review','chronology','correspondence','legal_analysis'));


CREATE TABLE IF NOT EXISTS management_ai_runs (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 actor_id UUID REFERENCES staff_users(id) ON DELETE SET NULL,
 question_enc TEXT NOT NULL,
 answer_enc TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS management_ai_runs_created_idx ON management_ai_runs(created_at DESC);


-- Seed the relevant Advocates Act Part X extract as Pending, never auto-verified.
-- The linked Kenya Law publication is a 31 December 2022 version; a reviewer must
-- inspect the current consolidated law and subsequent amendments before verification.
INSERT INTO legal_sources(title,citation,source_type,authority_level,source_url,source_text,search_text,version_label,verification_status)
SELECT
 'Advocates Act, 1989 — Part X: Complaints Commission',
 'Advocates Act, No. 18 of 1989, sections 53–54 (Part X)',
 'Act','Primary legislation',
 'https://new.kenyalaw.org/akn/ke/act/1989/18/eng@2022-12-31/publication',
 '[PENDING HUMAN VERIFICATION — Kenya Law publication labelled as at 31 December 2022. Check the current consolidated version and all amendments before use.]

Section 53 — Establishment of Complaints Commission.
(1) There is hereby established a Complaints Commission (in this Part referred to as the Commission) which shall consist of such commissioner or commissioners as shall be appointed by the President for the purpose of enquiring into complaints against any advocate, firm of advocates, or any member or employees thereof.
(2) If a single commissioner is appointed under subsection (1) he shall be a person who is qualified to be appointed as a Judge of the High Court under Chapter IV of the Constitution, and if more than one commissioner is appointed then one shall be so qualified.
(3) The Commission may require any person whom it considers necessary for the purpose of carrying out its duties to assist it.
(4) The Commission shall receive and consider complaints regarding the conduct of an advocate, firm of advocates, or any member or employee thereof. The published extract sets out pathways including rejection where there is no substance; referral to the Disciplinary Committee where a disciplinary offence appears; notification to the advocate or firm and a request for an answer within a reasonable period specified by the Commission; investigation after that period, including powers to summon witnesses, require documents and examine witnesses on oath; and advice to the complainant where the proper remedy is court redress.
(5) In cases not appearing serious or aggravated, the Commission shall endeavour to promote reconciliation and encourage and facilitate amicable settlement.
(6) The publication contains a provision for reimbursement of expenses in specified circumstances, subject to the amount and conditions in the applicable current law. The 2022 PDF text states a monetary limit; do not rely on that amount without checking amendments.
(7) The Commission may issue a warrant for levy of an amount ordered under this section, subject to the statutory conditions.
(8) A party aggrieved by a Commission decision or order under this section may appeal to the High Court; the determination of that appeal is final.
(9) The Commission shall publish a quarterly report in the form prescribed by rules under section 54.
Section 54 — Secretary and staff of Commission and rules relating thereto.
(1) There shall be a secretary to the Commission appointed by the Attorney-General.
(2) The Attorney-General shall provide such public officers as are necessary for the proper and efficient exercise of the Commission''s duties and functions.
(3) The Attorney-General may make rules regulating the structure and operation of the Commission and carrying into effect its functions under Part X.

[This is a limited research extract, not the complete Act. Confirm wording, numbering, amendments, current monetary limits, subsidiary legislation and applicable case law against the current official source.]',
 'Advocates Act Complaints Commission section 53 section 54 jurisdiction complaint investigation referral Disciplinary Committee reconciliation settlement quarterly report secretary rules',
 'Kenya Law publication version as at 31 December 2022; not current-verified',
 'Pending'
WHERE NOT EXISTS (
 SELECT 1 FROM legal_sources
 WHERE source_url='https://new.kenyalaw.org/akn/ke/act/1989/18/eng@2022-12-31/publication'
   AND citation='Advocates Act, No. 18 of 1989, sections 53–54 (Part X)'
);

UPDATE legal_sources
SET source_text=$legal$[PENDING HUMAN VERIFICATION — Kenya Law publication version as at 31 December 2022. Confirm the current consolidated text and subsequent amendments before verification.]

ADVOCATES ACT, No. 18 of 1989
PART X — COMPLAINTS COMMISSION

53. Establishment of Complaints Commission.
(1) There is hereby established a Complaints Commission (in this Part referred to as "the Commission") which shall consist of such commissioner or commissioners as shall be appointed by the President for the purpose of enquiring into complaints against any advocate, firm of advocates, or any member or employees thereof.
(2) If a single commissioner is appointed under subsection (1) he shall be a person who is qualified to be appointed as a Judge of the High Court under Chapter IV of the Constitution, and if more than one commissioner is appointed then one commissioner shall be so qualified.
(3) The Commission may require any person, whom it considers necessary for the purpose of carrying out its duties under this section, to assist it in so doing.
(4) It shall be the duty of the Commission and of any person summoned by it to assist in accordance with subsection (3), to receive and consider a complaint made by any person, regarding the conduct of any advocate, firm of advocates, or any member or employee thereof; and—
(a) if it appears to the Commission that there is no substance in the complaint it shall reject the same forthwith; or
(b) if it appears to the Commission that there is substance in the complaint but that the matter complained of constitutes or appears to constitute a disciplinary offence it shall forthwith refer the matter to the Disciplinary Committee for appropriate action by it under Part XI; or
(c) if it appears to the Commission that there is substance in the complaint but that it does not constitute a disciplinary offence it shall forthwith notify the person or firm against whom the complaint has been made of the particulars of the complaint and call upon such person or firm to answer the complaint within such reasonable period as shall be specified by the Commission in such notification; or
(d) upon the expiration of the period specified under paragraph (c), the Commission shall proceed to investigate the matter for which purpose it shall have power to summon witnesses, to require the production of such documents as it may deem necessary, to examine witnesses on oath and generally take all such steps as it may consider proper and necessary for the purpose of its inquiry and shall, after hearing any submissions made to it by or on behalf of the complainant and the person or firm against whom the complaint has been made, make such an order or award in accordance with this section as it shall in the circumstances of the case consider just and proper; or
(e) if it appears to the Commission that there is substance in a complaint but that the circumstances of the case do not disclose a disciplinary offence with which the Disciplinary Committee can properly deal and that the Commission itself should not deal with the matter but that the proper remedy for the complainant is to refer the matter to the courts for appropriate redress the Commission shall forthwith so advise the complainant.
(5) In all cases which do not appear to the Commission to be of serious or aggravated nature, the Commission shall endeavour to promote reconciliation and encourage and facilitate an amicable settlement between the parties to the complaint.
(6) If the Commissioner considers that the complainant has suffered loss or damage by reason of the advocate's conduct, but that the conduct in question does not amount to a disciplinary offence, it may award to the complainant reimbursement of expenses not exceeding ten thousand shillings.
(7) The Commission may issue a warrant for the levy of the amount of any sum ordered to be paid by virtue of this section on the immovable and movable property of the person or firm by whom the compensation is ordered to be paid by distress and sale under warrant, and such warrant shall be enforced as if it was a warrant issued by the Court.
(8) Any party aggrieved by a decision or order of the Commission under this section may appeal to the High Court and the determination of any such appeal shall be final.
(9) The Commission shall publish a quarterly report as to the complaints dealt with by it in that quarter and the report shall be made in such manner and be in such form as shall be prescribed by rules made under subsection (3) of section 54.

54. Secretary and staff of Commission and rules relating thereto.
(1) There shall be a secretary to the Commission who shall be appointed by the Attorney-General.
(2) The Attorney-General shall provide such public officers as are necessary for the proper and efficient exercise of the duties and functions of the Commission.
(3) The Attorney-General may make rules regulating the structure and operation of the Commission and for the carrying into effect its functions under this Part.

[Limited extract of sections 53–54 only. The monetary figure and every provision must be checked against current amendments, subsidiary legislation and later authoritative decisions. This extract is not a current-law certification.]$legal$,
    search_text='Advocates Act section 53 section 54 Complaints Commission investigation referral Disciplinary Committee reconciliation settlement appeal quarterly report Attorney General secretary rules',
    version_label='Kenya Law publication as at 31 December 2022; Pending current-law verification',
    verification_status='Pending',
    verified_by=NULL,
    verified_at=NULL,
    updated_at=NOW()
WHERE source_url='https://new.kenyalaw.org/akn/ke/act/1989/18/eng@2022-12-31/publication'
  AND citation='Advocates Act, No. 18 of 1989, sections 53–54 (Part X)'
  AND verification_status='Pending';



-- Verified advocate portal identities. Accounts are created only through an ACC-issued invitation.
CREATE TABLE IF NOT EXISTS advocate_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  firm_name TEXT,
  enrolment_number TEXT,
  password_hash TEXT,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  identity_verified_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  identity_verified_at TIMESTAMPTZ,
  email_verified_at TIMESTAMPTZ,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Each access row records an ACC-authorised service event for one respondent and one case.
CREATE TABLE IF NOT EXISTS case_advocate_access (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  advocate_id UUID NOT NULL REFERENCES advocate_users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'invited'
    CHECK (status IN ('invited','active','revoked')),
  service_notice_enc TEXT NOT NULL,
  response_due_at TIMESTAMPTZ,
  served_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  served_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  accepted_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(case_id, advocate_id)
);
CREATE INDEX IF NOT EXISTS case_advocate_access_advocate_idx
  ON case_advocate_access(advocate_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS case_advocate_access_case_idx
  ON case_advocate_access(case_id,status);

-- One-time, expiring, email-delivered activation or case-access tokens.
CREATE TABLE IF NOT EXISTS advocate_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  access_id UUID NOT NULL REFERENCES case_advocate_access(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS advocate_invitations_access_idx
  ON advocate_invitations(access_id,created_at DESC);

-- A complainant's evidence is not automatically visible to the respondent.
-- Only files expressly disclosed by an authorised ACC officer appear in the advocate portal.
CREATE TABLE IF NOT EXISTS case_advocate_disclosures (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  access_id UUID NOT NULL REFERENCES case_advocate_access(id) ON DELETE CASCADE,
  document_id UUID NOT NULL REFERENCES case_documents(id) ON DELETE CASCADE,
  disclosed_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  disclosed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  UNIQUE(access_id,document_id)
);
CREATE INDEX IF NOT EXISTS case_advocate_disclosures_access_idx
  ON case_advocate_disclosures(access_id,revoked_at);

-- Advocate submissions remain separate from the original complaint and Commission findings.
CREATE TABLE IF NOT EXISTS advocate_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  access_id UUID NOT NULL REFERENCES case_advocate_access(id) ON DELETE CASCADE,
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  advocate_id UUID NOT NULL REFERENCES advocate_users(id) ON DELETE CASCADE,
  submission_type TEXT NOT NULL
    CHECK (submission_type IN ('initial_response','supplementary_response','procedural_request','reconciliation_proposal')),
  title TEXT NOT NULL,
  content_enc TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Submitted'
    CHECK (status IN ('Submitted','Acknowledged','Under review','Response recorded')),
  reviewed_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  review_note_enc TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS advocate_submissions_case_idx
  ON advocate_submissions(case_id,created_at DESC);
CREATE INDEX IF NOT EXISTS advocate_submissions_advocate_idx
  ON advocate_submissions(advocate_id,created_at DESC);

-- Supporting documents uploaded by the advocate are separately encrypted and never replace complainant evidence.
CREATE TABLE IF NOT EXISTS advocate_submission_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id UUID NOT NULL REFERENCES advocate_submissions(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  content BYTEA NOT NULL,
  iv BYTEA NOT NULL,
  auth_tag BYTEA NOT NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS advocate_submission_documents_idx
  ON advocate_submission_documents(submission_id,uploaded_at);

-- Session revocation: every login token is bound to the live account version.
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;

-- Human-governed IHADR workflow. AI may draft neutral administrative material only
-- after the suitability decision and both parties' voluntary consent are recorded.
CREATE TABLE IF NOT EXISTS case_adr_assessments (
  case_id UUID PRIMARY KEY REFERENCES cases(id) ON DELETE CASCADE,
  suitability_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (suitability_status IN ('pending','approved','not_suitable')),
  suitability_reason_enc TEXT,
  suitability_approved_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  suitability_approved_at TIMESTAMPTZ,
  complainant_consent BOOLEAN NOT NULL DEFAULT FALSE,
  respondent_consent BOOLEAN NOT NULL DEFAULT FALSE,
  complainant_consent_note_enc TEXT,
  respondent_consent_note_enc TEXT,
  complainant_participation_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (complainant_participation_status IN ('pending','invited','accepted','declined','attended','absent')),
  respondent_participation_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (respondent_participation_status IN ('pending','invited','accepted','declined','attended','absent')),
  ai_drafting_approved BOOLEAN NOT NULL DEFAULT FALSE,
  ai_drafting_approved_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  ai_drafting_approved_at TIMESTAMPTZ,
  complainant_consent_at TIMESTAMPTZ,
  respondent_consent_at TIMESTAMPTZ,
  session_at TIMESTAMPTZ,
  agreement_status TEXT NOT NULL DEFAULT 'not_started'
    CHECK (agreement_status IN ('not_started','scheduled','agreement_recorded','compliance_pending','complied','defaulted','unsuccessful')),
  agreement_summary_enc TEXT,
  compliance_due_at TIMESTAMPTZ,
  compliance_note_enc TEXT,
  updated_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE case_adr_assessments ADD COLUMN IF NOT EXISTS complainant_participation_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE case_adr_assessments ADD COLUMN IF NOT EXISTS respondent_participation_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE case_adr_assessments ADD COLUMN IF NOT EXISTS ai_drafting_approved BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE case_adr_assessments ADD COLUMN IF NOT EXISTS ai_drafting_approved_by UUID REFERENCES staff_users(id) ON DELETE SET NULL;
ALTER TABLE case_adr_assessments ADD COLUMN IF NOT EXISTS ai_drafting_approved_at TIMESTAMPTZ;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='case_adr_complainant_participation_check') THEN
  ALTER TABLE case_adr_assessments ADD CONSTRAINT case_adr_complainant_participation_check CHECK (complainant_participation_status IN ('pending','invited','accepted','declined','attended','absent'));
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='case_adr_respondent_participation_check') THEN
  ALTER TABLE case_adr_assessments ADD CONSTRAINT case_adr_respondent_participation_check CHECK (respondent_participation_status IN ('pending','invited','accepted','declined','attended','absent'));
 END IF;
END $$;
CREATE INDEX IF NOT EXISTS case_adr_status_idx ON case_adr_assessments(suitability_status,agreement_status,updated_at DESC);

-- Final outcomes are recorded separately from workflow stage changes. AI cannot create
-- or approve an outcome; a human decision-maker records the outcome and reasons.
CREATE TABLE IF NOT EXISTS case_outcomes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  outcome_type TEXT NOT NULL CHECK (outcome_type IN (
    'rejected_no_substance',
    'outside_acc_mandate',
    'no_misconduct_established',
    'amicable_settlement_complied',
    'tribunal_outcome_recorded',
    'other_authorised_outcome'
  )),
  outcome_note_enc TEXT NOT NULL,
  recorded_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_outcomes_case_idx ON case_outcomes(case_id,created_at DESC);
ALTER TABLE case_outcomes DROP CONSTRAINT IF EXISTS case_outcomes_outcome_type_check;
ALTER TABLE case_outcomes ADD CONSTRAINT case_outcomes_outcome_type_check CHECK (outcome_type IN (
  'rejected_no_substance',
  'outside_acc_mandate',
  'no_misconduct_established',
  'amicable_settlement_complied',
  'tribunal_outcome_recorded',
  'other_authorised_outcome',
  'complainant_withdrawal_approved'
));


-- Digital office: auditable milestones, human-performed actions, physical records and custody handovers.

CREATE SEQUENCE IF NOT EXISTS case_manual_intake_seq START WITH 1 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS case_milestones (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  milestone_key TEXT NOT NULL,
  title TEXT NOT NULL,
  division TEXT NOT NULL,
  stage TEXT NOT NULL,
  completion_mode TEXT NOT NULL DEFAULT 'human_record'
    CHECK (completion_mode IN ('human_record','registry_check','physical_record','in_person','external_action','official_filing','manual_report','tribunal_record')),
  required BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','in_progress','awaiting_external','blocked','submitted_for_review','completed','not_applicable')),
  due_at TIMESTAMPTZ,
  occurred_at TIMESTAMPTZ,
  location TEXT,
  external_reference TEXT,
  physical_locator TEXT,
  completion_note_enc TEXT,
  evidence_document_id UUID REFERENCES case_documents(id) ON DELETE SET NULL,
  created_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  completed_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  verified_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  occurrence_number INTEGER NOT NULL DEFAULT 1 CHECK (occurrence_number > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(case_id,milestone_key,occurrence_number)
);
CREATE INDEX IF NOT EXISTS case_milestones_case_stage_idx
  ON case_milestones(case_id,stage,status,required);
CREATE INDEX IF NOT EXISTS case_milestones_division_due_idx
  ON case_milestones(division,status,due_at);

CREATE TABLE IF NOT EXISTS case_milestone_events (
  id BIGSERIAL PRIMARY KEY,
  milestone_id UUID NOT NULL REFERENCES case_milestones(id) ON DELETE CASCADE,
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  details_enc TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_milestone_events_history_idx
  ON case_milestone_events(case_id,milestone_id,created_at);

CREATE TABLE IF NOT EXISTS case_office_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  milestone_id UUID REFERENCES case_milestones(id) ON DELETE SET NULL,
  record_type TEXT NOT NULL CHECK (record_type IN (
    'physical_meeting','interview','witness_statement','evidence_received',
    'evidence_inspection','site_visit','adr_session','conciliation_session',
    'court_filing','tribunal_hearing','official_correspondence','manual_report',
    'telephone_call','other'
  )),
  source_channel TEXT NOT NULL DEFAULT 'staff_record'
    CHECK (source_channel IN ('staff_record','hand_delivery','courier','email','portal','telephone','external_office','other')),
  occurred_at TIMESTAMPTZ NOT NULL,
  location TEXT,
  official_reference TEXT,
  physical_locator TEXT,
  summary_enc TEXT NOT NULL,
  participants_enc TEXT,
  document_id UUID REFERENCES case_documents(id) ON DELETE SET NULL,
  recorded_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  verified_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_office_records_case_idx
  ON case_office_records(case_id,occurred_at DESC);

CREATE TABLE IF NOT EXISTS case_manual_intakes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  intake_reference TEXT NOT NULL UNIQUE,
  case_id UUID REFERENCES cases(id) ON DELETE SET NULL,
  duplicate_of_case_id UUID REFERENCES cases(id) ON DELETE SET NULL,
  intake_channel TEXT NOT NULL CHECK (intake_channel IN ('hand_delivery','courier','email_scan','official_correspondence','staff_upload','walk_in','other')),
  item_type TEXT NOT NULL CHECK (item_type IN ('new_complaint','supplementary_report','evidence','advocate_response','court_document','tribunal_document','witness_material','other')),
  title TEXT NOT NULL,
  sender_details_enc TEXT,
  summary_enc TEXT,
  received_at TIMESTAMPTZ NOT NULL,
  received_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  received_location TEXT,
  original_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (original_status IN ('original','certified_copy','ordinary_copy','digital_only','unknown')),
  physical_locator TEXT,
  external_reference TEXT,
  document_fingerprint TEXT,
  status TEXT NOT NULL DEFAULT 'awaiting_review'
    CHECK (status IN ('awaiting_review','linked','duplicate','not_a_case','returned')),
  linked_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  linked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_manual_intakes_queue_idx
  ON case_manual_intakes(status,received_at ASC);
CREATE INDEX IF NOT EXISTS case_manual_intakes_case_idx
  ON case_manual_intakes(case_id,received_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS case_manual_intakes_fingerprint_idx
  ON case_manual_intakes(document_fingerprint)
  WHERE document_fingerprint IS NOT NULL AND document_fingerprint<>'';

CREATE TABLE IF NOT EXISTS case_manual_intake_events (
  id BIGSERIAL PRIMARY KEY,
  intake_id UUID NOT NULL REFERENCES case_manual_intakes(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  details_enc TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_manual_intake_events_idx
  ON case_manual_intake_events(intake_id,created_at);

CREATE TABLE IF NOT EXISTS case_file_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  movement_type TEXT NOT NULL CHECK (movement_type IN ('retrieval_request','released','received','sent_out','returned','shelved','location_verified')),
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested','released','in_transit','received','returned','cancelled')),
  from_location TEXT,
  to_location TEXT,
  requested_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  released_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  received_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  expected_return_at TIMESTAMPTZ,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  official_reference TEXT,
  notes_enc TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_file_movements_case_idx
  ON case_file_movements(case_id,occurred_at DESC);
CREATE INDEX IF NOT EXISTS case_file_movements_open_idx
  ON case_file_movements(status,expected_return_at);

CREATE TABLE IF NOT EXISTS case_handoffs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  from_office TEXT,
  to_office TEXT NOT NULL,
  from_staff_id UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  to_staff_id UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  initiated_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'awaiting_assignment'
    CHECK (status IN ('awaiting_assignment','awaiting_acceptance','accepted','rejected','cancelled')),
  handover_reason_enc TEXT,
  manifest JSONB NOT NULL DEFAULT '{}'::jsonb,
  accepted_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  accepted_at TIMESTAMPTZ,
  response_note_enc TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_handoffs_case_idx
  ON case_handoffs(case_id,created_at DESC);
CREATE INDEX IF NOT EXISTS case_handoffs_queue_idx
  ON case_handoffs(to_office,status,created_at);

CREATE TABLE IF NOT EXISTS case_handoff_events (
  id BIGSERIAL PRIMARY KEY,
  handoff_id UUID NOT NULL REFERENCES case_handoffs(id) ON DELETE CASCADE,
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  details_enc TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_handoff_events_idx
  ON case_handoff_events(case_id,handoff_id,created_at);

-- Append-only history protects the audit trail from routine application updates and deletes.
CREATE OR REPLACE FUNCTION acc_reject_append_only_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'This audit history is append-only.';
END;
$$ LANGUAGE plpgsql;

-- These histories are append-only during ordinary application operation.
-- Parent-case deletion remains available for explicitly tagged synthetic demo resets;
-- no ordinary staff endpoint can delete case or history records.
DROP TRIGGER IF EXISTS case_milestone_events_append_only ON case_milestone_events;
CREATE TRIGGER case_milestone_events_append_only
  BEFORE UPDATE ON case_milestone_events
  FOR EACH ROW EXECUTE FUNCTION acc_reject_append_only_mutation();
DROP TRIGGER IF EXISTS case_manual_intake_events_append_only ON case_manual_intake_events;
CREATE TRIGGER case_manual_intake_events_append_only
  BEFORE UPDATE ON case_manual_intake_events
  FOR EACH ROW EXECUTE FUNCTION acc_reject_append_only_mutation();
DROP TRIGGER IF EXISTS case_handoff_events_append_only ON case_handoff_events;
CREATE TRIGGER case_handoff_events_append_only
  BEFORE UPDATE ON case_handoff_events
  FOR EACH ROW EXECUTE FUNCTION acc_reject_append_only_mutation();


ALTER TABLE case_file_movements DROP CONSTRAINT IF EXISTS case_file_movements_status_check;
ALTER TABLE case_file_movements ADD CONSTRAINT case_file_movements_status_check
  CHECK (status IN ('requested','released','in_transit','received','returned','shelved','cancelled'));

CREATE TABLE IF NOT EXISTS case_file_movement_events (
  id BIGSERIAL PRIMARY KEY,
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  movement_id UUID NOT NULL REFERENCES case_file_movements(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  location TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_file_movement_events_idx
  ON case_file_movement_events(case_id,movement_id,created_at);
DROP TRIGGER IF EXISTS case_file_movement_events_append_only ON case_file_movement_events;
CREATE TRIGGER case_file_movement_events_append_only
  BEFORE UPDATE ON case_file_movement_events
  FOR EACH ROW EXECUTE FUNCTION acc_reject_append_only_mutation();


-- Encrypted scans are first attached to the Registry intake item. Once classified,
-- a case-document record is linked to the single permanent complaint file.
CREATE TABLE IF NOT EXISTS case_manual_intake_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  intake_id UUID NOT NULL REFERENCES case_manual_intakes(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  content BYTEA NOT NULL,
  iv BYTEA NOT NULL,
  auth_tag BYTEA NOT NULL,
  content_sha256 TEXT NOT NULL,
  case_document_id UUID REFERENCES case_documents(id) ON DELETE SET NULL,
  uploaded_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(intake_id,content_sha256)
);
CREATE INDEX IF NOT EXISTS case_manual_intake_documents_intake_idx
  ON case_manual_intake_documents(intake_id,uploaded_at);
CREATE INDEX IF NOT EXISTS case_manual_intake_documents_case_doc_idx
  ON case_manual_intake_documents(case_document_id)
  WHERE case_document_id IS NOT NULL;


-- Physical evidence register: a digital scan is a reference copy, not proof of physical custody.

CREATE SEQUENCE IF NOT EXISTS case_evidence_ref_seq START WITH 1 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS case_evidence_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  evidence_reference TEXT NOT NULL,
  item_type TEXT NOT NULL CHECK (item_type IN (
    'original_document','certified_copy','ordinary_copy','electronic_media',
    'physical_object','photograph','audio_video','witness_material','court_record','other'
  )),
  title TEXT NOT NULL,
  description_enc TEXT,
  source_details_enc TEXT,
  received_at TIMESTAMPTZ NOT NULL,
  received_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  original_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (original_status IN ('original','certified_copy','ordinary_copy','digital_only','unknown')),
  condition_on_receipt TEXT NOT NULL,
  seal_reference TEXT,
  current_location TEXT,
  current_custodian UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  linked_document_id UUID REFERENCES case_documents(id) ON DELETE SET NULL,
  evidence_status TEXT NOT NULL DEFAULT 'registered'
    CHECK (evidence_status IN ('registered','sealed','under_review','submitted_to_court','submitted_to_tribunal','released','returned','lost_reported','disposed_by_authority')),
  restricted_access BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(case_id,evidence_reference)
);
CREATE INDEX IF NOT EXISTS case_evidence_items_case_idx
  ON case_evidence_items(case_id,received_at DESC);
CREATE INDEX IF NOT EXISTS case_evidence_items_custody_idx
  ON case_evidence_items(current_custodian,evidence_status,current_location);

CREATE TABLE IF NOT EXISTS case_evidence_events (
  id BIGSERIAL PRIMARY KEY,
  evidence_item_id UUID NOT NULL REFERENCES case_evidence_items(id) ON DELETE CASCADE,
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  from_location TEXT,
  to_location TEXT,
  from_custodian UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  to_custodian UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  event_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  details_enc TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_evidence_events_item_idx
  ON case_evidence_events(evidence_item_id,event_at,id);

CREATE TABLE IF NOT EXISTS case_evidence_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  evidence_item_id UUID NOT NULL REFERENCES case_evidence_items(id) ON DELETE CASCADE,
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  from_custodian UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  to_custodian UUID NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
  from_location TEXT,
  to_location TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'awaiting_release'
    CHECK (status IN ('awaiting_release','in_transit','awaiting_receipt','accepted','rejected','cancelled')),
  release_note_enc TEXT,
  receipt_note_enc TEXT,
  requested_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  released_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  received_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  released_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_evidence_transfers_queue_idx
  ON case_evidence_transfers(to_custodian,status,requested_at);
CREATE INDEX IF NOT EXISTS case_evidence_transfers_item_idx
  ON case_evidence_transfers(evidence_item_id,requested_at DESC);

CREATE TABLE IF NOT EXISTS case_evidence_transfer_events (
  id BIGSERIAL PRIMARY KEY,
  transfer_id UUID NOT NULL REFERENCES case_evidence_transfers(id) ON DELETE CASCADE,
  evidence_item_id UUID NOT NULL REFERENCES case_evidence_items(id) ON DELETE CASCADE,
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  details_enc TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_evidence_transfer_events_idx
  ON case_evidence_transfer_events(transfer_id,created_at,id);

DROP TRIGGER IF EXISTS case_evidence_events_append_only ON case_evidence_events;
CREATE TRIGGER case_evidence_events_append_only
  BEFORE UPDATE ON case_evidence_events
  FOR EACH ROW EXECUTE FUNCTION acc_reject_append_only_mutation();
DROP TRIGGER IF EXISTS case_evidence_transfer_events_append_only ON case_evidence_transfer_events;
CREATE TRIGGER case_evidence_transfer_events_append_only
  BEFORE UPDATE ON case_evidence_transfer_events
  FOR EACH ROW EXECUTE FUNCTION acc_reject_append_only_mutation();


-- Task accountability: staff submit a completion record; a supervisor verifies it before completion.

ALTER TABLE case_tasks DROP CONSTRAINT IF EXISTS case_tasks_status_check;
ALTER TABLE case_tasks ADD CONSTRAINT case_tasks_status_check
  CHECK (status IN ('Open','In progress','Blocked','Submitted for review','Completed','Cancelled'));
ALTER TABLE case_tasks ADD COLUMN IF NOT EXISTS completion_note_enc TEXT;
ALTER TABLE case_tasks ADD COLUMN IF NOT EXISTS deliverable_document_id UUID REFERENCES case_documents(id) ON DELETE SET NULL;
ALTER TABLE case_tasks ADD COLUMN IF NOT EXISTS completion_reference TEXT;
ALTER TABLE case_tasks ADD COLUMN IF NOT EXISTS submitted_by UUID REFERENCES staff_users(id) ON DELETE SET NULL;
ALTER TABLE case_tasks ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;
ALTER TABLE case_tasks ADD COLUMN IF NOT EXISTS verified_by UUID REFERENCES staff_users(id) ON DELETE SET NULL;
ALTER TABLE case_tasks ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
ALTER TABLE case_tasks ADD COLUMN IF NOT EXISTS verification_note_enc TEXT;

CREATE TABLE IF NOT EXISTS case_task_events (
  id BIGSERIAL PRIMARY KEY,
  task_id UUID NOT NULL REFERENCES case_tasks(id) ON DELETE CASCADE,
  case_id UUID NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  details_enc TEXT,
  deliverable_document_id UUID REFERENCES case_documents(id) ON DELETE SET NULL,
  completion_reference TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS case_task_events_case_idx
  ON case_task_events(case_id,task_id,created_at);
DROP TRIGGER IF EXISTS case_task_events_append_only ON case_task_events;
CREATE TRIGGER case_task_events_append_only
  BEFORE UPDATE ON case_task_events
  FOR EACH ROW EXECUTE FUNCTION acc_reject_append_only_mutation();

ALTER TABLE case_milestones ADD COLUMN IF NOT EXISTS submitted_by UUID REFERENCES staff_users(id) ON DELETE SET NULL;
ALTER TABLE case_milestones ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;
ALTER TABLE case_milestones ADD COLUMN IF NOT EXISTS verification_note_enc TEXT;

-- Respondent identity confirmation captured during complaint intake.
ALTER TABLE cases ADD COLUMN IF NOT EXISTS advocate_p105_number TEXT;
ALTER TABLE cases ADD COLUMN IF NOT EXISTS advocate_identity_status TEXT NOT NULL DEFAULT 'Not checked';
ALTER TABLE cases ADD COLUMN IF NOT EXISTS advocate_identity_source TEXT NOT NULL DEFAULT 'Public portal';
CREATE INDEX IF NOT EXISTS cases_advocate_p105_idx ON cases(advocate_p105_number) WHERE advocate_p105_number IS NOT NULL;

-- WhatsApp Cloud API: only message events and conversational state needed for service delivery
-- are retained; message payloads, phone numbers, drafts and handoff content are AES-GCM encrypted.
CREATE TABLE IF NOT EXISTS whatsapp_conversations (
  phone_hash TEXT PRIMARY KEY,
  phone_enc TEXT NOT NULL,
  state_enc TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed')),
  last_inbound_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_message_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS whatsapp_inbox (
  message_id TEXT PRIMARY KEY,
  phone_hash TEXT NOT NULL,
  payload_enc TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','processed','failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
  last_error TEXT,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS whatsapp_inbox_queue_idx
  ON whatsapp_inbox(status,created_at)
  WHERE status IN ('queued','processing');

CREATE TABLE IF NOT EXISTS whatsapp_handoffs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_hash TEXT NOT NULL,
  phone_enc TEXT NOT NULL,
  request_enc TEXT NOT NULL,
  case_id UUID REFERENCES cases(id) ON DELETE SET NULL,
  source_message_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open','In progress','Resolved','Closed')),
  response_enc TEXT,
  updated_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS whatsapp_handoffs_queue_idx
  ON whatsapp_handoffs(status,created_at DESC);
CREATE INDEX IF NOT EXISTS whatsapp_handoffs_phone_idx
  ON whatsapp_handoffs(phone_hash,created_at DESC);



-- Protect the audit log from routine application UPDATE/DELETE operations.
-- Permit only the actor_id -> NULL transition required by staff_users ON DELETE SET NULL.
CREATE OR REPLACE FUNCTION acc_protect_audit_log_mutation() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Audit log records cannot be deleted.';
  END IF;
  IF (to_jsonb(NEW) - 'actor_id') IS DISTINCT FROM (to_jsonb(OLD) - 'actor_id')
     OR (OLD.actor_id IS NULL AND NEW.actor_id IS NOT NULL)
     OR (OLD.actor_id IS NOT NULL AND NEW.actor_id IS NOT NULL AND NEW.actor_id <> OLD.actor_id) THEN
    RAISE EXCEPTION 'Audit log records are immutable except for actor anonymisation on account deletion.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_logs_protect_mutation ON audit_logs;
CREATE TRIGGER audit_logs_protect_mutation
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION acc_protect_audit_log_mutation();
