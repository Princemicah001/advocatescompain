'use strict';

const crypto = require('node:crypto');

module.exports = function registerDigitalOffice({app,pool,auth,roles,clean,audit,enc,dec,upload,validateUploads,encryptFile,decryptFile,queueDocumentExtraction=()=>{}}) {
  const supervisors = user => ['admin','reviewer'].includes(user?.role);
  const registryStaff = user => supervisors(user) || (['officer','investigator'].includes(user?.role) && user.office === 'Registry & Intake');
  const modes = ['human_record','registry_check','physical_record','in_person','external_action','official_filing','manual_report','tribunal_record'];
  const recordTypes = ['physical_meeting','interview','witness_statement','evidence_received','evidence_inspection','site_visit','adr_session','conciliation_session','court_filing','tribunal_hearing','official_correspondence','manual_report','telephone_call','other'];

  const stageTemplates = {
    'Received': [
      ['signed_complaint_review','Verify signed complaint and authority to lodge','Registry & Intake','registry_check'],
      ['incoming_material_register','Index received material and record original/copy custody','Registry & Intake','physical_record']
    ],
    'Under review': [
      ['preliminary_assessment','Record preliminary assessment and jurisdiction decision','Review & Investigations','human_record'],
      ['respondent_notice_service','Issue respondent notice and record service where required','Review & Investigations','official_filing']
    ],
    'Awaiting response': [
      ['respondent_response_or_expiry','Record respondent response or verify expiry of the stated response period','Review & Investigations','external_action']
    ],
    'Investigation': [
      ['investigation_actions','Record investigative actions, interviews and evidence examination','Review & Investigations','manual_report'],
      ['investigation_report','Prepare and record the investigation report and review outcome','Review & Investigations','manual_report']
    ],
    'ADR review': [
      ['adr_session_or_attempt','Record the actual IHADR/conciliation session or documented attempt','IHADR','in_person'],
      ['adr_written_outcome','Record the signed settlement or documented unsuccessful outcome','IHADR','manual_report']
    ],
    'Tribunal referral': [
      ['tribunal_charge_filing','Record formal charge filing and the Tribunal reference','Prosecution','official_filing'],
      ['tribunal_hearing_and_orders','Record hearing dates, appearances and formal orders/decision','Prosecution','tribunal_record']
    ],
    'Resolved': [
      ['commission_final_closure_review','Commission review of recorded outcome, required notices, settlement or Tribunal compliance and final file completeness','Commission','human_record']
    ]
  };

  async function ensureStageMilestones(db,caseId,status,actorId) {
    const templates = stageTemplates[status] || [];
    for (const [key,title,division,mode] of templates) {
      const inserted = await db.query(
        "INSERT INTO case_milestones(case_id,milestone_key,title,division,stage,completion_mode,required,created_by) VALUES($1,$2,$3,$4,$5,$6,TRUE,$7) ON CONFLICT(case_id,milestone_key,occurrence_number) DO NOTHING RETURNING id",
        [caseId,key,title,division,status,mode,actorId || null]
      );
      if (inserted.rowCount) {
        await db.query(
          "INSERT INTO case_milestone_events(milestone_id,case_id,actor_id,event_type,from_status,to_status,metadata) VALUES($1,$2,$3,'created',NULL,'pending',$4)",
          [inserted.rows[0].id,caseId,actorId || null,JSON.stringify({stage:status,completion_mode:mode,required:true})]
        );
      }
    }
  }

  async function loadCase(id) {
    const result = await pool.query(
      'SELECT id,reference,status,assigned_to,handling_office,is_demo_data FROM cases WHERE id::text=$1 OR reference=$1 LIMIT 1',
      [clean(id,80)]
    );
    return result.rows[0] || null;
  }

  function canAccessCase(c,user) {
    return !!c && (supervisors(user) ||
      (['officer','investigator'].includes(user?.role) &&
       String(c.assigned_to || '') === String(user.id) &&
       String(c.handling_office || '') === String(user.office || '')));
  }

  async function requireCase(req,res,id) {
    const c = await loadCase(id);
    if (!c) { res.status(404).json({error:'Case not found.'}); return null; }
    if (!canAccessCase(c,req.user)) { res.status(403).json({error:'This case is outside your current assignment or ACC division.'}); return null; }
    return c;
  }

  async function addCaseEvent(db,caseId,actorId,eventType,description,metadata={}) {
    await db.query(
      'INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,$3,$4,$5)',
      [caseId,actorId || null,eventType,description,JSON.stringify({visibility:'internal',...metadata})]
    );
  }

  async function attachIntakeDocuments(db,intakeId,caseId,actorId) {
    const incoming = await db.query(
      'SELECT * FROM case_manual_intake_documents WHERE intake_id=$1 AND case_document_id IS NULL ORDER BY uploaded_at,id FOR UPDATE',
      [intakeId]
    );
    const attached=[];
    for (const file of incoming.rows) {
      const created = await db.query(
        "INSERT INTO case_documents(case_id,filename,mime_type,byte_size,content,iv,auth_tag,extraction_status,extraction_progress,extraction_attempts,next_extraction_at) VALUES($1,$2,$3,$4,$5,$6,$7,'queued',0,0,NOW()) RETURNING id,filename,mime_type,byte_size,uploaded_at,extraction_status,extraction_progress",
        [caseId,file.filename,file.mime_type,file.byte_size,file.content,file.iv,file.auth_tag]
      );
      await db.query('UPDATE case_manual_intake_documents SET case_document_id=$2 WHERE id=$1',[file.id,created.rows[0].id]);
      attached.push(created.rows[0]);
    }
    if (attached.length) {
      await addCaseEvent(db,caseId,actorId,'Registry scans attached',attached.length+' scanned Registry item(s) were linked to the permanent complaint file.',{intake_id:intakeId,document_ids:attached.map(x=>x.id)});
    }
    return attached;
  }

  async function appendMilestoneEvent(db,milestone,actorId,eventType,fromStatus,toStatus,details,metadata={}) {
    await db.query(
      'INSERT INTO case_milestone_events(milestone_id,case_id,actor_id,event_type,from_status,to_status,details_enc,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [milestone.id,milestone.case_id,actorId || null,eventType,fromStatus || null,toStatus || null,details ? enc({details}) : null,JSON.stringify(metadata)]
    );
  }

  async function validateDocument(caseId,documentId) {
    if (!documentId) return true;
    const found = await pool.query('SELECT id FROM case_documents WHERE id=$1 AND case_id=$2',[documentId,caseId]);
    return !!found.rowCount;
  }

  // One read model for the digital file: actions, milestones, correspondence records,
  // paper-file location history and formal custody handovers.
  app.get('/api/staff/cases/:id/office-register',auth,async(req,res)=>{
    try {
      const c = await requireCase(req,res,req.params.id); if (!c) return;
      await ensureStageMilestones(pool,c.id,c.status,req.user.id);
      const [milestones,records,movements,handoffs,intakes,milestoneEvents,movementEvents,handoffEvents,intakeEvents,evidenceItems,evidenceEvents,evidenceTransfers,evidenceTransferEvents,custodians] = await Promise.all([
        pool.query("SELECT m.*,u.full_name created_by_name,v.full_name verified_by_name,z.full_name completed_by_name,w.full_name submitted_by_name FROM case_milestones m LEFT JOIN staff_users u ON u.id=m.created_by LEFT JOIN staff_users v ON v.id=m.verified_by LEFT JOIN staff_users z ON z.id=m.completed_by LEFT JOIN staff_users w ON w.id=m.submitted_by WHERE m.case_id=$1 ORDER BY m.created_at,m.title",[c.id]),
        pool.query("SELECT r.id,r.record_type,r.source_channel,r.occurred_at,r.location,r.official_reference,r.physical_locator,r.summary_enc,r.participants_enc,r.document_id,r.recorded_by,r.verified_by,r.verified_at,r.created_at,u.full_name recorded_by_name FROM case_office_records r LEFT JOIN staff_users u ON u.id=r.recorded_by WHERE r.case_id=$1 ORDER BY r.occurred_at DESC,r.created_at DESC LIMIT 250",[c.id]),
        pool.query("SELECT m.*,q.full_name requested_by_name,l.full_name released_by_name,g.full_name received_by_name FROM case_file_movements m LEFT JOIN staff_users q ON q.id=m.requested_by LEFT JOIN staff_users l ON l.id=m.released_by LEFT JOIN staff_users g ON g.id=m.received_by WHERE m.case_id=$1 ORDER BY m.occurred_at DESC LIMIT 150",[c.id]),
        pool.query("SELECT h.*,a.full_name from_staff_name,b.full_name to_staff_name,u.full_name accepted_by_name FROM case_handoffs h LEFT JOIN staff_users a ON a.id=h.from_staff_id LEFT JOIN staff_users b ON b.id=h.to_staff_id LEFT JOIN staff_users u ON u.id=h.accepted_by WHERE h.case_id=$1 ORDER BY h.created_at DESC LIMIT 50",[c.id]),
        registryStaff(req.user) ? pool.query("SELECT i.id,i.intake_reference,i.intake_channel,i.item_type,i.title,i.received_at,i.received_location,i.original_status,i.physical_locator,i.external_reference,i.status,i.case_id,i.duplicate_of_case_id,i.created_at,(SELECT COUNT(*)::int FROM case_manual_intake_documents d WHERE d.intake_id=i.id) document_count,COALESCE((SELECT json_agg(json_build_object('id',d.id,'filename',d.filename,'mime_type',d.mime_type,'byte_size',d.byte_size,'uploaded_at',d.uploaded_at) ORDER BY d.uploaded_at) FROM case_manual_intake_documents d WHERE d.intake_id=i.id),'[]'::json) documents FROM case_manual_intakes i WHERE i.case_id=$1 OR i.duplicate_of_case_id=$1 ORDER BY i.received_at DESC LIMIT 100",[c.id]) : Promise.resolve({rows:[]}),
        pool.query("SELECT e.id,e.milestone_id,e.event_type,e.from_status,e.to_status,e.details_enc,e.metadata,e.created_at,u.full_name actor_name FROM case_milestone_events e LEFT JOIN staff_users u ON u.id=e.actor_id WHERE e.case_id=$1 ORDER BY e.created_at,e.id",[c.id]),
        pool.query("SELECT e.id,e.movement_id,e.event_type,e.from_status,e.to_status,e.location,e.created_at,u.full_name actor_name FROM case_file_movement_events e LEFT JOIN staff_users u ON u.id=e.actor_id WHERE e.case_id=$1 ORDER BY e.created_at,e.id",[c.id]),
        pool.query("SELECT e.id,e.handoff_id,e.event_type,e.from_status,e.to_status,e.details_enc,e.metadata,e.created_at,u.full_name actor_name FROM case_handoff_events e LEFT JOIN staff_users u ON u.id=e.actor_id WHERE e.case_id=$1 ORDER BY e.created_at,e.id",[c.id]),
        registryStaff(req.user) ? pool.query("SELECT e.id,e.intake_id,e.event_type,e.from_status,e.to_status,e.details_enc,e.metadata,e.created_at,u.full_name actor_name,i.intake_reference FROM case_manual_intake_events e JOIN case_manual_intakes i ON i.id=e.intake_id LEFT JOIN staff_users u ON u.id=e.actor_id WHERE i.case_id=$1 OR i.duplicate_of_case_id=$1 ORDER BY e.created_at,e.id",[c.id]) : Promise.resolve({rows:[]}),
        pool.query("SELECT e.*,u.full_name received_by_name,v.full_name custodian_name,d.filename document_filename FROM case_evidence_items e LEFT JOIN staff_users u ON u.id=e.received_by LEFT JOIN staff_users v ON v.id=e.current_custodian LEFT JOIN case_documents d ON d.id=e.linked_document_id WHERE e.case_id=$1 ORDER BY e.received_at DESC",[c.id]),
        pool.query("SELECT e.*,u.full_name actor_name FROM case_evidence_events e LEFT JOIN staff_users u ON u.id=e.actor_id WHERE e.case_id=$1 ORDER BY e.event_at,e.id",[c.id]),
        pool.query("SELECT t.*,a.full_name from_custodian_name,b.full_name to_custodian_name FROM case_evidence_transfers t LEFT JOIN staff_users a ON a.id=t.from_custodian LEFT JOIN staff_users b ON b.id=t.to_custodian WHERE t.case_id=$1 ORDER BY t.requested_at DESC",[c.id]),
        pool.query("SELECT e.*,u.full_name actor_name FROM case_evidence_transfer_events e LEFT JOIN staff_users u ON u.id=e.actor_id WHERE e.case_id=$1 ORDER BY e.created_at,e.id",[c.id]),
        pool.query("SELECT id,full_name,role,office FROM staff_users WHERE active=TRUE AND role IN ('officer','investigator','reviewer') AND (office=$1 OR role='reviewer') ORDER BY full_name",[c.handling_office])
      ]);
      const decryptDetails=value=>{try{return value?dec(value)?.details||'':'';}catch{return '';}}
      const milestoneRows = milestones.rows.map(({completion_note_enc,verification_note_enc,...m})=>({...m,completion_note:decryptDetails(completion_note_enc),verification_note:decryptDetails(verification_note_enc)}));
      const recordRows = records.rows.map(({summary_enc,participants_enc,...r})=>({...r,summary:(()=>{try{return dec(summary_enc)?.summary||'';}catch{return '';}})(),participants:(()=>{try{return participants_enc?dec(participants_enc)?.participants||'':'';}catch{return '';}})()}));
      const movementRows = movements.rows.map(({notes_enc,...m})=>({...m,notes:decryptDetails(notes_enc)}));
      const handoffRows = handoffs.rows.map(({handover_reason_enc,response_note_enc,...h})=>({...h,handover_reason:decryptDetails(handover_reason_enc),response_note:decryptDetails(response_note_enc)}));
      const milestoneEventRows=milestoneEvents.rows.map(({details_enc,...e})=>({...e,details:decryptDetails(details_enc)}));
      const handoffEventRows=handoffEvents.rows.map(({details_enc,...e})=>({...e,details:decryptDetails(details_enc)}));
      const intakeEventRows=intakeEvents.rows.map(({details_enc,...e})=>({...e,details:decryptDetails(details_enc)}));
      const evidenceRows=evidenceItems.rows.map(({description_enc,source_details_enc,condition_on_receipt,...e})=>({...e,description:decryptDetails(description_enc),source_details:decryptDetails(source_details_enc),condition_on_receipt:decryptDetails(condition_on_receipt)}));
      const evidenceEventRows=evidenceEvents.rows.map(({details_enc,...e})=>({...e,details:decryptDetails(details_enc)}));
      const evidenceTransferRows=evidenceTransfers.rows.map(({release_note_enc,receipt_note_enc,...e})=>({...e,release_note:decryptDetails(release_note_enc),receipt_note:decryptDetails(receipt_note_enc)}));
      const evidenceTransferEventRows=evidenceTransferEvents.rows.map(({details_enc,...e})=>({...e,details:decryptDetails(details_enc)}));
      res.setHeader('Cache-Control','no-store, private');
      res.json({case:{id:c.id,reference:c.reference,status:c.status,division:c.handling_office},milestones:milestoneRows,milestone_events:milestoneEventRows,records:recordRows,movements:movementRows,movement_events:movementEvents.rows,handoffs:handoffRows,handoff_events:handoffEventRows,intakes:intakes.rows,intake_events:intakeEventRows,evidence_items:evidenceRows,evidence_events:evidenceEventRows,evidence_transfers:evidenceTransferRows,evidence_transfer_events:evidenceTransferEventRows,custodians:custodians.rows,permissions:{supervisor:supervisors(req.user),registry:registryStaff(req.user)}});
    } catch(error) {
      console.error('[digital office read]',error.message);
      res.status(503).json({error:'The digital office register could not be loaded.'});
    }
  });

  app.post('/api/staff/cases/:id/milestones',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
    try {
      const c = await requireCase(req,res,req.params.id); if (!c) return;
      const title = clean(req.body?.title,180),key = clean(req.body?.milestone_key,100) || 'manual_' + crypto.randomBytes(8).toString('hex');
      const mode = modes.includes(req.body?.completion_mode) ? req.body.completion_mode : 'human_record';
      const division = clean(req.body?.division,80) || c.handling_office;
      const stage = clean(req.body?.stage,60) || c.status;
      const due = req.body?.due_at ? new Date(req.body.due_at) : null;
      if (title.length < 5) return res.status(400).json({error:'Enter a clear milestone description.'});
      if (!supervisors(req.user) && (division !== c.handling_office || String(c.assigned_to) !== String(req.user.id))) return res.status(403).json({error:'You can only add milestones for your assigned division.'});
      if (due && Number.isNaN(due.getTime())) return res.status(400).json({error:'Enter a valid due date.'});
      const created = await pool.query(
        'INSERT INTO case_milestones(case_id,milestone_key,title,division,stage,completion_mode,required,due_at,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *',
        [c.id,key,title,division,stage,mode,req.body?.required !== false,due,req.user.id]
      );
      await appendMilestoneEvent(pool,created.rows[0],req.user.id,'created',null,'pending','Milestone added to the case record.',{completion_mode:mode,required:req.body?.required!==false});
      await audit(req,'case.milestone.create','case_milestone',created.rows[0].id,{case_id:c.id,milestone_key:key,stage,division,completion_mode:mode});
      res.status(201).json({milestone:created.rows[0]});
    } catch(error) {
      if(error.code==='23505') return res.status(409).json({error:'This milestone already exists on the case.'});
      console.error('[digital office milestone create]',error.message);
      res.status(503).json({error:'The milestone could not be created.'});
    }
  });


  app.patch('/api/staff/milestones/:id',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const found = await client.query(
        'SELECT m.*,c.assigned_to,c.handling_office FROM case_milestones m JOIN cases c ON c.id=m.case_id WHERE m.id=$1 FOR UPDATE OF m,c',
        [req.params.id]
      );
      if (!found.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({error:'Milestone not found.'}); }

      const m = found.rows[0], supervisor = supervisors(req.user);
      if (!supervisor && (
        String(m.assigned_to||'') !== String(req.user.id) ||
        String(m.handling_office||'') !== String(req.user.office||'') ||
        m.division !== req.user.office
      )) {
        await client.query('ROLLBACK');
        return res.status(403).json({error:'This milestone is outside your assigned case or division.'});
      }

      const status = clean(req.body?.status,30);
      const allowed = ['pending','in_progress','awaiting_external','blocked','submitted_for_review','completed','not_applicable'];
      if (!allowed.includes(status)) {
        await client.query('ROLLBACK');
        return res.status(400).json({error:'Choose a valid milestone status.'});
      }

      if (['completed','not_applicable'].includes(m.status)) {
        await client.query('ROLLBACK');
        return res.status(409).json({error:'This milestone is closed. Any correction must be recorded as a new, separately authorised milestone.'});
      }

      const note = clean(req.body?.completion_note,3000);
      const externalReference = clean(req.body?.external_reference,180);
      const location = clean(req.body?.location,240);
      const physicalLocator = clean(req.body?.physical_locator,240);
      const occurredAt = req.body?.occurred_at ? new Date(req.body.occurred_at) : null;
      const documentId = clean(req.body?.document_id,80) || null;

      if (occurredAt && Number.isNaN(occurredAt.getTime())) {
        await client.query('ROLLBACK');
        return res.status(400).json({error:'Enter a valid date and time for the recorded action.'});
      }
      if (documentId) {
        const doc = await client.query('SELECT id FROM case_documents WHERE id=$1 AND case_id=$2',[documentId,m.case_id]);
        if (!doc.rowCount) {
          await client.query('ROLLBACK');
          return res.status(400).json({error:'The evidence document must belong to this complaint.'});
        }
      }

      if (status === 'not_applicable') {
        if (!supervisor || note.length < 20) {
          await client.query('ROLLBACK');
          return res.status(403).json({error:'Only a supervisor may waive a milestone, and written reasons of at least twenty characters are required.'});
        }
      } else if (status === 'completed') {
        if (!supervisor) {
          await client.query('ROLLBACK');
          return res.status(403).json({error:'Only a different supervisor may verify a submitted milestone.'});
        }
        if (m.status !== 'submitted_for_review' || !m.submitted_by) {
          await client.query('ROLLBACK');
          return res.status(409).json({error:'The responsible officer must submit the milestone before supervisory verification.'});
        }
        if (String(m.submitted_by) === String(req.user.id)) {
          await client.query('ROLLBACK');
          return res.status(403).json({error:'The officer who submitted this work cannot verify their own milestone.'});
        }
        if (note.length < 20) {
          await client.query('ROLLBACK');
          return res.status(400).json({error:'Record the supervisory verification basis and supporting record.'});
        }
        if (!occurredAt && !m.occurred_at) {
          await client.query('ROLLBACK');
          return res.status(400).json({error:'The original action must have an actual occurrence date before it can be verified.'});
        }
      } else if (status === 'submitted_for_review') {
        if (supervisor) {
          await client.query('ROLLBACK');
          return res.status(403).json({error:'A supervisor cannot submit work on behalf of the responsible officer.'});
        }
        if (!['pending','in_progress','awaiting_external','blocked'].includes(m.status)) {
          await client.query('ROLLBACK');
          return res.status(409).json({error:'This milestone is not in a state that can be submitted for review.'});
        }
        if (note.length < 20) {
          await client.query('ROLLBACK');
          return res.status(400).json({error:'Record what was actually done and where its proof can be found.'});
        }
        if (!occurredAt) {
          await client.query('ROLLBACK');
          return res.status(400).json({error:'Record the actual date and time when this milestone work was performed.'});
        }
        if (['physical_record','in_person'].includes(m.completion_mode) && !location && !physicalLocator) {
          await client.query('ROLLBACK');
          return res.status(400).json({error:'Record the physical location or file locator.'});
        }
        if (['official_filing','tribunal_record'].includes(m.completion_mode) && !externalReference) {
          await client.query('ROLLBACK');
          return res.status(400).json({error:'Record the official court/Tribunal filing reference or registry receipt number.'});
        }
        if (['physical_record','in_person','official_filing','manual_report','tribunal_record','external_action'].includes(m.completion_mode) && !documentId && !physicalLocator && !externalReference) {
          await client.query('ROLLBACK');
          return res.status(400).json({error:'Attach the supporting record or record its physical/official retrieval reference.'});
        }
      } else if (status === 'blocked') {
        if (m.status === 'submitted_for_review' && !supervisor) {
          await client.query('ROLLBACK');
          return res.status(409).json({error:'This submission is awaiting supervisory review.'});
        }
        if (note.length < 12) {
          await client.query('ROLLBACK');
          return res.status(400).json({error:'Explain what is blocking the milestone or what correction is required.'});
        }
        if (m.status === 'submitted_for_review' && note.length < 20) {
          await client.query('ROLLBACK');
          return res.status(400).json({error:'A supervisor must give a reason of at least twenty characters when returning evidence for correction.'});
        }
      } else {
        if (supervisor) {
          await client.query('ROLLBACK');
          return res.status(403).json({error:'Supervisors may verify, return or waive submitted milestones; the assigned officer records operational progress.'});
        }
        if (m.status === 'submitted_for_review') {
          await client.query('ROLLBACK');
          return res.status(409).json({error:'This milestone is awaiting supervisory review and cannot be edited by its submitter.'});
        }
        if (!['pending','in_progress','awaiting_external','blocked'].includes(m.status) ||
            !['in_progress','awaiting_external'].includes(status)) {
          await client.query('ROLLBACK');
          return res.status(409).json({error:'This milestone cannot move from '+m.status+' to '+status+'.'});
        }
      }

      const fromStatus = m.status;
      const workerNote = status === 'submitted_for_review' ? enc({details:note}) :
        (status === 'blocked' && !supervisor ? enc({details:note}) : null);
      const reviewerNote = ['completed','not_applicable'].includes(status) ||
        (status === 'blocked' && supervisor) ? enc({details:note}) : null;

      const saved = await client.query(
        "UPDATE case_milestones SET status=$2,occurred_at=COALESCE($3,occurred_at),location=COALESCE(NULLIF($4,''),location),external_reference=COALESCE(NULLIF($5,''),external_reference),physical_locator=COALESCE(NULLIF($6,''),physical_locator),completion_note_enc=CASE WHEN $2 IN ('submitted_for_review','blocked') AND NOT $10 THEN COALESCE($7,completion_note_enc) ELSE completion_note_enc END,verification_note_enc=CASE WHEN $2 IN ('completed','not_applicable') OR ($2='blocked' AND $10) THEN $11 WHEN $2='submitted_for_review' THEN NULL ELSE verification_note_enc END,evidence_document_id=CASE WHEN $2='submitted_for_review' THEN COALESCE($8::uuid,evidence_document_id) ELSE evidence_document_id END,submitted_by=CASE WHEN $2='submitted_for_review' THEN $9 ELSE submitted_by END,submitted_at=CASE WHEN $2='submitted_for_review' THEN NOW() ELSE submitted_at END,completed_by=CASE WHEN $2='completed' THEN $9 ELSE completed_by END,verified_by=CASE WHEN $2 IN ('completed','not_applicable') THEN $9 WHEN $2='submitted_for_review' THEN NULL ELSE verified_by END,verified_at=CASE WHEN $2 IN ('completed','not_applicable') THEN NOW() WHEN $2='submitted_for_review' THEN NULL ELSE verified_at END,updated_at=NOW() WHERE id=$1 RETURNING *",
        [m.id,status,occurredAt,location,externalReference,physicalLocator,workerNote,documentId,req.user.id,supervisor,reviewerNote]
      );

      const eventType = status === 'completed' ? 'verified' :
        status === 'not_applicable' ? 'waived' :
        status === 'submitted_for_review' ? 'submitted_for_review' :
        status === 'blocked' && supervisor ? 'returned_for_correction' : 'updated';
      await appendMilestoneEvent(client,saved.rows[0],req.user.id,eventType,fromStatus,status,note,{
        completion_mode:m.completion_mode,
        submitter_id:status==='submitted_for_review'?req.user.id:(m.submitted_by||null),
        verifier_id:['completed','not_applicable'].includes(status)?req.user.id:null,
        external_reference:externalReference||m.external_reference||null,
        document_id:documentId||m.evidence_document_id||null,
        occurred_at:occurredAt||m.occurred_at||null,
        location:location||m.location||null
      });
      await addCaseEvent(client,m.case_id,req.user.id,'Milestone '+status,m.title+' — '+(note||status)+'.',{milestone_id:m.id,status});
      await client.query(
        'INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,$2,$3,$4,$5,$6)',
        [req.user.id,'case.milestone.'+status,'case_milestone',String(m.id),req.ip,JSON.stringify({case_id:m.case_id,from:fromStatus,to:status,completion_mode:m.completion_mode,submitted_by:saved.rows[0].submitted_by||null,verified_by:saved.rows[0].verified_by||null})]
      );
      await client.query('COMMIT');
      const {completion_note_enc,verification_note_enc,...safeMilestone}=saved.rows[0];
      const decrypt = value => { try { return value ? dec(value)?.details || '' : ''; } catch { return ''; } };
      res.json({milestone:{...safeMilestone,completion_note:decrypt(completion_note_enc),verification_note:decrypt(verification_note_enc)}});
    } catch(error) {
      try { await client.query('ROLLBACK'); } catch {}
      console.error('[digital office milestone update]',error.message);
      res.status(503).json({error:'The milestone could not be updated.'});
    } finally { client.release(); }
  });

  app.post('/api/staff/cases/:id/office-records',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
    try {
      const c = await requireCase(req,res,req.params.id); if (!c) return;
      const type = clean(req.body?.record_type,40), channel = clean(req.body?.source_channel,40) || 'staff_record';
      const occurred = req.body?.occurred_at ? new Date(req.body.occurred_at) : null;
      const location = clean(req.body?.location,240), official = clean(req.body?.official_reference,180), locator = clean(req.body?.physical_locator,240);
      const summary = clean(req.body?.summary,4000), participants = clean(req.body?.participants,2000);
      const documentId = clean(req.body?.document_id,80) || null;
      if (!recordTypes.includes(type) || !summary || summary.length < 15) return res.status(400).json({error:'Choose a record type and provide a factual note of at least fifteen characters.'});
      if (!occurred || Number.isNaN(occurred.getTime())) return res.status(400).json({error:'Record when the event actually occurred.'});
      if (['physical_meeting','interview','site_visit','adr_session','conciliation_session','evidence_inspection','tribunal_hearing'].includes(type) && !location) return res.status(400).json({error:'Record the physical venue or location.'});
      if (['court_filing','tribunal_hearing'].includes(type) && !official) return res.status(400).json({error:'Record the official court/Tribunal filing or proceeding reference.'});
      if (type === 'evidence_received' && !documentId && !locator) return res.status(400).json({error:'Attach the scanned item or record its physical file locator.'});
      if (documentId && !(await validateDocument(c.id,documentId))) return res.status(400).json({error:'The attached document must belong to this complaint.'});
      const milestoneId = clean(req.body?.milestone_id,80) || null;
      if (milestoneId) {
        const match = await pool.query('SELECT id FROM case_milestones WHERE id=$1 AND case_id=$2',[milestoneId,c.id]);
        if (!match.rowCount) return res.status(400).json({error:'The milestone must belong to this complaint.'});
      }
      const inserted = await pool.query(
        'INSERT INTO case_office_records(case_id,milestone_id,record_type,source_channel,occurred_at,location,official_reference,physical_locator,summary_enc,participants_enc,document_id,recorded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id,case_id,milestone_id,record_type,source_channel,occurred_at,location,official_reference,physical_locator,document_id,recorded_by,created_at',
        [c.id,milestoneId,type,channel,occurred,location||null,official||null,locator||null,enc({summary}),participants?enc({participants}):null,documentId,req.user.id]
      );
      await addCaseEvent(pool,c.id,req.user.id,'Office action recorded',type.replaceAll('_',' ')+' recorded for '+c.reference+'.',{office_record_id:inserted.rows[0].id,record_type:type,source_channel:channel,occurred_at:occurred.toISOString(),official_reference:official||null});
      await audit(req,'case.office_record.create','case_office_record',inserted.rows[0].id,{case_id:c.id,record_type:type,source_channel:channel,occurred_at:occurred.toISOString()});
      res.status(201).json({record:inserted.rows[0],message:'The event has been recorded; the record does not itself perform or replace the physical or official action.'});
    } catch(error) {
      console.error('[digital office record]',error.message);
      res.status(503).json({error:'The office action could not be recorded.'});
    }
  });

  app.get('/api/staff/intake',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
    if (!registryStaff(req.user)) return res.status(403).json({error:'Only Registry & Intake staff or supervisors can access the incoming register.'});
    try {
      const status = clean(req.query.status,30), values = [], where = [];
      if (status) { values.push(status); where.push('status=$'+values.length); }
      const result = await pool.query(
        "SELECT i.id,i.intake_reference,i.intake_channel,i.item_type,i.title,i.received_at,i.received_location,i.original_status,i.physical_locator,i.external_reference,i.status,i.case_id,i.duplicate_of_case_id,i.created_at,(SELECT COUNT(*)::int FROM case_manual_intake_documents d WHERE d.intake_id=i.id) document_count,COALESCE((SELECT json_agg(json_build_object('id',d.id,'filename',d.filename,'mime_type',d.mime_type,'byte_size',d.byte_size,'uploaded_at',d.uploaded_at) ORDER BY d.uploaded_at) FROM case_manual_intake_documents d WHERE d.intake_id=i.id),'[]'::json) documents,COALESCE((SELECT json_agg(json_build_object('event_type',e.event_type,'from_status',e.from_status,'to_status',e.to_status,'created_at',e.created_at,'actor_name',u.full_name) ORDER BY e.created_at,e.id) FROM case_manual_intake_events e LEFT JOIN staff_users u ON u.id=e.actor_id WHERE e.intake_id=i.id),'[]'::json) event_history FROM case_manual_intakes i "+(where.length?'WHERE '+where.join(' AND '):'')+" ORDER BY i.received_at ASC LIMIT 300",
        values
      );
      res.json({items:result.rows});
    } catch(error) { console.error('[manual intake list]',error.message); res.status(503).json({error:'The incoming register could not be loaded.'}); }
  });

  app.post('/api/staff/intake',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
    if (!registryStaff(req.user)) return res.status(403).json({error:'Only Registry & Intake staff or supervisors can register incoming papers.'});
    const channel = clean(req.body?.intake_channel,40), type = clean(req.body?.item_type,40), title = clean(req.body?.title,240);
    const received = req.body?.received_at ? new Date(req.body.received_at) : new Date();
    const allowedChannels = ['hand_delivery','courier','email_scan','official_correspondence','staff_upload','walk_in','other'];
    const allowedTypes = ['new_complaint','supplementary_report','evidence','advocate_response','court_document','tribunal_document','witness_material','other'];
    if (!allowedChannels.includes(channel) || !allowedTypes.includes(type) || title.length < 4 || Number.isNaN(received.getTime())) return res.status(400).json({error:'Check the incoming channel, item type, title and received date.'});
    const fingerprint = clean(req.body?.document_fingerprint,128) || null;
    try {
      const number = await pool.query("SELECT 'ACC-IN-'||to_char(NOW(),'YYYY')||'-'||lpad(nextval('case_manual_intake_seq')::text,6,'0') AS ref");
      const row = await pool.query(
        'INSERT INTO case_manual_intakes(intake_reference,intake_channel,item_type,title,sender_details_enc,summary_enc,received_at,received_by,received_location,original_status,physical_locator,external_reference,document_fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *',
        [number.rows[0].ref,channel,type,title,req.body?.sender_details?enc({details:clean(req.body.sender_details,1800)}):null,req.body?.summary?enc({details:clean(req.body.summary,4000)}):null,received,req.user.id,clean(req.body?.received_location,240)||null,['original','certified_copy','ordinary_copy','digital_only','unknown'].includes(req.body?.original_status)?req.body.original_status:'unknown',clean(req.body?.physical_locator,240)||null,clean(req.body?.external_reference,180)||null,fingerprint]
      );
      await pool.query("INSERT INTO case_manual_intake_events(intake_id,actor_id,event_type,to_status,metadata) VALUES($1,$2,'received','awaiting_review',$3)",[row.rows[0].id,req.user.id,JSON.stringify({channel,type,received_at:received.toISOString()})]);
      await audit(req,'case.intake.receive','case_manual_intake',row.rows[0].id,{intake_reference:number.rows[0].ref,channel,type});
      res.status(201).json({item:row.rows[0],message:'Incoming item registered. Link it to an existing complaint or open a new complaint file; do not create a second file for a duplicate submission.'});
    } catch(error) {
      if (error.code === '23505') {
        const existing = fingerprint ? await pool.query('SELECT intake_reference FROM case_manual_intakes WHERE document_fingerprint=$1',[fingerprint]) : {rows:[]};
        return res.status(409).json({error:'This document fingerprint is already registered.',existing_intake_reference:existing.rows[0]?.intake_reference||null});
      }
      console.error('[manual intake create]',error.message); res.status(503).json({error:'Incoming item could not be registered.'});
    }
  });



  app.get('/api/staff/intake/:id/documents/:documentId/content',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
    if (!registryStaff(req.user)) return res.status(403).json({error:'Only Registry & Intake staff or supervisors can retrieve pre-classification intake scans.'});
    try {
      const found=await pool.query('SELECT d.filename,d.mime_type,d.content,d.iv,d.auth_tag FROM case_manual_intake_documents d JOIN case_manual_intakes i ON i.id=d.intake_id WHERE i.id=$1 AND d.id=$2',[req.params.id,req.params.documentId]);
      if(!found.rowCount)return res.status(404).json({error:'Intake scan not found.'});
      const file=found.rows[0],buffer=decryptFile(file);
      const safeName=require('node:path').basename(file.filename).replace(/[^a-zA-Z0-9._-]/g,'_')||'registry-scan';
      res.setHeader('Content-Type',file.mime_type);
      res.setHeader('Content-Disposition','attachment; filename="'+safeName+'"');
      res.setHeader('Content-Length',String(buffer.length));
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Cache-Control','no-store, private');
      res.end(buffer);
    } catch(error) {
      console.error('[manual intake scan download]',error.message);
      res.status(503).json({error:'The Registry scan could not be retrieved.'});
    }
  });

  app.post('/api/staff/intake/:id/documents',auth,roles('admin','reviewer','officer','investigator'),upload.array('evidence',5),validateUploads,async(req,res)=>{
    if (!registryStaff(req.user)) return res.status(403).json({error:'Only Registry & Intake staff or supervisors can scan incoming material into the intake register.'});
    const files=Array.isArray(req.files)?req.files:[];
    if (!files.length) return res.status(400).json({error:'Choose at least one scanned document.'});
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      const intake=await client.query("SELECT id,status FROM case_manual_intakes WHERE id=$1 FOR UPDATE",[req.params.id]);
      if (!intake.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({error:'Incoming item not found.'}); }
      if (intake.rows[0].status!=='awaiting_review') { await client.query('ROLLBACK'); return res.status(409).json({error:'This intake item has already been classified. Upload further material to its linked complaint file.'}); }
      const saved=[];
      for (const file of files) {
        const digest=crypto.createHash('sha256').update(file.buffer).digest('hex');
        const encrypted=encryptFile(file.buffer);
        const row=await client.query(
          "INSERT INTO case_manual_intake_documents(intake_id,filename,mime_type,byte_size,content,iv,auth_tag,content_sha256,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(intake_id,content_sha256) DO NOTHING RETURNING id,filename,mime_type,byte_size,uploaded_at",
          [intake.rows[0].id,clean(require('node:path').basename(file.originalname),180),file.mimetype,file.size,encrypted.data,encrypted.iv,encrypted.tag,digest,req.user.id]
        );
        if (row.rowCount) saved.push(row.rows[0]);
        try { file.buffer.fill(0); } catch {}
      }
      await client.query("INSERT INTO case_manual_intake_events(intake_id,actor_id,event_type,to_status,metadata) VALUES($1,$2,'scans_uploaded','awaiting_review',$3)",[intake.rows[0].id,req.user.id,JSON.stringify({uploaded_count:saved.length,received_count:files.length,document_ids:saved.map(x=>x.id)})]);
      await client.query('UPDATE case_manual_intakes SET updated_at=NOW() WHERE id=$1',[intake.rows[0].id]);
      await client.query('COMMIT');
      await audit(req,'case.intake.documents.upload','case_manual_intake',intake.rows[0].id,{uploaded_count:saved.length});
      res.status(201).json({documents:saved,duplicates:files.length-saved.length,message:'Scans preserved against the Registry intake item. They will be linked to the permanent case file when Registry classifies the item.'});
    } catch(error) {
      try { await client.query('ROLLBACK'); } catch {}
      for (const file of files) { try { file.buffer?.fill(0); } catch {} }
      console.error('[manual intake documents]',error.message);
      res.status(503).json({error:'Scanned intake documents could not be saved.'});
    } finally {
      for (const file of files) { try { file.buffer?.fill(0); } catch {} }
      client.release();
    }
  });

  app.post('/api/staff/intake/:id/open-case',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
    if (!registryStaff(req.user)) return res.status(403).json({error:'Only Registry & Intake staff or supervisors can open a complaint file from manual intake.'});
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const intake = await client.query('SELECT * FROM case_manual_intakes WHERE id=$1 FOR UPDATE',[req.params.id]);
      if (!intake.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({error:'Incoming item not found.'}); }
      const item = intake.rows[0];
      if (item.case_id || item.status !== 'awaiting_review' || item.item_type !== 'new_complaint') { await client.query('ROLLBACK'); return res.status(409).json({error:'This item is already linked, is not a new complaint, or is not awaiting Registry review.'}); }
      const sender = (()=>{try{return item.sender_details_enc?dec(item.sender_details_enc)?.details||'':'';}catch{return '';}})();
      let senderData={};
      if (sender && typeof sender === 'object' && !Array.isArray(sender)) senderData=sender;
      else if (sender) { try { senderData=JSON.parse(sender); } catch { senderData={full_name:String(sender)}; } }
      const reference = 'ACC-'+new Date().getFullYear()+'-'+crypto.randomBytes(16).toString('hex').toUpperCase();
      const category = clean(req.body?.category,100) || 'Other';
      const priority = ['Low','Normal','High','Urgent'].includes(req.body?.priority)?req.body.priority:'Normal';
      const form = {
        s1_full_name:clean(senderData.full_name||senderData.name||'',180),
        s1_email:clean(senderData.email||'',180),
        s1_phone:clean(senderData.phone||'',60),
        s1_county:clean(senderData.county||'',100),
        s2_adv_fullname:clean(req.body?.respondent_name,180),
        s2_firm_name:clean(req.body?.firm_name,180),
        s5_complaint_details:clean(req.body?.complaint_summary||'',6000),
        manual_intake_reference:item.intake_reference
      };
      const inserted = await client.query(
        "INSERT INTO cases(reference,category,county,advocate_name,firm_name,status,priority,summary,complaint_data_enc,ai_analysis) VALUES($1,$2,$3,$4,$5,'Received',$6,$7,$8,$9) RETURNING id,reference,status,priority,category,received_at",
        [reference,category,form.s1_county||null,form.s2_adv_fullname||null,form.s2_firm_name||null,priority,clean(req.body?.complaint_summary,600)||'Manually received complaint; see the attached registered submission.',enc(form),JSON.stringify({source:'manual_registry_intake',ai_available:false})]
      );
      const c = inserted.rows[0];
      await client.query("UPDATE case_manual_intakes SET case_id=$2,status='linked',linked_by=$3,linked_at=NOW(),updated_at=NOW() WHERE id=$1",[item.id,c.id,req.user.id]);
      await client.query("INSERT INTO case_manual_intake_events(intake_id,actor_id,event_type,from_status,to_status,metadata) VALUES($1,$2,'opened_complaint', 'awaiting_review','linked',$3)",[item.id,req.user.id,JSON.stringify({case_reference:c.reference})]);
      await client.query("INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,'Manual complaint registered',$3,$4)",[c.id,req.user.id,'A complaint file was opened from a Registry manual intake record.',JSON.stringify({source:'manual_intake',intake_reference:item.intake_reference})]);
      await ensureStageMilestones(client,c.id,'Received',req.user.id);
      await client.query("INSERT INTO case_tasks(case_id,title,description,task_type,stage,priority,assigned_to,created_by) VALUES($1,'Verify manually received complaint','Check the signed form, authority to lodge and the registered physical/digital submission.','intake','Intake',$2,NULL,$3),($1,'Index manual submission','Link the received report, scanned copies and original custody location to the case file.','evidence','Intake',$2,NULL,$3)",[c.id,priority,req.user.id]);
      const attachedDocuments=await attachIntakeDocuments(client,item.id,c.id,req.user.id);
      await client.query('COMMIT');
      if(attachedDocuments.length) setImmediate(()=>queueDocumentExtraction());
      res.status(201).json({case:c,intake_reference:item.intake_reference,attached_documents:attachedDocuments.length,message:'Complaint file opened. The incoming scans have been linked to the one permanent case reference; retain any original paper under the recorded physical custody process.'});
    } catch(error) {
      try { await client.query('ROLLBACK'); } catch {}
      console.error('[manual intake open case]',error.message); res.status(503).json({error:'A complaint file could not be opened from this intake item.'});
    } finally { client.release(); }
  });

  app.patch('/api/staff/intake/:id/link',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
    if (!registryStaff(req.user)) return res.status(403).json({error:'Only Registry & Intake staff or supervisors can classify incoming items.'});
    const action = clean(req.body?.action,30), caseRef = clean(req.body?.case_reference,80), reason = clean(req.body?.reason,1800);
    if (!['link','duplicate','not_a_case','returned'].includes(action)) return res.status(400).json({error:'Select a valid intake action.'});
    if (['not_a_case','returned'].includes(action) && reason.length < 15) return res.status(400).json({error:'Record why this incoming item is not being filed as a complaint.'});
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const intake = await client.query('SELECT * FROM case_manual_intakes WHERE id=$1 FOR UPDATE',[req.params.id]);
      if (!intake.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({error:'Incoming item not found.'}); }
      const item = intake.rows[0];
      if (item.status !== 'awaiting_review') { await client.query('ROLLBACK'); return res.status(409).json({error:'This incoming item has already been processed. Use the existing linked file.'}); }
      let linked = null;
      if (['link','duplicate'].includes(action)) {
        const target = await client.query('SELECT id,reference FROM cases WHERE id::text=$1 OR reference=$1 FOR UPDATE',[caseRef]);
        if (!target.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({error:'Target complaint file not found.'}); }
        linked = target.rows[0];
      }
      const next = action === 'link' ? 'linked' : action === 'duplicate' ? 'duplicate' : action;
      await client.query('UPDATE case_manual_intakes SET case_id=$2,duplicate_of_case_id=$3,status=$4,linked_by=$5,linked_at=NOW(),updated_at=NOW() WHERE id=$1',[item.id,linked?.id||null,action==='duplicate'?linked?.id||null:null,next,req.user.id]);
      await client.query('INSERT INTO case_manual_intake_events(intake_id,actor_id,event_type,from_status,to_status,details_enc,metadata) VALUES($1,$2,$3,$4,$5,$6,$7)',[item.id,req.user.id,'classified',item.status,next,reason?enc({details:reason}):null,JSON.stringify({case_reference:linked?.reference||null,action})]);
      let attachedDocuments=[];
      if (linked && action==='link') {
        attachedDocuments=await attachIntakeDocuments(client,item.id,linked.id,req.user.id);
      }
      if (linked) await addCaseEvent(client,linked.id,req.user.id,action==='duplicate'?'Duplicate submission linked':'Incoming item linked','Incoming item '+item.intake_reference+' was '+(action==='duplicate'?'identified as a duplicate of ':'linked to ')+linked.reference+'.',{intake_reference:item.intake_reference,intake_id:item.id,attached_documents:attachedDocuments.length});
      await client.query('COMMIT');
      if(attachedDocuments.length) setImmediate(()=>queueDocumentExtraction());
      await audit(req,'case.intake.'+action,'case_manual_intake',item.id,{case_reference:linked?.reference||null,attached_documents:attachedDocuments.length});
      res.json({status:next,case:linked,attached_documents:attachedDocuments.length,message:'Incoming item classified and its scanned material linked without creating a second complaint file.'});
    } catch(error) {
      try { await client.query('ROLLBACK'); } catch {}
      console.error('[manual intake link]',error.message); res.status(503).json({error:'The incoming item could not be classified.'});
    } finally { client.release(); }
  });

  app.get('/api/staff/handoffs',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
    try {
      const values=[],where=[];
      if (supervisors(req.user)) {
        if (req.query.status) { values.push(clean(req.query.status,40)); where.push('h.status=$'+values.length); }
      } else {
        values.push(req.user.office); where.push('h.to_office=$'+values.length);
        values.push(req.user.id); where.push('(h.to_staff_id=$'+values.length+' OR h.status=$3)');
        values.push('awaiting_assignment');
      }
      const result = await pool.query(
        "SELECT h.id,h.case_id,h.from_office,h.to_office,h.from_staff_id,h.to_staff_id,h.initiated_by,h.status,h.manifest,h.accepted_by,h.accepted_at,h.created_at,h.updated_at,c.reference,c.status case_status,c.handling_office current_office,a.full_name from_staff_name,b.full_name to_staff_name FROM case_handoffs h JOIN cases c ON c.id=h.case_id LEFT JOIN staff_users a ON a.id=h.from_staff_id LEFT JOIN staff_users b ON b.id=h.to_staff_id "+(where.length?'WHERE '+where.join(' AND '):'')+" ORDER BY h.created_at DESC LIMIT 200",
        values
      );
      res.json({handoffs:result.rows});
    } catch(error) { console.error('[handoff queue]',error.message); res.status(503).json({error:'The handover queue could not be loaded.'}); }
  });

  app.post('/api/staff/handoffs/:id/accept',auth,roles('officer','investigator'),async(req,res)=>{
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const found = await client.query('SELECT h.*,c.assigned_to,c.handling_office FROM case_handoffs h JOIN cases c ON c.id=h.case_id WHERE h.id=$1 FOR UPDATE OF h,c',[req.params.id]);
      if (!found.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({error:'Handover not found.'}); }
      const h = found.rows[0];
      if (h.status!=='awaiting_acceptance' || String(h.to_staff_id)!==String(req.user.id) || String(h.assigned_to)!==String(req.user.id) || String(h.handling_office)!==String(req.user.office)) { await client.query('ROLLBACK'); return res.status(409).json({error:'This handover is not awaiting your acceptance.'}); }
      const note = clean(req.body?.note,1200);
      await client.query("UPDATE case_handoffs SET status='accepted',accepted_by=$2,accepted_at=NOW(),response_note_enc=$3,updated_at=NOW() WHERE id=$1",[h.id,req.user.id,note?enc({details:note}):null]);
      await client.query("INSERT INTO case_handoff_events(handoff_id,case_id,actor_id,event_type,from_status,to_status,details_enc) VALUES($1,$2,$3,'accepted','awaiting_acceptance','accepted',$4)",[h.id,h.case_id,req.user.id,note?enc({details:note}):null]);
      await addCaseEvent(client,h.case_id,req.user.id,'Handover accepted','The incoming officer acknowledged receipt of the casework and handover bundle.',{handoff_id:h.id,to_office:h.to_office});
      await client.query('COMMIT');
      await audit(req,'case.handoff.accept','case_handoff',h.id,{case_id:h.case_id,to_office:h.to_office});
      res.json({message:'Handover accepted. You are now the acknowledged case handler.'});
    } catch(error) {
      try { await client.query('ROLLBACK'); } catch {}
      console.error('[handoff accept]',error.message); res.status(503).json({error:'Handover acceptance could not be recorded.'});
    } finally { client.release(); }
  });

  app.post('/api/staff/handoffs/:id/reject',auth,roles('officer','investigator'),async(req,res)=>{
    const note = clean(req.body?.note,1500);
    if (note.length < 15) return res.status(400).json({error:'Explain why you cannot accept this handover.'});
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const found = await client.query('SELECT h.*,c.assigned_to,c.id case_id FROM case_handoffs h JOIN cases c ON c.id=h.case_id WHERE h.id=$1 FOR UPDATE OF h,c',[req.params.id]);
      if (!found.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({error:'Handover not found.'}); }
      const h = found.rows[0];
      if (h.status!=='awaiting_acceptance' || String(h.to_staff_id)!==String(req.user.id) || String(h.assigned_to)!==String(req.user.id)) { await client.query('ROLLBACK'); return res.status(409).json({error:'This handover is not awaiting your response.'}); }
      await client.query("UPDATE case_handoffs SET status='rejected',response_note_enc=$2,updated_at=NOW() WHERE id=$1",[h.id,enc({details:note})]);
      await client.query('UPDATE cases SET assigned_to=NULL,updated_at=NOW() WHERE id=$1',[h.case_id]);
      await client.query('UPDATE case_tasks SET assigned_to=NULL,updated_at=NOW() WHERE case_id=$1 AND status NOT IN (\'Completed\',\'Cancelled\',\'Submitted for review\')',[h.case_id]);
      await client.query("INSERT INTO case_handoff_events(handoff_id,case_id,actor_id,event_type,from_status,to_status,details_enc) VALUES($1,$2,$3,'rejected','awaiting_acceptance','rejected',$4)",[h.id,h.case_id,req.user.id,enc({details:note})]);
      await addCaseEvent(client,h.case_id,req.user.id,'Handover rejected','The incoming officer declined the handover; supervisor reassignment is required.',{handoff_id:h.id});
      await client.query('COMMIT');
      await audit(req,'case.handoff.reject','case_handoff',h.id,{case_id:h.case_id});
      res.json({message:'Handover declined and the case returned to the supervisor assignment queue.'});
    } catch(error) {
      try { await client.query('ROLLBACK'); } catch {}
      console.error('[handoff reject]',error.message); res.status(503).json({error:'Handover rejection could not be recorded.'});
    } finally { client.release(); }
  });

  app.post('/api/staff/cases/:id/file-movements',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
    try {
      const c = await requireCase(req,res,req.params.id); if (!c) return;
      const from = clean(req.body?.from_location,240), to = clean(req.body?.to_location,240), note = clean(req.body?.notes,1800);
      const expected = req.body?.expected_return_at ? new Date(req.body.expected_return_at) : null;
      if (!from || !to || from === to) return res.status(400).json({error:'Record the current and requested physical file locations.'});
      if (expected && Number.isNaN(expected.getTime())) return res.status(400).json({error:'Enter a valid expected return date.'});
      const inserted = await pool.query(
        "INSERT INTO case_file_movements(case_id,movement_type,status,from_location,to_location,requested_by,expected_return_at,official_reference,notes_enc) VALUES($1,'retrieval_request','requested',$2,$3,$4,$5,$6,$7) RETURNING *",
        [c.id,from,to,req.user.id,expected,clean(req.body?.official_reference,180)||null,note?enc({details:note}):null]
      );
      await pool.query("INSERT INTO case_file_movement_events(case_id,movement_id,actor_id,event_type,from_status,to_status,location) VALUES($1,$2,$3,'requested',NULL,'requested',$4)",[c.id,inserted.rows[0].id,req.user.id,from]);
      await addCaseEvent(pool,c.id,req.user.id,'Physical file retrieval requested','A physical file movement was requested from '+from+' to '+to+'.',{movement_id:inserted.rows[0].id});
      await audit(req,'case.file.retrieval.request','case_file_movement',inserted.rows[0].id,{case_id:c.id,from_location:from,to_location:to});
      res.status(201).json({movement:inserted.rows[0],message:'Retrieval request recorded. The physical file still has to be located and moved by the responsible records officer.'});
    } catch(error) { console.error('[file movement create]',error.message); res.status(503).json({error:'The physical file movement could not be requested.'}); }
  });

  app.patch('/api/staff/file-movements/:id',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const found = await client.query('SELECT m.*,c.assigned_to,c.handling_office FROM case_file_movements m JOIN cases c ON c.id=m.case_id WHERE m.id=$1 FOR UPDATE OF m,c',[req.params.id]);
      if (!found.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({error:'Movement request not found.'}); }
      const m = found.rows[0], status = clean(req.body?.status,30), sup = supervisors(req.user);
      if (!sup && String(m.assigned_to||'')!==String(req.user.id) && req.user.office!=='Registry & Intake') { await client.query('ROLLBACK'); return res.status(403).json({error:'You cannot update this physical file movement.'}); }
      const next = {requested:['released','cancelled'],released:['in_transit','received'],in_transit:['received'],received:['returned','shelved'],returned:[],shelved:[],cancelled:[]};
      if (!next[m.status]?.includes(status)) { await client.query('ROLLBACK'); return res.status(409).json({error:'This physical file movement cannot move to the selected state.'}); }
      const location = clean(req.body?.location,240);
      if (['received','returned','shelved'].includes(status) && !location) { await client.query('ROLLBACK'); return res.status(400).json({error:'Record the actual physical location when the file is received or returned.'}); }
      if (status === 'released' && !(sup || req.user.office==='Registry & Intake')) { await client.query('ROLLBACK'); return res.status(403).json({error:'Only Registry & Intake or a supervisor can release the physical file.'}); }
      const saved = await client.query(
        "UPDATE case_file_movements SET status=$2,movement_type=CASE WHEN $2='released' THEN 'released' WHEN $2='received' THEN 'received' WHEN $2 IN ('returned','shelved') THEN $2 ELSE movement_type END,released_by=CASE WHEN $2='released' THEN $3 ELSE released_by END,received_by=CASE WHEN $2 IN ('received','returned','shelved') THEN $3 ELSE received_by END,to_location=COALESCE(NULLIF($4,''),to_location),occurred_at=NOW(),updated_at=NOW() WHERE id=$1 RETURNING *",
        [m.id,status,req.user.id,location]
      );
      await client.query('INSERT INTO case_file_movement_events(case_id,movement_id,actor_id,event_type,from_status,to_status,location,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,NOW())',[m.case_id,m.id,req.user.id,'status_changed',m.status,status,location||null]);
      await addCaseEvent(client,m.case_id,req.user.id,'Physical file movement updated','Physical file movement changed from '+m.status+' to '+status+'.',{movement_id:m.id});
      await client.query('COMMIT');
      await audit(req,'case.file.movement.'+status,'case_file_movement',m.id,{case_id:m.case_id,from:m.status,to:status});
      res.json({movement:saved.rows[0]});
    } catch(error) {
      try { await client.query('ROLLBACK'); } catch {}
      console.error('[file movement update]',error.message); res.status(503).json({error:'Physical file movement could not be updated.'});
    } finally { client.release(); }
  });


  // Physical evidence must be received, identified and held by an accountable person.
  // Uploading a scan is not treated as physical receipt or transfer of custody.
  app.post('/api/staff/cases/:id/evidence-items',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
    const c=await requireCase(req,res,req.params.id);if(!c)return;
    const type=clean(req.body?.item_type,40),title=clean(req.body?.title,180),condition=clean(req.body?.condition_on_receipt,1200);
    const receivedAt=req.body?.received_at?new Date(req.body.received_at):null;
    const location=clean(req.body?.current_location,240),details=clean(req.body?.description,3000),source=clean(req.body?.source_details,1800),documentId=clean(req.body?.linked_document_id,80)||null;
    const types=['original_document','certified_copy','ordinary_copy','electronic_media','physical_object','photograph','audio_video','witness_material','court_record','other'];
    if(!types.includes(type)||title.length<4||condition.length<15||!receivedAt||Number.isNaN(receivedAt.getTime())||!location)return res.status(400).json({error:'Record the evidence type, description, actual receipt time, condition and physical or secure storage location.'});
    if(documentId&&!await validateDocument(c.id,documentId))return res.status(400).json({error:'The linked scan must already belong to this complaint.'});
    const reference=await pool.query("SELECT 'ACC-EV-'||to_char(NOW(),'YYYY')||'-'||lpad(nextval('case_evidence_ref_seq')::text,7,'0') AS ref");
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      const inserted=await client.query(
        "INSERT INTO case_evidence_items(case_id,evidence_reference,item_type,title,description_enc,source_details_enc,received_at,received_by,original_status,condition_on_receipt,seal_reference,current_location,current_custodian,linked_document_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$8,$13,$8) RETURNING *",
        [c.id,reference.rows[0].ref,type,title,details?enc({details}):null,source?enc({details:source}):null,receivedAt,req.user.id,['original','certified_copy','ordinary_copy','digital_only','unknown'].includes(req.body?.original_status)?req.body.original_status:'unknown',enc({details:condition}),clean(req.body?.seal_reference,160)||null,location,documentId]
      );
      await client.query("INSERT INTO case_evidence_events(evidence_item_id,case_id,actor_id,event_type,to_status,to_location,to_custodian,event_at,details_enc,metadata) VALUES($1,$2,$3,'physical_receipt','registered',$4,$5,$6,$7,$8)",[inserted.rows[0].id,c.id,req.user.id,location,req.user.id,receivedAt,enc({details:condition}),JSON.stringify({evidence_reference:reference.rows[0].ref,item_type:type,original_status:req.body?.original_status||'unknown',linked_document_id:documentId})]);
      await addCaseEvent(client,c.id,req.user.id,'Physical evidence received','Evidence item '+reference.rows[0].ref+' was registered with an initial condition and custody record.',{evidence_item_id:inserted.rows[0].id,evidence_reference:reference.rows[0].ref});
      await client.query('INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,$2,$3,$4,$5,$6)',[req.user.id,'case.evidence.receive','case_evidence_item',String(inserted.rows[0].id),req.ip,JSON.stringify({case_id:c.id,evidence_reference:reference.rows[0].ref,location})]);
      await client.query('COMMIT');
      const {description_enc,source_details_enc,condition_on_receipt,...safeItem}=inserted.rows[0];
      res.status(201).json({item:{...safeItem,description:decryptDetails(description_enc),source_details:decryptDetails(source_details_enc),condition_on_receipt:decryptDetails(condition_on_receipt)},message:'Evidence receipt recorded. Keep the original under the recorded custody and storage controls; a linked scan is only a digital copy.'});
    }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[evidence register]',error.message);res.status(503).json({error:'Evidence could not be registered.'});}
    finally{client.release();}
  });

  app.post('/api/staff/evidence-items/:id/events',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      const found=await client.query('SELECT e.*,c.assigned_to,c.handling_office FROM case_evidence_items e JOIN cases c ON c.id=e.case_id WHERE e.id=$1 FOR UPDATE OF e,c',[req.params.id]);
      if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Evidence item not found.'});}
      const item=found.rows[0],sup=supervisors(req.user);
      if(!sup&&!((String(item.assigned_to||'')===String(req.user.id)&&String(item.handling_office||'')===String(req.user.office||''))||String(item.current_custodian||'')===String(req.user.id))){await client.query('ROLLBACK');return res.status(403).json({error:'Only the assigned case handler, recorded evidence custodian or a supervisor may record this evidence action.'});}
      const status=clean(req.body?.status,40),eventAt=req.body?.event_at?new Date(req.body.event_at):null,location=clean(req.body?.location,240),reference=clean(req.body?.official_reference,180),note=clean(req.body?.note,3000);
      const allowed=['sealed','under_review','submitted_to_court','submitted_to_tribunal','released','returned','lost_reported','disposed_by_authority'];
      if(!allowed.includes(status)||!eventAt||Number.isNaN(eventAt.getTime())||note.length<20){await client.query('ROLLBACK');return res.status(400).json({error:'Record the evidence action, actual date/time and factual details.'});}
      if(!sup&&status!=='returned'&&status!=='lost_reported'&&String(item.current_custodian||'')!==String(req.user.id)){await client.query('ROLLBACK');return res.status(403).json({error:'Only the recorded physical custodian or a supervisor can change this evidence custody state.'});}
      const sealReference=clean(req.body?.seal_reference,160),externalRecipient=clean(req.body?.external_recipient,240),authorityReference=clean(req.body?.authority_reference,180);
      if(['submitted_to_court','submitted_to_tribunal'].includes(status)&&(!reference||!externalRecipient||!location)){await client.query('ROLLBACK');return res.status(400).json({error:'Record the official receipt/reference, the court or Tribunal recipient, and the physical filing location.'});}
      if(['sealed','under_review','returned','disposed_by_authority'].includes(status)&&!location){await client.query('ROLLBACK');return res.status(400).json({error:'Record the actual storage or receiving location.'});}
      if(status==='sealed'&&!sealReference){await client.query('ROLLBACK');return res.status(400).json({error:'Record the actual seal number or seal reference.'});}
      if(status==='released'&&(!sup||!externalRecipient||!reference||!authorityReference||!location)){await client.query('ROLLBACK');return res.status(403).json({error:'Release from Commission custody requires supervisory authority, the recipient, a receipt/reference and the actual destination.'});}
      if(status==='disposed_by_authority'&&(!sup||!authorityReference)){await client.query('ROLLBACK');return res.status(403).json({error:'Disposal requires a supervisor and a recorded written authority reference.'});}
      const next={registered:['sealed','under_review','submitted_to_court','submitted_to_tribunal','released','lost_reported','disposed_by_authority'],sealed:['under_review','submitted_to_court','submitted_to_tribunal','released','lost_reported','disposed_by_authority'],under_review:['sealed','submitted_to_court','submitted_to_tribunal','released','lost_reported','disposed_by_authority'],submitted_to_court:['returned','under_review'],submitted_to_tribunal:['returned','under_review'],released:['returned'],returned:['under_review','sealed','submitted_to_court','submitted_to_tribunal'],lost_reported:['under_review'],disposed_by_authority:[]};
      if(!next[item.evidence_status]?.includes(status)){await client.query('ROLLBACK');return res.status(409).json({error:'This evidence item cannot move from '+item.evidence_status+' to '+status+'.'});}
      const nextCustodian=['submitted_to_court','submitted_to_tribunal','released'].includes(status)?null:status==='returned'?req.user.id:item.current_custodian;
      const saved=await client.query("UPDATE case_evidence_items SET evidence_status=$2,current_location=COALESCE(NULLIF($3,''),current_location),seal_reference=COALESCE(NULLIF($4,''),seal_reference),current_custodian=$5,updated_at=NOW() WHERE id=$1 RETURNING *",[item.id,status,location,sealReference,nextCustodian]);
      await client.query('INSERT INTO case_evidence_events(evidence_item_id,case_id,actor_id,event_type,from_status,to_status,from_location,to_location,from_custodian,to_custodian,event_at,details_enc,metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',[item.id,item.case_id,req.user.id,status,item.evidence_status,status,item.current_location,location||item.current_location,item.current_custodian,nextCustodian,eventAt,enc({details:note}),JSON.stringify({official_reference:reference||null,external_recipient:externalRecipient||null,authority_reference:authorityReference||null})]);
      await addCaseEvent(client,item.case_id,req.user.id,'Evidence custody event',item.evidence_reference+' — '+status.replaceAll('_',' ')+'.',{evidence_item_id:item.id,evidence_reference:item.evidence_reference});
      await client.query('INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,$2,$3,$4,$5,$6)',[req.user.id,'case.evidence.'+status,'case_evidence_item',String(item.id),req.ip,JSON.stringify({case_id:item.case_id,from:item.evidence_status,to:status,official_reference:reference||null})]);
      await client.query('COMMIT');
      res.json({item:saved.rows[0],message:'Evidence action recorded with a separate audit event.'});
    }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[evidence event]',error.message);res.status(503).json({error:'Evidence action could not be recorded.'});}
    finally{client.release();}
  });


  app.get('/api/staff/evidence-transfers/incoming',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
    try{
      const rows=await pool.query(
        "SELECT t.id,t.evidence_item_id,t.case_id,t.from_custodian,t.to_custodian,t.from_location,t.to_location,t.status,t.requested_at,t.released_at,t.received_at,e.evidence_reference,e.title,e.item_type,e.evidence_status,c.reference case_reference,a.full_name from_custodian_name,b.full_name to_custodian_name FROM case_evidence_transfers t JOIN case_evidence_items e ON e.id=t.evidence_item_id JOIN cases c ON c.id=t.case_id LEFT JOIN staff_users a ON a.id=t.from_custodian LEFT JOIN staff_users b ON b.id=t.to_custodian WHERE (t.to_custodian=$1 AND t.status IN ('awaiting_release','awaiting_receipt')) OR (t.from_custodian=$1 AND t.status IN ('awaiting_release','awaiting_receipt')) ORDER BY t.requested_at DESC LIMIT 150",
        [req.user.id]
      );
      res.setHeader('Cache-Control','no-store, private');res.json({transfers:rows.rows});
    }catch(error){console.error('[evidence transfer queue]',error.message);res.status(503).json({error:'Evidence custody transfers could not be loaded.'});}
  });

  app.post('/api/staff/evidence-items/:id/transfers',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      const found=await client.query('SELECT e.*,c.assigned_to,c.handling_office FROM case_evidence_items e JOIN cases c ON c.id=e.case_id WHERE e.id=$1 FOR UPDATE OF e,c',[req.params.id]);
      if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Evidence item not found.'});}
      const item=found.rows[0],sup=supervisors(req.user);
      if(!sup&&String(item.current_custodian||'')!==String(req.user.id)){await client.query('ROLLBACK');return res.status(403).json({error:'Only the recorded current custodian or a supervisor can request an evidence transfer.'});}
      if(!item.current_custodian||['released','disposed_by_authority','lost_reported','submitted_to_court','submitted_to_tribunal'].includes(item.evidence_status)){await client.query('ROLLBACK');return res.status(409).json({error:'This item is not currently held in Commission custody and cannot be transferred between staff.'});}
      const recipient=await client.query("SELECT id,full_name,office FROM staff_users WHERE id=$1 AND active=TRUE AND role IN ('officer','investigator','reviewer') FOR SHARE",[clean(req.body?.to_custodian,50)]);
      if(!recipient.rowCount){await client.query('ROLLBACK');return res.status(400).json({error:'Select an active staff recipient.'});}
      const destination=clean(req.body?.to_location,240),note=clean(req.body?.note,1800);
      if(!destination||note.length<15){await client.query('ROLLBACK');return res.status(400).json({error:'Record the physical destination and reason for the transfer.'});}
      const pending=await client.query("SELECT id FROM case_evidence_transfers WHERE evidence_item_id=$1 AND status IN ('awaiting_release','in_transit','awaiting_receipt') FOR UPDATE",[item.id]);
      if(pending.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'There is already an active custody transfer for this item.'});}
      const transfer=await client.query("INSERT INTO case_evidence_transfers(evidence_item_id,case_id,from_custodian,to_custodian,from_location,to_location,status,requested_by,release_note_enc) VALUES($1,$2,$3,$4,$5,$6,'awaiting_release',$7,$8) RETURNING *",[item.id,item.case_id,item.current_custodian,recipient.rows[0].id,item.current_location,destination,req.user.id,enc({details:note})]);
      await client.query("INSERT INTO case_evidence_transfer_events(transfer_id,evidence_item_id,case_id,actor_id,event_type,from_status,to_status,details_enc) VALUES($1,$2,$3,$4,'requested',NULL,'awaiting_release',$5)",[transfer.rows[0].id,item.id,item.case_id,req.user.id,enc({details:note})]);
      await client.query('COMMIT');
      await audit(req,'case.evidence.transfer.request','case_evidence_transfer',transfer.rows[0].id,{case_id:item.case_id,evidence_reference:item.evidence_reference,to_custodian:recipient.rows[0].id});
      res.status(201).json({transfer:transfer.rows[0],message:'Custody transfer requested. The current custodian must record physical release, and the recipient must separately acknowledge actual receipt.'});
    }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[evidence transfer request]',error.message);res.status(503).json({error:'Evidence transfer could not be requested.'});}
    finally{client.release();}
  });

  app.post('/api/staff/evidence-transfers/:id/release',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      const found=await client.query('SELECT t.*,e.current_custodian,e.current_location,e.evidence_reference FROM case_evidence_transfers t JOIN case_evidence_items e ON e.id=t.evidence_item_id WHERE t.id=$1 FOR UPDATE OF t,e',[req.params.id]);
      if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Custody transfer not found.'});}
      const t=found.rows[0],sup=supervisors(req.user),note=clean(req.body?.note,1800);
      if(t.status!=='awaiting_release'||(!sup&&String(t.from_custodian||'')!==String(req.user.id))){await client.query('ROLLBACK');return res.status(403).json({error:'Only the current custodian or a supervisor can record physical release.'});}
      if(String(t.current_custodian||'')!==String(t.from_custodian||'')||String(t.current_location||'')!==String(t.from_location||'')){await client.query('ROLLBACK');return res.status(409).json({error:'Current custody differs from the proposed transfer. Reconcile the register first.'});}
      if(note.length<15){await client.query('ROLLBACK');return res.status(400).json({error:'Record the actual physical release and handover details.'});}
      await client.query("UPDATE case_evidence_transfers SET status='awaiting_receipt',released_by=$2,released_at=NOW(),updated_at=NOW(),release_note_enc=$3 WHERE id=$1",[t.id,req.user.id,enc({details:note})]);
      await client.query("INSERT INTO case_evidence_transfer_events(transfer_id,evidence_item_id,case_id,actor_id,event_type,from_status,to_status,details_enc) VALUES($1,$2,$3,$4,'released','awaiting_release','awaiting_receipt',$5)",[t.id,t.evidence_item_id,t.case_id,req.user.id,enc({details:note})]);
      await client.query('COMMIT');
      await audit(req,'case.evidence.transfer.release','case_evidence_transfer',t.id,{case_id:t.case_id,evidence_reference:t.evidence_reference});
      res.json({message:'Physical release recorded. The item remains assigned to the outgoing custodian until the receiving person acknowledges actual receipt.'});
    }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[evidence transfer release]',error.message);res.status(503).json({error:'Physical evidence release could not be recorded.'});}
    finally{client.release();}
  });

  app.post('/api/staff/evidence-transfers/:id/accept',auth,roles('officer','investigator','reviewer'),async(req,res)=>{
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      const found=await client.query('SELECT t.*,e.current_custodian,e.current_location,e.evidence_reference FROM case_evidence_transfers t JOIN case_evidence_items e ON e.id=t.evidence_item_id WHERE t.id=$1 FOR UPDATE OF t,e',[req.params.id]);
      if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Custody transfer not found.'});}
      const t=found.rows[0],note=clean(req.body?.note,1800);
      if(t.status!=='awaiting_receipt'||String(t.to_custodian)!==String(req.user.id)){await client.query('ROLLBACK');return res.status(403).json({error:'Only the nominated receiving custodian may acknowledge this transfer.'});}
      if(note.length<15){await client.query('ROLLBACK');return res.status(400).json({error:'Record the actual condition and receipt of the physical evidence.'});}
      const item=await client.query("UPDATE case_evidence_items SET current_custodian=$2,current_location=$3,updated_at=NOW() WHERE id=$1 AND current_custodian IS NOT DISTINCT FROM $4 RETURNING *",[t.evidence_item_id,req.user.id,t.to_location,t.from_custodian]);
      if(!item.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Evidence current custodian changed; supervisor reconciliation is required.'});}
      await client.query("UPDATE case_evidence_transfers SET status='accepted',received_by=$2,received_at=NOW(),receipt_note_enc=$3,updated_at=NOW() WHERE id=$1",[t.id,req.user.id,enc({details:note})]);
      await client.query("INSERT INTO case_evidence_transfer_events(transfer_id,evidence_item_id,case_id,actor_id,event_type,from_status,to_status,details_enc) VALUES($1,$2,$3,$4,'accepted','awaiting_receipt','accepted',$5)",[t.id,t.evidence_item_id,t.case_id,req.user.id,enc({details:note})]);
      await client.query("INSERT INTO case_evidence_events(evidence_item_id,case_id,actor_id,event_type,from_status,to_status,from_location,to_location,from_custodian,to_custodian,details_enc,metadata) VALUES($1,$2,$3,'custody_transferred',NULL,NULL,$4,$5,$6,$7,$8,$9)",[t.evidence_item_id,t.case_id,req.user.id,t.from_location,t.to_location,t.from_custodian,req.user.id,enc({details:note}),JSON.stringify({transfer_id:t.id})]);
      await addCaseEvent(client,t.case_id,req.user.id,'Evidence custody accepted','Custody of '+t.evidence_reference+' was physically acknowledged by the receiving staff member.',{evidence_item_id:t.evidence_item_id,transfer_id:t.id});
      await client.query('COMMIT');
      await audit(req,'case.evidence.transfer.accept','case_evidence_transfer',t.id,{case_id:t.case_id,evidence_reference:t.evidence_reference});
      res.json({message:'Physical receipt acknowledged. The evidence register now records you as the responsible custodian.'});
    }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[evidence transfer accept]',error.message);res.status(503).json({error:'Evidence receipt could not be acknowledged.'});}
    finally{client.release();}
  });

  return {ensureStageMilestones};
};
