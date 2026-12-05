'use strict';
const fs=require('node:fs');
const assert=require('node:assert/strict');
const read=path=>fs.readFileSync(path,'utf8');
const server=read('server.js');
const security=read('staff-security.js');
const workflow=read('case-workflow.js');
const digitalOffice=read('digital-office.js');
const agentUi=read('agent.html');
const operations=read('operations.js');
const agent=read('agent-portal.js');
const schema=read('schema.sql');
const staff=read('staff.html');

assert.match(server,/registerStaffSecurity/,'Server must register staff security before protected routes.');
assert.match(server,/payload\.sv[\s\S]*?user\.session_version/,'Every staff API must reject JWTs issued before a password or access change.');
assert.match(server,/registerCaseWorkflow/,'Server must register the formal case workflow module.');
assert.match(server,/AI_EXTERNAL_PROCESSING_APPROVED/,'Production external AI processing must be explicitly enabled.');
assert.match(server,/const sessionVersion=Number\(user\.session_version\|\|1\)[\s\S]*?portal:'staff',sv:sessionVersion/,'Staff login tokens must carry the live session version loaded for that account.');
assert.match(server,/must_change_password=FALSE,session_version=COALESCE\(session_version,1\)\+1[\s\S]*?password_reset_completed/,'Password reset must activate the account and revoke old staff tokens.');
assert.match(server,/must_change_password=FALSE,session_version=session_version\+1/,'Authenticated password changes must revoke old staff tokens.');

assert.match(security,/payload\.sv/,'Staff authorisation must check the session version.');
assert.match(security,/current\.session_version/,'Staff authorisation must compare the live session version.');
assert.match(security,/handling_office/,'Case access must be constrained by the current ACC division.');
assert.match(security,/role IN \('officer','investigator'\)/,'Assignment must exclude administrator/reviewer accounts as case handlers.');
assert.match(security,/active complaints before changing role, division or active status/,'Role/office/deactivation changes must be blocked while active cases are assigned.');
assert.match(security,/last active administrator cannot be demoted or deactivated/,'The last active administrator must be protected.');
assert.match(security,/reporting line would create a cycle/,'Supervisor reporting lines must not form cycles.');

assert.match(workflow,/const ALLOWED/,'Workflow stages must be explicitly enumerated.');
assert.match(workflow,/function permitted/,'Allowed next steps must depend on role, case assignment and division.');
assert.match(workflow,/Division handoff/,'Division changes must be recorded as a handoff.');
assert.match(workflow,/adr_suitability_approved/,'IHADR referral must have human supervisory approval.');
assert.match(workflow,/case_outcomes/,'Human outcomes must be recorded separately from stage changes.');
assert.match(workflow,/agreement_status/,'IHADR settlement and compliance must be tracked.');
assert.match(workflow,/human_confirmation/,'Settlement compliance/default must require human verification.');
assert.match(workflow,/ACC division/,'Workflow permissions must respect ACC division boundaries.');
assert.match(workflow,/app\.get\('\/api\/staff\/cases\/:id\/workflow'/,'The staff UI must be able to retrieve its allowed workflow and history.');
assert.match(workflow,/app\.post\('\/api\/staff\/cases\/:id\/workflow\/transition'/,'There must be one authoritative stage transition endpoint.');

assert.match(schema,/session_version INTEGER NOT NULL DEFAULT 1/,'The database must store staff session versions.');
assert.match(schema,/CREATE TABLE IF NOT EXISTS case_adr_assessments/,'The database must store IHADR suitability, consent and compliance.');
assert.match(schema,/CREATE TABLE IF NOT EXISTS case_outcomes/,'The database must store human-recorded outcomes.');
assert.match(schema,/DO \$\$\s*BEGIN/,'PostgreSQL migration block must use a valid dollar quote.');

assert.match(workflow,/ensureStageMilestones/,'Stage transitions must seed and check mandatory milestones.');
assert.match(workflow,/required=TRUE AND status NOT IN \('completed','not_applicable'\)/,'A stage must not progress while required milestones remain outstanding.');
assert.match(workflow,/case_handoffs/,'Division and person transfers must create an auditable handover bundle.');
assert.match(workflow,/awaiting_acceptance/,'Incoming case handlers must acknowledge a handover before work.');
assert.match(digitalOffice,/app\.get\('\/api\/staff\/cases\/:id\/office-register'/,'The shared digital office register must be readable by authorised case handlers.');
assert.match(digitalOffice,/case_milestone_events/,'Milestone changes must have a dedicated event history.');
assert.match(digitalOffice,/completion_mode/,'Milestones must distinguish administrative, physical and official actions.');
assert.match(digitalOffice,/official court\/Tribunal filing reference/,'Official filing milestones must require an external registry reference.');
assert.match(digitalOffice,/Only a different supervisor may verify a submitted milestone/,'Every milestone must be independently verified by a different supervisor after staff submission.');
assert.match(digitalOffice,/app\.post\('\/api\/staff\/intake'/,'Registry must be able to register hand-delivered, couriered and scanned material.');
assert.match(digitalOffice,/app\.post\('\/api\/staff\/intake\/:id\/open-case'/,'A Registry intake item must be convertible into one permanent complaint file.');
assert.match(digitalOffice,/app\.patch\('\/api\/staff\/intake\/:id\/link'/,'Supplementary submissions must link to an existing case instead of opening duplicates.');
assert.match(digitalOffice,/case_file_movements/,'Physical file retrieval, release, receipt, return and shelving must be tracked.');
assert.match(digitalOffice,/case_handoff_events/,'Handover acceptance and rejection must be recorded.');
assert.match(digitalOffice,/does not itself perform or replace the physical or official action/,'A digital log must not be represented as the physical or official act itself.');
assert.match(agentUi,/Handover queue/,'Agents must have a receiving handover workspace.');
assert.match(agentUi,/Incoming register/,'Registry agents must have a manual incoming-material register.');
assert.match(agentUi,/Submit proof for review/,'Agents must be able to submit milestone evidence for supervisor verification.');
assert.match(staff,/renderMilestoneLedger/,'Supervisors must have a milestone verification interface.');
assert.match(schema,/CREATE TABLE IF NOT EXISTS case_manual_intakes/,'The database must store manually received complaints and supporting reports.');
assert.match(digitalOffice,/app\.post\('\/api\/staff\/intake\/:id\/documents'/,'Registry must preserve scanned documents against the incoming item before classification.');
assert.match(digitalOffice,/case_manual_intake_documents/,'Scanned intake documents must be retained against their Registry intake reference.');
assert.match(digitalOffice,/attachIntakeDocuments/,'Scanned Registry material must link into the permanent case file after classification.');
assert.match(agentUi,/uploadManualIntakeDocuments/,'Registry staff must be able to upload scans before classifying incoming material.');
assert.match(schema,/CREATE TABLE IF NOT EXISTS case_file_movements/,'The database must store physical file movement and custody records.');
assert.match(schema,/CREATE TABLE IF NOT EXISTS case_handoffs/,'The database must store case handover records.');

assert.match(schema,/CREATE TABLE IF NOT EXISTS case_evidence_items/,'Every physical exhibit must have its own evidence register entry.');
assert.match(schema,/CREATE TABLE IF NOT EXISTS case_evidence_events/,'Evidence events must have a separate append-only history.');
assert.match(schema,/CREATE TABLE IF NOT EXISTS case_evidence_transfers/,'Evidence custody transfers must be separately recorded.');
assert.match(digitalOffice,/app\.post\('\/api\/staff\/cases\/:id\/evidence-items'/,'Assigned staff must be able to register physical evidence items.');
assert.match(digitalOffice,/app\.post\('\/api\/staff\/evidence-items\/:id\/events'/,'Evidence sealing, inspection, court/Tribunal submission and return must be recorded as events.');
assert.match(digitalOffice,/app\.post\('\/api\/staff\/evidence-items\/:id\/transfers'/,'Evidence custody transfers must be initiated through a controlled workflow.');
assert.match(digitalOffice,/app\.post\('\/api\/staff\/evidence-transfers\/:id\/release'/,'The outgoing custodian must separately record physical release.');
assert.match(digitalOffice,/app\.post\('\/api\/staff\/evidence-transfers\/:id\/accept'/,'The incoming custodian must separately acknowledge actual physical receipt.');
assert.match(digitalOffice,/app\.get\('\/api\/staff\/evidence-transfers\/incoming'/,'Staff must have a queue for evidence custody transfers.');
assert.match(agentUi,/Physical evidence register and chain of custody/,'Agents must be able to use an item-level evidence register.');
assert.match(agentUi,/Evidence custody/,'Agents must have a dedicated incoming evidence transfer queue.');
assert.match(agentUi,/Acknowledge physical receipt/,'The interface must distinguish an upload from actual physical evidence receipt.');
assert.match(staff,/Evidence chain-of-custody history/,'Supervisors must be able to review the evidence custody history.');
assert.match(digitalOffice,/Only the recorded physical custodian or a supervisor/,'Evidence status changes must be restricted to the custodian or supervisor.');
assert.match(digitalOffice,/commission_final_closure_review/,'Resolved cases must have a Commission final-closure milestone.');
assert.match(workflow,/handoff=!\['Closed','Withdrawn'\]/,'Resolved files must be handed to Commission for final review.');
assert.match(server,/Case stages can only change through the audited workflow transition/,'The generic case editor must not bypass the formal stage-transition endpoint.');
assert.doesNotMatch(operations,/app\.post\('\/api\/staff\/cases\/:id\/workflow\/transition'/,'There must not be a duplicate legacy stage-transition route.');
assert.match(server,/complainant_withdrawal_approved/,'Approved withdrawals must be stored as a formal outcome.');
assert.match(server,/Only a supervisor may make the final decision on a complainant withdrawal request/,'Withdrawal decisions must be supervisor controlled.');


assert.match(staff,/api\('\/staff\/cases\/'\+id\+'\/workflow'\)/,'Case detail must load the server-authoritative workflow read model.');
assert.match(staff,/function renderWorkflowPanel/,'Case detail must show formal stage progression and history.');
assert.match(staff,/function renderAdrPanel/,'Case detail must show IHADR session and compliance controls.');
assert.match(staff,/adrComplainantConsent/,'The IHADR form must record complainant consent.');
assert.match(staff,/adrRespondentConsent/,'The IHADR form must record advocate consent.');

assert.match(operations,/aiProcessingAllowed/,'Management and legal AI routes must respect the external processing gate.');
assert.match(operations,/active_handlers/,'Management AI data must aggregate workload without sending individual staff names.');
assert.doesNotMatch(operations,/SELECT u\.full_name,u\.role,u\.max_active_cases/,'Management AI must not transmit individual staff names.');
assert.match(agent,/aiProcessingAllowed/,'Agent AI routes must respect the external processing gate.');
assert.match(agent,/human_approved/,'AI-assisted IHADR correspondence must require human approval.');


 // Digital office: milestone gates, physical work, intake, custody and task accountability.
 assert.ok(workflow.includes("required=TRUE AND status NOT IN ('completed','not_applicable')"),'A stage cannot advance while required milestones are open.');
 assert.ok(workflow.includes("case_handoffs"),'Division transitions and staff reassignment must create formal handover records.');
 assert.ok(digitalOffice.includes("case_milestone_events"),'Milestone changes need a separate event ledger.');
 assert.ok(digitalOffice.includes("case_manual_intakes"),'Registry must distinguish incoming submissions from complaint files.');
 assert.ok(digitalOffice.includes("case_manual_intake_documents"),'Scanned incoming material must remain attached to its intake record until classification.');
 assert.ok(digitalOffice.includes("attachIntakeDocuments"),'Registry scans must be linked to the one permanent complaint file after classification.');
 assert.ok(digitalOffice.includes("case_file_movements"),'Physical file retrieval and custody must be traceable.');
 assert.ok(digitalOffice.includes("case_evidence_items"),'Physical exhibits need an item-level register.');
 assert.ok(digitalOffice.includes("case_evidence_transfers"),'Evidence custody transfer must require a separate outgoing release and incoming receipt.');
 assert.ok(digitalOffice.includes("does not itself perform or replace the physical or official action"),'Digital records must not be represented as performing physical or official acts.');
 assert.ok(digitalOffice.includes("Only the recorded physical custodian or a supervisor"),'Evidence events must be restricted to authorised custodians or supervisors.');
 assert.ok(agentUi.includes("Handover queue") && agentUi.includes("Incoming register"),'Agents must have handover and Registry intake workspaces.');
 assert.ok(agentUi.includes("Physical evidence register and chain of custody"),'Agents must record physical exhibits and custody.');
 assert.ok(agentUi.includes("Submit proof for review"),'Agents must submit milestone evidence for separate supervisor review.');
 assert.ok(staff.includes("verifyCaseMilestone") && staff.includes("returnMilestoneForCorrection"),'Supervisors must verify or return milestone evidence.');
 assert.ok(workflow.includes("Submitted for review") && workflow.includes("case_task_events"),'Tasks must have an auditable submit/review/accept lifecycle.');
 assert.ok(workflow.includes("Only a supervisor may accept or cancel a task"),'Officers cannot self-accept or self-cancel assigned tasks.');
 assert.ok(server.includes("Case assignment must use the supervisor-approved assignment workflow"),'Generic case edits must not bypass assignment handovers.');
 assert.ok(server.includes("Case stages can only change through the audited workflow transition"),'Generic case edits must not bypass stage milestone gates.');
 assert.ok(digitalOffice.includes("commission_final_closure_review"),'Resolved matters must have a Commission final-closure milestone.');
 assert.ok(!operations.includes("/workflow/transition"),'There must be only one authoritative case transition route.');

process.stdout.write('ACC workflow and security regression checks passed.\n');
