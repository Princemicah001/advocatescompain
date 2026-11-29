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
  mode TEXT NOT NULL CHECK (mode IN ('ask','action_plan','evidence_review','chronology','correspondence')),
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
