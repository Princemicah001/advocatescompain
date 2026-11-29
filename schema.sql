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
