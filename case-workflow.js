'use strict';

module.exports=function registerCaseWorkflow({app,pool,auth,roles,clean,audit,sendCaseEmail,enc,dec,ensureStageMilestones=async()=>{}}){
 const CLOSED=['Resolved','Closed','Withdrawn'];
 const ALLOWED={
  'Received':['Under review'],
  'Under review':['Awaiting response','Investigation','Closed'],
  'Awaiting response':['Under review','Investigation','Closed'],
  'Investigation':['Awaiting response','ADR review','Tribunal referral','Closed'],
  'ADR review':['Tribunal referral','Resolved'],
  'Tribunal referral':['Resolved'],
  'Resolved':['Closed'],
  'Closed':[],
  'Withdrawn':[]
 };
 const TASKS={
  'Received':[
   ['Completeness and jurisdiction review','Check filing particulars and identify jurisdictional questions.','intake'],
   ['Evidence register review','Review submitted evidence and identify missing or unreadable material.','evidence'],
   ['Respondent particulars verification','Verify respondent and firm particulars against reliable records.','verification']
  ],
  'Under review':[['Determine handling pathway','Record preliminary issues, applicable procedure and the authorised next action.','assessment']],
  'Awaiting response':[['Monitor advocate response','Record the deadline from the actual notice or verified applicable rule.','response']],
  'Investigation':[['Prepare investigation plan','Record investigation questions, evidence sources, responsible officers and approved due dates.','investigation']],
  'ADR review':[['IHADR session and settlement monitoring','Record invitations, voluntary participation, session, agreement and compliance milestones.','adr']],
  'Tribunal referral':[['Prepare prosecution and referral bundle','Verify procedural prerequisites, evidence bundle and authorised approval.','referral']]
 };
 const supervisor=user=>['admin','reviewer'].includes(user?.role);
 const officeFor=status=>status==='Received'?'Registry & Intake':status==='ADR review'?'IHADR':status==='Tribunal referral'?'Prosecution':CLOSED.includes(status)?'Commission':'Review & Investigations';
 const stageFor=status=>status==='Received'?'Intake':status==='Under review'?'Preliminary review':status==='Awaiting response'?'Response':status;
 function permitted(current,user){
  if(supervisor(user))return ALLOWED[current.status]||[];
  if(!['officer','investigator'].includes(user?.role)||String(current.assigned_to||'')!==String(user.id)||String(current.handling_office||'')!==String(user.office||''))return [];
  if(user.role==='investigator')return current.handling_office==='Review & Investigations'&&current.status==='Investigation'?['Awaiting response']:[];
  const matrix={
   'Registry & Intake':{'Received':['Under review']},
   'Review & Investigations':{'Under review':['Awaiting response','Investigation'],'Awaiting response':['Under review','Investigation'],'Investigation':['Awaiting response']},
   'IHADR':{},'Prosecution':{},'Commission':{}
  };
  return (matrix[current.handling_office]?.[current.status]||[]).filter(x=>(ALLOWED[current.status]||[]).includes(x));
 }
 async function createStageTasks(db,caseId,status,actorId){
  for(const [title,description,type] of (TASKS[status]||[])){
   await db.query("INSERT INTO case_tasks(case_id,title,description,task_type,stage,priority,created_by,assigned_to) SELECT $1,$2,$3,$4,$5,'Normal',$6,c.assigned_to FROM cases c WHERE c.id=$1 AND NOT EXISTS (SELECT 1 FROM case_tasks WHERE case_id=$1 AND title=$2 AND status NOT IN ('Completed','Cancelled'))",[caseId,title,description,type,stageFor(status),actorId]);
  }
 }
 function decode(value,key){try{return value?dec(value)?.[key]||'':'';}catch{return '';}}
 async function caseFor(id){
  return pool.query('SELECT id,reference,status,priority,assigned_to,handling_office,received_at,due_at,is_demo_data,complaint_data_enc FROM cases WHERE id::text=$1 OR reference=$1',[clean(id,80)]);
 }
 async function loadAdr(db,caseId){
  const result=await db.query('SELECT * FROM case_adr_assessments WHERE case_id=$1',[caseId]);
  if(!result.rowCount)return null;
  const a=result.rows[0];
  return{
   case_id:a.case_id,suitability_status:a.suitability_status,
   suitability_reason:decode(a.suitability_reason_enc,'reason'),
   suitability_approved_at:a.suitability_approved_at,
   complainant_consent:!!a.complainant_consent,respondent_consent:!!a.respondent_consent,
   complainant_consent_note:decode(a.complainant_consent_note_enc,'note'),
   respondent_consent_note:decode(a.respondent_consent_note_enc,'note'),
   complainant_consent_at:a.complainant_consent_at,respondent_consent_at:a.respondent_consent_at,
   complainant_participation_status:a.complainant_participation_status,
   respondent_participation_status:a.respondent_participation_status,
   session_at:a.session_at,agreement_status:a.agreement_status,
   agreement_summary:decode(a.agreement_summary_enc,'summary'),
   compliance_due_at:a.compliance_due_at,
   compliance_note:decode(a.compliance_note_enc,'note'),
   ai_drafting_approved:!!a.ai_drafting_approved,
   ai_drafting_approved_at:a.ai_drafting_approved_at,
   updated_at:a.updated_at
  };
 }

 // Explicit workflow read model keeps the client view in step with the server's permissions.
 app.get('/api/staff/cases/:id/workflow',auth,async(req,res)=>{
  try{
   const found=await caseFor(req.params.id);
   if(!found.rowCount)return res.status(404).json({error:'Case not found.'});
   const c=found.rows[0];
   if(!supervisor(req.user)&&(String(c.assigned_to||'')!==String(req.user.id)||String(c.handling_office||'')!==String(req.user.office||'')))return res.status(403).json({error:'This case is outside your current assignment or ACC division.'});
   await ensureStageMilestones(pool,c.id,c.status,req.user.id);
   const [history,outcomeRows,adr,milestoneRows]=await Promise.all([
    pool.query('SELECT t.id,t.from_status,t.to_status,t.reason,t.created_at,u.full_name actor_name FROM case_workflow_transitions t LEFT JOIN staff_users u ON u.id=t.actor_id WHERE t.case_id=$1 ORDER BY t.created_at ASC',[c.id]),
    pool.query('SELECT o.id,o.outcome_type,o.outcome_note_enc,o.created_at,u.full_name recorded_by_name FROM case_outcomes o LEFT JOIN staff_users u ON u.id=o.recorded_by WHERE o.case_id=$1 ORDER BY o.created_at DESC',[c.id]),
    loadAdr(pool,c.id),
    pool.query('SELECT id,milestone_key,title,division,stage,completion_mode,required,status,due_at,occurred_at,location,external_reference,physical_locator,evidence_document_id,created_by,completed_by,verified_by,verified_at,created_at,updated_at FROM case_milestones WHERE case_id=$1 ORDER BY created_at,title',[c.id])
   ]);
   const outcomes=outcomeRows.rows.map(o=>({id:o.id,outcome_type:o.outcome_type,note:decode(o.outcome_note_enc,'note'),created_at:o.created_at,recorded_by_name:o.recorded_by_name}));
   res.setHeader('Cache-Control','no-store, private');
   res.json({
    workflow:{allowed_transitions:permitted(c,req.user),can_supervise:supervisor(req.user),division:c.handling_office,assigned_to:c.assigned_to,stage_history:history.rows,milestones:milestoneRows.rows},
    adr,outcomes
   });
  }catch(error){console.error('[case workflow read]',error.message);res.status(503).json({error:'The workflow record could not be loaded.'});}
 });

 // Single authoritative transition endpoint; stage changes and audit rows commit together.
 app.post('/api/staff/cases/:id/workflow/transition',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
  const to=clean(req.body?.to_status,40),reason=clean(req.body?.reason,1200);
  if(reason.length<10)return res.status(400).json({error:'Record a reason of at least ten characters.'});
  const client=await pool.connect();
  let updated=null,reference='',from='',recipient=null,notificationId=null,subject='',isDemo=false,handoff=false;
  try{
   await client.query('BEGIN');
   const found=await client.query('SELECT * FROM cases WHERE id::text=$1 OR reference=$1 FOR UPDATE',[req.params.id]);
   if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Case not found.'});}
   const current=found.rows[0];from=current.status;reference=current.reference;isDemo=!!current.is_demo_data;
   await ensureStageMilestones(client,current.id,from,req.user.id);
   const outstanding=await client.query("SELECT COUNT(*)::int count FROM case_milestones WHERE case_id=$1 AND stage=$2 AND required=TRUE AND status NOT IN ('completed','not_applicable')",[current.id,from]);
   if(outstanding.rows[0].count>0){await client.query('ROLLBACK');return res.status(409).json({error:'This stage has '+outstanding.rows[0].count+' required milestone(s) still open. Record the physical/manual/external work, submit proof for review and obtain any required verification before progressing.'});}
   if(!permitted(current,req.user).includes(to)){await client.query('ROLLBACK');return res.status(403).json({error:'This next stage is not permitted for your role, case assignment or ACC division.'});}
   if(to==='ADR review'){
    const adrReason=clean(req.body?.adr_suitability_reason,1800);
    if(!supervisor(req.user)||req.body?.adr_suitability_approved!==true||adrReason.length<20){await client.query('ROLLBACK');return res.status(400).json({error:'A supervisor must record and approve the reasons for IHADR referral.'});}
    await client.query("INSERT INTO case_adr_assessments(case_id,suitability_status,suitability_reason_enc,suitability_approved_by,suitability_approved_at,updated_by) VALUES($1,'approved',$2,$3,NOW(),$3) ON CONFLICT(case_id) DO UPDATE SET suitability_status='approved',suitability_reason_enc=EXCLUDED.suitability_reason_enc,suitability_approved_by=EXCLUDED.suitability_approved_by,suitability_approved_at=NOW(),updated_by=EXCLUDED.updated_by,updated_at=NOW()",[current.id,enc({reason:adrReason}),req.user.id]);
   }
   if(from==='ADR review'&&to==='Tribunal referral'){
    const adr=await client.query('SELECT agreement_status FROM case_adr_assessments WHERE case_id=$1 FOR UPDATE',[current.id]);
    if(!adr.rowCount||!['defaulted','unsuccessful'].includes(adr.rows[0].agreement_status)){await client.query('ROLLBACK');return res.status(409).json({error:'IHADR must record an unsuccessful process or verified settlement default before Prosecution referral.'});}
   }
   const outcomeType=clean(req.body?.outcome_type,60),outcomeNote=clean(req.body?.outcome_note,2200);
   if(to==='Resolved'){
    const expected=from==='ADR review'?'amicable_settlement_complied':from==='Tribunal referral'?'tribunal_outcome_recorded':'';
    if(!expected||outcomeType!==expected||outcomeNote.length<20){await client.query('ROLLBACK');return res.status(400).json({error:'Record the completed settlement or Tribunal outcome and reasons before resolving.'});}
    if(from==='ADR review'){
     const adr=await client.query('SELECT agreement_status FROM case_adr_assessments WHERE case_id=$1 FOR UPDATE',[current.id]);
     if(!adr.rowCount||adr.rows[0].agreement_status!=='complied'){await client.query('ROLLBACK');return res.status(409).json({error:'IHADR resolution requires verified settlement compliance.'});}
    }
   }
   if(to==='Closed'&&from!=='Resolved'){
    const outcomes=['rejected_no_substance','outside_acc_mandate','no_misconduct_established','other_authorised_outcome'];
    if(!supervisor(req.user)||!outcomes.includes(outcomeType)||outcomeNote.length<20){await client.query('ROLLBACK');return res.status(400).json({error:'A reviewer must record an authorised closure outcome and reasons.'});}
   }
   if(to==='Closed'&&from==='Resolved'){
    const prior=await client.query('SELECT id FROM case_outcomes WHERE case_id=$1 ORDER BY created_at DESC LIMIT 1',[current.id]);
    if(!prior.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'A human-recorded outcome is required before final closure.'});}
   }
   if(to==='Resolved'||(to==='Closed'&&from!=='Resolved'))await client.query('INSERT INTO case_outcomes(case_id,outcome_type,outcome_note_enc,recorded_by) VALUES($1,$2,$3,$4)',[current.id,outcomeType,enc({note:outcomeNote}),req.user.id]);
   const nextOffice=officeFor(to);handoff=!['Closed','Withdrawn'].includes(to)&&nextOffice!==String(current.handling_office||'');
   const changed=await client.query("UPDATE cases SET status=$1,handling_office=$2,assigned_to=CASE WHEN $5 THEN NULL ELSE assigned_to END,updated_at=NOW(),resolved_at=CASE WHEN $1 IN ('Resolved','Closed','Withdrawn') THEN NOW() ELSE NULL END WHERE id=$3 AND status=$4 RETURNING id,reference,status,handling_office,assigned_to,updated_at,resolved_at",[to,nextOffice,current.id,from,handoff]);
   if(!changed.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'The case changed before this action was saved. Refresh and review it.'});}
   updated=changed.rows[0];
   await client.query('INSERT INTO case_workflow_transitions(case_id,actor_id,from_status,to_status,reason) VALUES($1,$2,$3,$4,$5)',[current.id,req.user.id,from,to,reason]);
   await client.query("INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,'Status changed',$3,$4)",[current.id,req.user.id,'Stage changed from '+from+' to '+to+'. '+reason,JSON.stringify({from,to,reason,visibility:'internal'})]);
   if(handoff){
    if(current.assigned_to)await client.query("UPDATE notifications SET status='cancelled',next_attempt_at=NULL,updated_at=NOW() WHERE case_id=$1 AND recipient=(SELECT email FROM staff_users WHERE id=$2) AND channel='email' AND status IN ('queued','failed') AND (subject LIKE 'Task due soon — %' OR subject LIKE 'Overdue task — %')",[current.id,current.assigned_to]);
    await client.query("UPDATE case_tasks SET assigned_to=NULL,reminder_sent_at=NULL,overdue_notice_sent_at=NULL,updated_at=NOW() WHERE case_id=$1 AND status NOT IN ('Completed','Cancelled')",[current.id]);
    const [docs,tasks]=await Promise.all([
     client.query('SELECT id,filename,mime_type,byte_size,uploaded_at FROM case_documents WHERE case_id=$1 ORDER BY uploaded_at',[current.id]),
     client.query("SELECT id,title,status,priority,due_at,assigned_to FROM case_tasks WHERE case_id=$1 AND status NOT IN ('Completed','Cancelled') ORDER BY due_at NULLS LAST,created_at",[current.id])
    ]);
    const bundle={reference:current.reference,from_office:current.handling_office,to_office:nextOffice,stage:to,documents:docs.rows,tasks:tasks.rows,created_at:new Date().toISOString()};
    const handoffRow=await client.query("INSERT INTO case_handoffs(case_id,from_office,to_office,from_staff_id,initiated_by,status,handover_reason_enc,manifest) VALUES($1,$2,$3,$4,$5,'awaiting_assignment',$6,$7) RETURNING id",[current.id,current.handling_office,nextOffice,current.assigned_to||null,req.user.id,enc({details:reason}),JSON.stringify(bundle)]);
    await client.query("INSERT INTO case_handoff_events(handoff_id,case_id,actor_id,event_type,from_status,to_status,details_enc,metadata) VALUES($1,$2,$3,'division_handoff',NULL,'awaiting_assignment',$4,$5)",[handoffRow.rows[0].id,current.id,req.user.id,enc({details:reason}),JSON.stringify({from_office:current.handling_office,to_office:nextOffice,document_count:docs.rowCount,open_task_count:tasks.rowCount})]);
    await client.query("INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,'Division handoff',$3,$4)",[current.id,req.user.id,'Complaint routed to '+nextOffice+'. Awaiting supervisor assignment and acknowledgement by the receiving officer.',JSON.stringify({from_office:current.handling_office,to_office:nextOffice,from_assigned_to:current.assigned_to||null,handoff_id:handoffRow.rows[0].id,visibility:'internal'})]);
   }
   await ensureStageMilestones(client,current.id,to,req.user.id);
   for(const [title,description,type] of (TASKS[to]||[])){
    const createdTask=await client.query("INSERT INTO case_tasks(case_id,title,description,task_type,stage,priority,created_by,assigned_to) SELECT $1,$2,$3,$4,$5,'Normal',$6,c.assigned_to FROM cases c WHERE c.id=$1 AND NOT EXISTS (SELECT 1 FROM case_tasks WHERE case_id=$1 AND title=$2 AND status NOT IN ('Completed','Cancelled')) RETURNING id",[current.id,title,description,type,stageFor(to),req.user.id]);
   if(createdTask.rowCount)await client.query("INSERT INTO case_task_events(task_id,case_id,actor_id,event_type,to_status,details_enc) VALUES($1,$2,$3,'created','Open',$4)",[createdTask.rows[0].id,current.id,req.user.id,enc({details:'Stage task created for '+to+'.'})]);
   }
   await client.query('INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,$2,$3,$4,$5,$6)',[req.user.id,'case.workflow.transition','case',String(current.id),req.ip,JSON.stringify({from,to,from_office:current.handling_office,to_office:nextOffice,handoff,outcome_type:outcomeType||null})]);
   const form=dec(current.complaint_data_enc),email=clean(form.s1_email||form.complainant_email,180).toLowerCase();
   if(!isDemo&&/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)){
    recipient=email;subject='Case stage update — '+reference;
    const body='The recorded status of your complaint '+reference+' has changed from '+from+' to '+to+'.\\n\\nThis is an administrative status update only, not a determination of the complaint. Use your reference and email verification code in the secure tracking portal to see published progress.';
    const q=await client.query("INSERT INTO notifications(case_id,recipient,subject,body,body_enc,channel,status) VALUES($1,$2,$3,'',$4,'email','queued') RETURNING id",[current.id,recipient,subject,enc({body})]);
    notificationId=q.rows[0].id;
   }
   await client.query('COMMIT');
  }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[workflow transition]',error.message);return res.status(503).json({error:'The workflow transition could not be saved.'});}
  finally{client.release();}
  let mail={sent:false,queued:false,reason:isDemo?'Synthetic demonstration record; no email sent.':recipient?'Email delivery pending.':'No valid complainant email recorded.'};
  if(recipient){try{mail=await sendCaseEmail(updated.id,recipient,subject,'',notificationId);}catch(error){console.error('[workflow email]',error.message);mail={sent:false,queued:true,reason:'The stage change is saved; email delivery will be retried.'};}}
  res.json({case:updated,handoff_required:handoff,complainant_notification:mail});
 });

 // Structured IHADR record. This is not an AI mediation or settlement service.
 app.patch('/api/staff/cases/:id/adr',auth,roles('admin','reviewer','officer'),async(req,res)=>{
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const found=await client.query('SELECT id,status,priority,assigned_to,handling_office FROM cases WHERE id::text=$1 OR reference=$1 FOR UPDATE',[req.params.id]);
   if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Case not found.'});}
   const c=found.rows[0],isSupervisor=supervisor(req.user);
   if(c.status!=='ADR review'){await client.query('ROLLBACK');return res.status(409).json({error:'The IHADR record is available only during the IHADR stage.'});}
   if(!isSupervisor&&(req.user.role!=='officer'||String(c.assigned_to||'')!==String(req.user.id)||c.handling_office!=='IHADR'||req.user.office!=='IHADR')){await client.query('ROLLBACK');return res.status(403).json({error:'Only the assigned IHADR officer or a supervisor may update this record.'});}
   let q=await client.query('SELECT * FROM case_adr_assessments WHERE case_id=$1 FOR UPDATE',[c.id]),a=q.rows[0],reason=clean(req.body.suitability_reason,1800);
   if(!a){
    if(!isSupervisor||req.body.suitability_approved!==true||reason.length<20){await client.query('ROLLBACK');return res.status(409).json({error:'A supervisor must verify and approve this IHADR referral with written reasons.'});}
    q=await client.query("INSERT INTO case_adr_assessments(case_id,suitability_status,suitability_reason_enc,suitability_approved_by,suitability_approved_at,updated_by) VALUES($1,'approved',$2,$3,NOW(),$3) RETURNING *",[c.id,enc({reason}),req.user.id]);a=q.rows[0];
   }
   const changed=[];
   if(a.suitability_status!=='approved'){
    if(!isSupervisor||req.body.suitability_approved!==true||reason.length<20){await client.query('ROLLBACK');return res.status(409).json({error:'A supervisor must approve the IHADR referral before session records can be changed.'});}
    a.suitability_status='approved';a.suitability_reason_enc=enc({reason});a.suitability_approved_by=req.user.id;a.suitability_approved_at=new Date();changed.push('suitability_status');
   }
   if(req.body.ai_drafting_approved!==undefined){
    if(!isSupervisor||typeof req.body.ai_drafting_approved!=='boolean'){await client.query('ROLLBACK');return res.status(403).json({error:'Only a supervisor may enable AI-assisted administrative invitations.'});}
    if(req.body.ai_drafting_approved&&(c.priority!=='Low'||a.suitability_status!=='approved')){await client.query('ROLLBACK');return res.status(409).json({error:'AI invitations require approved IHADR referral and Low priority.'});}
    a.ai_drafting_approved=req.body.ai_drafting_approved;a.ai_drafting_approved_by=req.body.ai_drafting_approved?req.user.id:null;a.ai_drafting_approved_at=req.body.ai_drafting_approved?new Date():null;changed.push('ai_drafting_approved');
   }
   for(const party of ['complainant','respondent']){
    const consentKey=party+'_consent',noteKey=party+'_consent_note',stateKey=party+'_participation_status';
    if(req.body[consentKey]!==undefined){
     if(typeof req.body[consentKey]!=='boolean'){await client.query('ROLLBACK');return res.status(400).json({error:'Consent must be yes or no.'});}
     const note=clean(req.body[noteKey],1200);
     if(req.body[consentKey]&&note.length<12){await client.query('ROLLBACK');return res.status(400).json({error:'Record how and when voluntary consent was obtained.'});}
     a[consentKey]=req.body[consentKey];a[party+'_consent_note_enc']=note?enc({note}):a[party+'_consent_note_enc'];a[party+'_consent_at']=req.body[consentKey]?new Date():null;changed.push(consentKey);
    }
    if(req.body[stateKey]!==undefined){
     const state=clean(req.body[stateKey],20);
     if(!['pending','invited','accepted','declined','attended','absent'].includes(state)){await client.query('ROLLBACK');return res.status(400).json({error:'Invalid party participation status.'});}
     a[stateKey]=state;changed.push(stateKey);
    }
   }
   if(req.body.session_at!==undefined){
    const session=req.body.session_at?new Date(req.body.session_at):null;
    if(session&&Number.isNaN(session.getTime())){await client.query('ROLLBACK');return res.status(400).json({error:'Invalid IHADR session date.'});}
    a.session_at=session;changed.push('session_at');
   }
   if(req.body.agreement_status!==undefined){
    const next=clean(req.body.agreement_status,40),allowed={not_started:['scheduled','unsuccessful'],scheduled:['agreement_recorded','unsuccessful'],agreement_recorded:['compliance_pending','unsuccessful'],compliance_pending:['complied','defaulted'],complied:[],defaulted:[],unsuccessful:[]};
    if(next!==a.agreement_status&&!allowed[a.agreement_status]?.includes(next)){await client.query('ROLLBACK');return res.status(409).json({error:'Invalid IHADR step progression.'});}
    const summary=clean(req.body.agreement_summary,1800),note=clean(req.body.compliance_note,1800),due=req.body.compliance_due_at?new Date(req.body.compliance_due_at):null;
    if(due&&Number.isNaN(due.getTime())){await client.query('ROLLBACK');return res.status(400).json({error:'Invalid settlement compliance date.'});}
    if(next==='scheduled'&&(!a.complainant_consent||!a.respondent_consent||!['invited','accepted'].includes(a.complainant_participation_status)||!['invited','accepted'].includes(a.respondent_participation_status))){await client.query('ROLLBACK');return res.status(409).json({error:'Both parties must consent and be invited before the session is scheduled.'});}
    if(next==='agreement_recorded'&&(!a.session_at||a.complainant_participation_status!=='attended'||a.respondent_participation_status!=='attended'||summary.length<20)){await client.query('ROLLBACK');return res.status(409).json({error:'Record the session, both parties’ attendance and the executed agreement.'});}
    if(next==='compliance_pending'&&(!summary||!due)){await client.query('ROLLBACK');return res.status(400).json({error:'Record the compliance arrangement and the due date in the executed agreement.'});}
    if(['complied','defaulted','unsuccessful'].includes(next)&&note.length<20){await client.query('ROLLBACK');return res.status(400).json({error:'Record the verified compliance result or why IHADR did not succeed.'});}
    if(['complied','defaulted'].includes(next)&&req.body.human_confirmation!==true){await client.query('ROLLBACK');return res.status(400).json({error:'Confirm that a human officer has verified the outcome evidence.'});}
    if(next==='defaulted'&&(!a.compliance_due_at||new Date(a.compliance_due_at).getTime()>Date.now())){await client.query('ROLLBACK');return res.status(409).json({error:'A settlement default cannot be recorded before its recorded due date has passed.'});}
    if(next!==a.agreement_status){a.agreement_status=next;changed.push('agreement_status');}
    if(summary)a.agreement_summary_enc=enc({summary});
    if(due)a.compliance_due_at=due;
    if(note)a.compliance_note_enc=enc({note});
   }
   if(!changed.length&&req.body.agreement_summary===undefined&&req.body.compliance_note===undefined){await client.query('ROLLBACK');return res.status(400).json({error:'No IHADR changes supplied.'});}
   const saved=await client.query("UPDATE case_adr_assessments SET suitability_status=$2,suitability_reason_enc=$3,suitability_approved_by=$4,suitability_approved_at=$5,complainant_consent=$6,respondent_consent=$7,complainant_consent_note_enc=$8,respondent_consent_note_enc=$9,complainant_consent_at=$10,respondent_consent_at=$11,complainant_participation_status=$12,respondent_participation_status=$13,session_at=$14,agreement_status=$15,agreement_summary_enc=$16,compliance_due_at=$17,compliance_note_enc=$18,ai_drafting_approved=$19,ai_drafting_approved_by=$20,ai_drafting_approved_at=$21,updated_by=$22,updated_at=NOW() WHERE case_id=$1 RETURNING case_id,suitability_status,complainant_consent,respondent_consent,complainant_participation_status,respondent_participation_status,session_at,agreement_status,compliance_due_at,ai_drafting_approved,updated_at",
    [c.id,a.suitability_status,a.suitability_reason_enc,a.suitability_approved_by,a.suitability_approved_at,a.complainant_consent,a.respondent_consent,a.complainant_consent_note_enc,a.respondent_consent_note_enc,a.complainant_consent_at,a.respondent_consent_at,a.complainant_participation_status,a.respondent_participation_status,a.session_at,a.agreement_status,a.agreement_summary_enc,a.compliance_due_at,a.compliance_note_enc,a.ai_drafting_approved,a.ai_drafting_approved_by,a.ai_drafting_approved_at,req.user.id]);
   await client.query("INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,'IHADR record updated',$3,$4)",[c.id,req.user.id,'IHADR participation and settlement progress were updated.',JSON.stringify({visibility:'internal',changes,agreement_status:a.agreement_status,ai_drafting_approved:a.ai_drafting_approved})]);
   await client.query('INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,$2,$3,$4,$5,$6)',[req.user.id,'case.adr.update','case',String(c.id),req.ip,JSON.stringify({changes,agreement_status:a.agreement_status})]);
   await client.query('COMMIT');
   res.json({message:'IHADR record saved.',adr:saved.rows[0]});
  }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[IHADR record]',error.message);res.status(503).json({error:'IHADR record could not be saved.'});}
  finally{client.release();}
 });

 app.get('/api/staff/assignment/recommendations',auth,roles('admin','reviewer'),async(req,res)=>{
  const reference=clean(req.query.case_id,80),r=await pool.query('SELECT id,category,handling_office,status FROM cases WHERE id::text=$1 OR reference=$1',[reference]);
  if(!r.rowCount)return res.status(404).json({error:'Case not found.'});
  const handlers=await pool.query("SELECT u.id,u.full_name,u.role,u.office,u.speciality,u.max_active_cases,(SELECT COUNT(*)::int FROM cases c WHERE c.assigned_to=u.id AND c.status NOT IN ('Resolved','Closed','Withdrawn')) active_cases,(SELECT COUNT(*)::int FROM case_tasks t WHERE t.assigned_to=u.id AND t.status NOT IN ('Completed','Cancelled')) open_tasks FROM staff_users u WHERE u.active=TRUE AND u.office=$1 AND u.role IN ('officer','investigator') AND (u.role<>'investigator' OR u.office='Review & Investigations') ORDER BY u.full_name",[r.rows[0].handling_office]);
  const recs=handlers.rows.map(h=>{const cap=Math.max(1,Number(h.max_active_cases)||25),load=Math.min(100,Math.round(Number(h.active_cases)/cap*100)),taskLoad=Number(h.open_tasks),special=String(h.speciality||'').toLowerCase().includes(String(r.rows[0].category||'').toLowerCase())?10:0;return{...h,workload_percent:load,recommendation_score:Math.max(0,Math.min(100,100-load-Math.min(25,taskLoad*2)+special)),explanation:h.office+' · '+h.active_cases+' active cases / '+cap+' capacity · '+taskLoad+' open tasks'};}).sort((a,b)=>b.recommendation_score-a.recommendation_score);
  res.json({recommendations:recs,case_office:r.rows[0].handling_office,disclaimer:'Workload guidance only. The supervisor approves every assignment.'});
 });
 app.post('/api/staff/cases/:id/assign',auth,roles('admin','reviewer'),async(req,res)=>{
  if(req.body?.confirm!==true)return res.status(400).json({error:'Supervisor confirmation is required.'});
  const client=await pool.connect();let target=null,caseRow=null;
  try{
   await client.query('BEGIN');
   const found=await client.query('SELECT * FROM cases WHERE id::text=$1 OR reference=$1 FOR UPDATE',[req.params.id]);
   if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Case not found.'});}
   caseRow=found.rows[0];
   if(['Closed','Withdrawn'].includes(caseRow.status)||(caseRow.status==='Resolved'&&caseRow.handling_office!=='Commission')){await client.query('ROLLBACK');return res.status(409).json({error:'Only a Resolved file awaiting Commission closure review may receive a final Commission assignment; closed or withdrawn files cannot be reassigned.'});}
   const user=await client.query("SELECT id,full_name,email,office FROM staff_users WHERE id=$1 AND active=TRUE AND office=$2 AND role IN ('officer','investigator') AND (role<>'investigator' OR office='Review & Investigations') FOR SHARE",[clean(req.body.assigned_to,50),caseRow.handling_office]);
   if(!user.rowCount){await client.query('ROLLBACK');return res.status(400).json({error:'Choose an active handler in the complaint’s current division.'});}
   target=user.rows[0];
   if(String(target.id)!==String(caseRow.assigned_to||'')){
    if(caseRow.assigned_to)await client.query("UPDATE notifications SET status='cancelled',next_attempt_at=NULL,updated_at=NOW() WHERE case_id=$1 AND recipient=(SELECT email FROM staff_users WHERE id=$2) AND status IN ('queued','failed') AND (subject LIKE 'Task due soon — %' OR subject LIKE 'Overdue task — %')",[caseRow.id,caseRow.assigned_to]);
    await client.query("UPDATE case_tasks SET assigned_to=$1,reminder_sent_at=NULL,overdue_notice_sent_at=NULL,updated_at=NOW() WHERE case_id=$2 AND status NOT IN ('Completed','Cancelled')",[target.id,caseRow.id]);
   }
   await client.query('UPDATE cases SET assigned_to=$1,updated_at=NOW() WHERE id=$2',[target.id,caseRow.id]);
   const pendingHandoff=await client.query("SELECT id,status FROM case_handoffs WHERE case_id=$1 AND to_office=$2 AND status='awaiting_assignment' ORDER BY created_at DESC LIMIT 1 FOR UPDATE",[caseRow.id,caseRow.handling_office]);
   let handoffId=null;
   if(pendingHandoff.rowCount){
    handoffId=pendingHandoff.rows[0].id;
    await client.query("UPDATE case_handoffs SET to_staff_id=$2,status='awaiting_acceptance',updated_at=NOW() WHERE id=$1",[handoffId,target.id]);
    await client.query("INSERT INTO case_handoff_events(handoff_id,case_id,actor_id,event_type,from_status,to_status,metadata) VALUES($1,$2,$3,'assigned','awaiting_assignment','awaiting_acceptance',$4)",[handoffId,caseRow.id,req.user.id,JSON.stringify({to_staff_id:target.id})]);
   }else if(String(target.id)!==String(caseRow.assigned_to||'')){
    const manifest={reference:caseRow.reference,from_office:caseRow.handling_office,to_office:caseRow.handling_office,from_staff_id:caseRow.assigned_to||null,to_staff_id:target.id,reason:'Supervisor assignment/reassignment',created_at:new Date().toISOString()};
    const createdHandoff=await client.query("INSERT INTO case_handoffs(case_id,from_office,to_office,from_staff_id,to_staff_id,initiated_by,status,manifest) VALUES($1,$2,$2,$3,$4,$5,'awaiting_acceptance',$6) RETURNING id",[caseRow.id,caseRow.handling_office,caseRow.assigned_to||null,target.id,req.user.id,JSON.stringify(manifest)]);
    handoffId=createdHandoff.rows[0].id;
    await client.query("INSERT INTO case_handoff_events(handoff_id,case_id,actor_id,event_type,to_status,metadata) VALUES($1,$2,$3,'assigned','awaiting_acceptance',$4)",[handoffId,caseRow.id,req.user.id,JSON.stringify({to_staff_id:target.id})]);
   }
   await client.query("INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,'Case assigned',$3,$4)",[caseRow.id,req.user.id,'Case assigned to '+target.full_name+'. The receiving officer must acknowledge the handover before starting work.',JSON.stringify({from:caseRow.assigned_to||null,to:target.id,office:caseRow.handling_office,handoff_id:handoffId})]);
   await client.query('INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,$2,$3,$4,$5,$6)',[req.user.id,'case.assign','case',String(caseRow.id),req.ip,JSON.stringify({from:caseRow.assigned_to||null,to:target.id,office:caseRow.handling_office})]);
   await client.query('COMMIT');
  }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[case assign]',error.message);return res.status(503).json({error:'Case assignment could not be saved.'});}
  finally{client.release();}
  let mail={sent:false,queued:false};
  try{mail=await sendCaseEmail(caseRow.id,target.email,'Case assigned — '+caseRow.reference,'A complaint has been assigned to you. Sign in to the staff workspace to review the case and tasks.');}catch(error){console.error('[case assign email]',error.message);}
  res.json({assigned_to:target,email:mail});
 });

 app.get('/api/staff/tasks',auth,async(req,res)=>{
  if(!['admin','reviewer','officer','investigator'].includes(req.user.role))return res.status(403).json({error:'Your account cannot access the task workspace.'});
  const values=[],where=[];
  if(req.query.status){values.push(clean(req.query.status,40));where.push('t.status=$'+values.length);}
  if(req.query.case_id){values.push(clean(req.query.case_id,80));where.push('(c.id::text=$'+values.length+' OR c.reference=$'+values.length+')');}
  if(req.query.overdue==='true')where.push("t.due_at<NOW() AND t.status NOT IN ('Completed','Cancelled')");
  if(!supervisor(req.user)){values.push(req.user.id);where.push('c.assigned_to=
  const rows=await pool.query(
   "SELECT t.*,c.reference,c.status case_status,u.full_name assigned_name,v.full_name verified_by_name,d.filename deliverable_filename,COALESCE((SELECT json_agg(json_build_object('event_type',e.event_type,'from_status',e.from_status,'to_status',e.to_status,'created_at',e.created_at,'actor_name',actor.full_name,'details_enc',e.details_enc) ORDER BY e.created_at,e.id) FROM case_task_events e LEFT JOIN staff_users actor ON actor.id=e.actor_id WHERE e.task_id=t.id),'[]'::json) event_history FROM case_tasks t JOIN cases c ON c.id=t.case_id LEFT JOIN staff_users u ON u.id=t.assigned_to LEFT JOIN staff_users v ON v.id=t.verified_by LEFT JOIN case_documents d ON d.id=t.deliverable_document_id "+
   (where.length?'WHERE '+where.join(' AND '):'')+
   " ORDER BY CASE WHEN t.due_at<NOW() AND t.status NOT IN ('Completed','Cancelled') THEN 0 ELSE 1 END,t.due_at NULLS LAST,t.created_at DESC LIMIT 150",values
  );
  const tasks=rows.rows.map(({completion_note_enc,verification_note_enc,event_history,...t})=>({
   ...t,
   completion_note:(()=>{try{return completion_note_enc?dec(completion_note_enc)?.details||'':'';}catch{return '';}})(),
   verification_note:(()=>{try{return verification_note_enc?dec(verification_note_enc)?.details||'':'';}catch{return '';}})(),
   event_history:(Array.isArray(event_history)?event_history:[]).map(({details_enc,...e})=>({...e,details:(()=>{try{return details_enc?dec(details_enc)?.details||'':'';}catch{return '';}})()}))
  }));
  res.setHeader('Cache-Control','no-store, private');res.json({tasks});
 });
  app.post('/api/staff/tasks',auth,async(req,res)=>{
  const caseRef=clean(req.body?.case_id,80),title=clean(req.body?.title,180),description=clean(req.body?.description,1500),priority=['Low','Normal','High','Urgent'].includes(req.body?.priority)?req.body.priority:'Normal',due=req.body?.due_at||null,supervisorUser=supervisor(req.user);
  if(title.length<4||!caseRef)return res.status(400).json({error:'A complaint reference and task title are required.'});
  if(due&&Number.isNaN(Date.parse(due)))return res.status(400).json({error:'Enter a valid task due date.'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const found=await client.query('SELECT id,status,assigned_to,handling_office FROM cases WHERE id::text=$1 OR reference=$1 FOR UPDATE',[caseRef]);
   if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Case not found.'});}
   const row=found.rows[0];
   if(CLOSED.includes(row.status)){await client.query('ROLLBACK');return res.status(409).json({error:'Tasks cannot be added to a concluded complaint.'});}
   if(!supervisorUser&&(String(row.assigned_to||'')!==String(req.user.id)||String(row.handling_office||'')!==String(req.user.office||''))){await client.query('ROLLBACK');return res.status(403).json({error:'Only the current case handler can add work to this complaint.'});}
   const assigned=supervisorUser?row.assigned_to:req.user.id;
   const created=await client.query("INSERT INTO case_tasks(case_id,title,description,task_type,stage,status,priority,assigned_to,created_by,due_at) VALUES($1,$2,$3,'review',$4,'Open',$5,$6,$7,$8) RETURNING *",[row.id,title,description,stageFor(row.status),priority,assigned,req.user.id,due]);
   await client.query("INSERT INTO case_task_events(task_id,case_id,actor_id,event_type,to_status,details_enc) VALUES($1,$2,$3,'created','Open',$4)",[created.rows[0].id,row.id,req.user.id,enc({details:'Task created for the current workflow stage.'})]);
   await client.query('INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,$3,$4,$5)',[row.id,req.user.id,'Task created','Task "'+title+'" was created for the current workflow stage.',JSON.stringify({visibility:'internal',task_id:created.rows[0].id})]);
   await client.query('INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,$2,$3,$4,$5,$6)',[req.user.id,'task.create','case_task',String(created.rows[0].id),req.ip,JSON.stringify({case_id:row.id,assigned_to:assigned})]);
   await client.query('COMMIT');
   res.status(201).json({task:created.rows[0]});
  }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[task create]',error.message);res.status(503).json({error:'Task could not be created.'});}
  finally{client.release();}
 });
 app.patch('/api/staff/tasks/:id',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const found=await client.query('SELECT t.*,c.assigned_to case_assigned_to,c.status case_status,c.handling_office case_office FROM case_tasks t JOIN cases c ON c.id=t.case_id WHERE t.id=$1 FOR UPDATE OF t,c',[req.params.id]);
   if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Task not found.'});}
   const task=found.rows[0],supervisorUser=supervisor(req.user);
   if(CLOSED.includes(task.case_status)&&!['Completed','Cancelled'].includes(req.body.status)){await client.query('ROLLBACK');return res.status(409).json({error:'A concluded case allows only completion or cancellation of existing tasks.'});}
   if(!supervisorUser&&(String(task.case_assigned_to||'')!==String(req.user.id)||String(task.case_office||'')!==String(req.user.office||'')||(task.assigned_to&&String(task.assigned_to)!==String(req.user.id)))){await client.query('ROLLBACK');return res.status(403).json({error:'This task is outside your assigned case or division.'});}
   const status=clean(req.body.status,40),note=clean(req.body.note,3000),reference=clean(req.body.completion_reference,240),documentId=clean(req.body.deliverable_document_id,80)||null;
   const allowed=['Open','In progress','Blocked','Submitted for review','Completed','Cancelled'];
   if(!allowed.includes(status)){await client.query('ROLLBACK');return res.status(400).json({error:'Select a valid task status.'});}
   if(['Completed','Cancelled'].includes(status)&&!supervisorUser){await client.query('ROLLBACK');return res.status(403).json({error:'Only a supervisor may accept or cancel a task. Submit work for review instead.'});}
   if(status==='Submitted for review'&&!supervisorUser&&note.length<20){await client.query('ROLLBACK');return res.status(400).json({error:'Record at least twenty characters describing the work completed before submitting it for review.'});}
   if(status==='Blocked'&&note.length<12){await client.query('ROLLBACK');return res.status(400).json({error:'Explain what is blocking the task or what correction is required.'});}
   if(status==='Cancelled'&&note.length<15){await client.query('ROLLBACK');return res.status(400).json({error:'Record why this task is being cancelled.'});}
   if(status==='Completed'){
    if(task.status!=='Submitted for review'){await client.query('ROLLBACK');return res.status(409).json({error:'A supervisor can complete a task only after the assigned officer submits it for review.'});}
    if(note.length<20){await client.query('ROLLBACK');return res.status(400).json({error:'Record the supervisory verification and acceptance basis.'});}
   }
   if(documentId){
    const doc=await client.query('SELECT id FROM case_documents WHERE id=$1 AND case_id=$2',[documentId,task.case_id]);
    if(!doc.rowCount){await client.query('ROLLBACK');return res.status(400).json({error:'A task deliverable must belong to the same complaint file.'});}
   }
   if(status==='Submitted for review'&&task.status==='Completed'){await client.query('ROLLBACK');return res.status(409).json({error:'A verified task cannot be resubmitted without supervisor reopening.'});}
   const saved=await client.query(
    "UPDATE case_tasks SET status=$2,completion_note_enc=CASE WHEN $2='Submitted for review' AND $3<>'' THEN $4 ELSE completion_note_enc END,completion_reference=COALESCE(NULLIF($5,''),completion_reference),deliverable_document_id=COALESCE($6::uuid,deliverable_document_id),submitted_by=CASE WHEN $2='Submitted for review' THEN $7 ELSE submitted_by END,submitted_at=CASE WHEN $2='Submitted for review' THEN NOW() ELSE submitted_at END,verified_by=CASE WHEN $2 IN ('Completed','Blocked','Cancelled') AND $8 THEN $7 ELSE verified_by END,verified_at=CASE WHEN $2='Completed' AND $8 THEN NOW() ELSE verified_at END,verification_note_enc=CASE WHEN $2 IN ('Completed','Blocked','Cancelled') AND $8 AND $3<>'' THEN $4 ELSE verification_note_enc END,completed_at=CASE WHEN $2='Completed' AND $8 THEN NOW() ELSE NULL END,updated_at=NOW() WHERE id=$1 RETURNING *",
    [task.id,status,note,note?enc({details:note}):null,reference,documentId,req.user.id,supervisorUser]
   );
   await client.query('INSERT INTO case_task_events(task_id,case_id,actor_id,event_type,from_status,to_status,details_enc,deliverable_document_id,completion_reference) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[task.id,task.case_id,req.user.id,status.toLowerCase().replaceAll(' ','_'),task.status,status,note?enc({details:note}):null,documentId,reference||null]);
   await client.query('INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,$3,$4,$5)',[task.case_id,req.user.id,'Task '+status.toLowerCase(),'Task "'+task.title+'" moved from '+task.status+' to '+status+'. '+(note||''),JSON.stringify({visibility:'internal',task_id:task.id,from_status:task.status,to_status:status,deliverable_document_id:documentId,completion_reference:reference||null})]);
   await client.query('INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,$2,$3,$4,$5,$6)',[req.user.id,'task.'+status.toLowerCase().replaceAll(' ','_'),'case_task',String(task.id),req.ip,JSON.stringify({case_id:task.case_id,from:task.status,to:status,deliverable_document_id:documentId,completion_reference:reference||null})]);
   await client.query('COMMIT');
   const {completion_note_enc,verification_note_enc,...safeTask}=saved.rows[0];
   res.json({task:{...safeTask,completion_note:note||''}});
  }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[task update]',error.message);res.status(503).json({error:'Task update could not be saved.'});}
  finally{client.release();}
 });
  return {ALLOWED,permitted,officeFor};
};
+values.length);values.push(req.user.office);where.push('c.handling_office=
  const rows=await pool.query(
   "SELECT t.*,c.reference,c.status case_status,u.full_name assigned_name,v.full_name verified_by_name,d.filename deliverable_filename,COALESCE((SELECT json_agg(json_build_object('event_type',e.event_type,'from_status',e.from_status,'to_status',e.to_status,'created_at',e.created_at,'actor_name',actor.full_name,'details_enc',e.details_enc) ORDER BY e.created_at,e.id) FROM case_task_events e LEFT JOIN staff_users actor ON actor.id=e.actor_id WHERE e.task_id=t.id),'[]'::json) event_history FROM case_tasks t JOIN cases c ON c.id=t.case_id LEFT JOIN staff_users u ON u.id=t.assigned_to LEFT JOIN staff_users v ON v.id=t.verified_by LEFT JOIN case_documents d ON d.id=t.deliverable_document_id "+
   (where.length?'WHERE '+where.join(' AND '):'')+
   " ORDER BY CASE WHEN t.due_at<NOW() AND t.status NOT IN ('Completed','Cancelled') THEN 0 ELSE 1 END,t.due_at NULLS LAST,t.created_at DESC LIMIT 150",values
  );
  const tasks=rows.rows.map(({completion_note_enc,verification_note_enc,event_history,...t})=>({
   ...t,
   completion_note:(()=>{try{return completion_note_enc?dec(completion_note_enc)?.details||'':'';}catch{return '';}})(),
   verification_note:(()=>{try{return verification_note_enc?dec(verification_note_enc)?.details||'':'';}catch{return '';}})(),
   event_history:(Array.isArray(event_history)?event_history:[]).map(({details_enc,...e})=>({...e,details:(()=>{try{return details_enc?dec(details_enc)?.details||'':'';}catch{return '';}})()}))
  }));
  res.setHeader('Cache-Control','no-store, private');res.json({tasks});
 });
  app.post('/api/staff/tasks',auth,async(req,res)=>{
  const caseRef=clean(req.body?.case_id,80),title=clean(req.body?.title,180),description=clean(req.body?.description,1500),priority=['Low','Normal','High','Urgent'].includes(req.body?.priority)?req.body.priority:'Normal',due=req.body?.due_at||null,supervisorUser=supervisor(req.user);
  if(title.length<4||!caseRef)return res.status(400).json({error:'A complaint reference and task title are required.'});
  if(due&&Number.isNaN(Date.parse(due)))return res.status(400).json({error:'Enter a valid task due date.'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const found=await client.query('SELECT id,status,assigned_to,handling_office FROM cases WHERE id::text=$1 OR reference=$1 FOR UPDATE',[caseRef]);
   if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Case not found.'});}
   const row=found.rows[0];
   if(CLOSED.includes(row.status)){await client.query('ROLLBACK');return res.status(409).json({error:'Tasks cannot be added to a concluded complaint.'});}
   if(!supervisorUser&&(String(row.assigned_to||'')!==String(req.user.id)||String(row.handling_office||'')!==String(req.user.office||''))){await client.query('ROLLBACK');return res.status(403).json({error:'Only the current case handler can add work to this complaint.'});}
   const assigned=supervisorUser?row.assigned_to:req.user.id;
   const created=await client.query("INSERT INTO case_tasks(case_id,title,description,task_type,stage,status,priority,assigned_to,created_by,due_at) VALUES($1,$2,$3,'review',$4,'Open',$5,$6,$7,$8) RETURNING *",[row.id,title,description,stageFor(row.status),priority,assigned,req.user.id,due]);
   await client.query("INSERT INTO case_task_events(task_id,case_id,actor_id,event_type,to_status,details_enc) VALUES($1,$2,$3,'created','Open',$4)",[created.rows[0].id,row.id,req.user.id,enc({details:'Task created for the current workflow stage.'})]);
   await client.query('INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,$3,$4,$5)',[row.id,req.user.id,'Task created','Task "'+title+'" was created for the current workflow stage.',JSON.stringify({visibility:'internal',task_id:created.rows[0].id})]);
   await client.query('INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,$2,$3,$4,$5,$6)',[req.user.id,'task.create','case_task',String(created.rows[0].id),req.ip,JSON.stringify({case_id:row.id,assigned_to:assigned})]);
   await client.query('COMMIT');
   res.status(201).json({task:created.rows[0]});
  }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[task create]',error.message);res.status(503).json({error:'Task could not be created.'});}
  finally{client.release();}
 });
 app.patch('/api/staff/tasks/:id',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const found=await client.query('SELECT t.*,c.assigned_to case_assigned_to,c.status case_status,c.handling_office case_office FROM case_tasks t JOIN cases c ON c.id=t.case_id WHERE t.id=$1 FOR UPDATE OF t,c',[req.params.id]);
   if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Task not found.'});}
   const task=found.rows[0],supervisorUser=supervisor(req.user);
   if(CLOSED.includes(task.case_status)&&!['Completed','Cancelled'].includes(req.body.status)){await client.query('ROLLBACK');return res.status(409).json({error:'A concluded case allows only completion or cancellation of existing tasks.'});}
   if(!supervisorUser&&(String(task.case_assigned_to||'')!==String(req.user.id)||String(task.case_office||'')!==String(req.user.office||'')||(task.assigned_to&&String(task.assigned_to)!==String(req.user.id)))){await client.query('ROLLBACK');return res.status(403).json({error:'This task is outside your assigned case or division.'});}
   const status=clean(req.body.status,40),note=clean(req.body.note,3000),reference=clean(req.body.completion_reference,240),documentId=clean(req.body.deliverable_document_id,80)||null;
   const allowed=['Open','In progress','Blocked','Submitted for review','Completed','Cancelled'];
   if(!allowed.includes(status)){await client.query('ROLLBACK');return res.status(400).json({error:'Select a valid task status.'});}
   if(['Completed','Cancelled'].includes(status)&&!supervisorUser){await client.query('ROLLBACK');return res.status(403).json({error:'Only a supervisor may accept or cancel a task. Submit work for review instead.'});}
   if(status==='Submitted for review'&&!supervisorUser&&note.length<20){await client.query('ROLLBACK');return res.status(400).json({error:'Record at least twenty characters describing the work completed before submitting it for review.'});}
   if(status==='Blocked'&&note.length<12){await client.query('ROLLBACK');return res.status(400).json({error:'Explain what is blocking the task or what correction is required.'});}
   if(status==='Cancelled'&&note.length<15){await client.query('ROLLBACK');return res.status(400).json({error:'Record why this task is being cancelled.'});}
   if(status==='Completed'){
    if(task.status!=='Submitted for review'){await client.query('ROLLBACK');return res.status(409).json({error:'A supervisor can complete a task only after the assigned officer submits it for review.'});}
    if(note.length<20){await client.query('ROLLBACK');return res.status(400).json({error:'Record the supervisory verification and acceptance basis.'});}
   }
   if(documentId){
    const doc=await client.query('SELECT id FROM case_documents WHERE id=$1 AND case_id=$2',[documentId,task.case_id]);
    if(!doc.rowCount){await client.query('ROLLBACK');return res.status(400).json({error:'A task deliverable must belong to the same complaint file.'});}
   }
   if(status==='Submitted for review'&&task.status==='Completed'){await client.query('ROLLBACK');return res.status(409).json({error:'A verified task cannot be resubmitted without supervisor reopening.'});}
   const saved=await client.query(
    "UPDATE case_tasks SET status=$2,completion_note_enc=CASE WHEN $2='Submitted for review' AND $3<>'' THEN $4 ELSE completion_note_enc END,completion_reference=COALESCE(NULLIF($5,''),completion_reference),deliverable_document_id=COALESCE($6::uuid,deliverable_document_id),submitted_by=CASE WHEN $2='Submitted for review' THEN $7 ELSE submitted_by END,submitted_at=CASE WHEN $2='Submitted for review' THEN NOW() ELSE submitted_at END,verified_by=CASE WHEN $2 IN ('Completed','Blocked','Cancelled') AND $8 THEN $7 ELSE verified_by END,verified_at=CASE WHEN $2='Completed' AND $8 THEN NOW() ELSE verified_at END,verification_note_enc=CASE WHEN $2 IN ('Completed','Blocked','Cancelled') AND $8 AND $3<>'' THEN $4 ELSE verification_note_enc END,completed_at=CASE WHEN $2='Completed' AND $8 THEN NOW() ELSE NULL END,updated_at=NOW() WHERE id=$1 RETURNING *",
    [task.id,status,note,note?enc({details:note}):null,reference,documentId,req.user.id,supervisorUser]
   );
   await client.query('INSERT INTO case_task_events(task_id,case_id,actor_id,event_type,from_status,to_status,details_enc,deliverable_document_id,completion_reference) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[task.id,task.case_id,req.user.id,status.toLowerCase().replaceAll(' ','_'),task.status,status,note?enc({details:note}):null,documentId,reference||null]);
   await client.query('INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,$3,$4,$5)',[task.case_id,req.user.id,'Task '+status.toLowerCase(),'Task "'+task.title+'" moved from '+task.status+' to '+status+'. '+(note||''),JSON.stringify({visibility:'internal',task_id:task.id,from_status:task.status,to_status:status,deliverable_document_id:documentId,completion_reference:reference||null})]);
   await client.query('INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,$2,$3,$4,$5,$6)',[req.user.id,'task.'+status.toLowerCase().replaceAll(' ','_'),'case_task',String(task.id),req.ip,JSON.stringify({case_id:task.case_id,from:task.status,to:status,deliverable_document_id:documentId,completion_reference:reference||null})]);
   await client.query('COMMIT');
   const {completion_note_enc,verification_note_enc,...safeTask}=saved.rows[0];
   res.json({task:{...safeTask,completion_note:note||''}});
  }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[task update]',error.message);res.status(503).json({error:'Task update could not be saved.'});}
  finally{client.release();}
 });
  return {ALLOWED,permitted,officeFor};
};
+values.length);values.push(req.user.id);where.push('(t.assigned_to=
  const rows=await pool.query(
   "SELECT t.*,c.reference,c.status case_status,u.full_name assigned_name,v.full_name verified_by_name,d.filename deliverable_filename,COALESCE((SELECT json_agg(json_build_object('event_type',e.event_type,'from_status',e.from_status,'to_status',e.to_status,'created_at',e.created_at,'actor_name',actor.full_name,'details_enc',e.details_enc) ORDER BY e.created_at,e.id) FROM case_task_events e LEFT JOIN staff_users actor ON actor.id=e.actor_id WHERE e.task_id=t.id),'[]'::json) event_history FROM case_tasks t JOIN cases c ON c.id=t.case_id LEFT JOIN staff_users u ON u.id=t.assigned_to LEFT JOIN staff_users v ON v.id=t.verified_by LEFT JOIN case_documents d ON d.id=t.deliverable_document_id "+
   (where.length?'WHERE '+where.join(' AND '):'')+
   " ORDER BY CASE WHEN t.due_at<NOW() AND t.status NOT IN ('Completed','Cancelled') THEN 0 ELSE 1 END,t.due_at NULLS LAST,t.created_at DESC LIMIT 150",values
  );
  const tasks=rows.rows.map(({completion_note_enc,verification_note_enc,event_history,...t})=>({
   ...t,
   completion_note:(()=>{try{return completion_note_enc?dec(completion_note_enc)?.details||'':'';}catch{return '';}})(),
   verification_note:(()=>{try{return verification_note_enc?dec(verification_note_enc)?.details||'':'';}catch{return '';}})(),
   event_history:(Array.isArray(event_history)?event_history:[]).map(({details_enc,...e})=>({...e,details:(()=>{try{return details_enc?dec(details_enc)?.details||'':'';}catch{return '';}})()}))
  }));
  res.setHeader('Cache-Control','no-store, private');res.json({tasks});
 });
  app.post('/api/staff/tasks',auth,async(req,res)=>{
  const caseRef=clean(req.body?.case_id,80),title=clean(req.body?.title,180),description=clean(req.body?.description,1500),priority=['Low','Normal','High','Urgent'].includes(req.body?.priority)?req.body.priority:'Normal',due=req.body?.due_at||null,supervisorUser=supervisor(req.user);
  if(title.length<4||!caseRef)return res.status(400).json({error:'A complaint reference and task title are required.'});
  if(due&&Number.isNaN(Date.parse(due)))return res.status(400).json({error:'Enter a valid task due date.'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const found=await client.query('SELECT id,status,assigned_to,handling_office FROM cases WHERE id::text=$1 OR reference=$1 FOR UPDATE',[caseRef]);
   if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Case not found.'});}
   const row=found.rows[0];
   if(CLOSED.includes(row.status)){await client.query('ROLLBACK');return res.status(409).json({error:'Tasks cannot be added to a concluded complaint.'});}
   if(!supervisorUser&&(String(row.assigned_to||'')!==String(req.user.id)||String(row.handling_office||'')!==String(req.user.office||''))){await client.query('ROLLBACK');return res.status(403).json({error:'Only the current case handler can add work to this complaint.'});}
   const assigned=supervisorUser?row.assigned_to:req.user.id;
   const created=await client.query("INSERT INTO case_tasks(case_id,title,description,task_type,stage,status,priority,assigned_to,created_by,due_at) VALUES($1,$2,$3,'review',$4,'Open',$5,$6,$7,$8) RETURNING *",[row.id,title,description,stageFor(row.status),priority,assigned,req.user.id,due]);
   await client.query("INSERT INTO case_task_events(task_id,case_id,actor_id,event_type,to_status,details_enc) VALUES($1,$2,$3,'created','Open',$4)",[created.rows[0].id,row.id,req.user.id,enc({details:'Task created for the current workflow stage.'})]);
   await client.query('INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,$3,$4,$5)',[row.id,req.user.id,'Task created','Task "'+title+'" was created for the current workflow stage.',JSON.stringify({visibility:'internal',task_id:created.rows[0].id})]);
   await client.query('INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,$2,$3,$4,$5,$6)',[req.user.id,'task.create','case_task',String(created.rows[0].id),req.ip,JSON.stringify({case_id:row.id,assigned_to:assigned})]);
   await client.query('COMMIT');
   res.status(201).json({task:created.rows[0]});
  }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[task create]',error.message);res.status(503).json({error:'Task could not be created.'});}
  finally{client.release();}
 });
 app.patch('/api/staff/tasks/:id',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const found=await client.query('SELECT t.*,c.assigned_to case_assigned_to,c.status case_status,c.handling_office case_office FROM case_tasks t JOIN cases c ON c.id=t.case_id WHERE t.id=$1 FOR UPDATE OF t,c',[req.params.id]);
   if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Task not found.'});}
   const task=found.rows[0],supervisorUser=supervisor(req.user);
   if(CLOSED.includes(task.case_status)&&!['Completed','Cancelled'].includes(req.body.status)){await client.query('ROLLBACK');return res.status(409).json({error:'A concluded case allows only completion or cancellation of existing tasks.'});}
   if(!supervisorUser&&(String(task.case_assigned_to||'')!==String(req.user.id)||String(task.case_office||'')!==String(req.user.office||'')||(task.assigned_to&&String(task.assigned_to)!==String(req.user.id)))){await client.query('ROLLBACK');return res.status(403).json({error:'This task is outside your assigned case or division.'});}
   const status=clean(req.body.status,40),note=clean(req.body.note,3000),reference=clean(req.body.completion_reference,240),documentId=clean(req.body.deliverable_document_id,80)||null;
   const allowed=['Open','In progress','Blocked','Submitted for review','Completed','Cancelled'];
   if(!allowed.includes(status)){await client.query('ROLLBACK');return res.status(400).json({error:'Select a valid task status.'});}
   if(['Completed','Cancelled'].includes(status)&&!supervisorUser){await client.query('ROLLBACK');return res.status(403).json({error:'Only a supervisor may accept or cancel a task. Submit work for review instead.'});}
   if(status==='Submitted for review'&&!supervisorUser&&note.length<20){await client.query('ROLLBACK');return res.status(400).json({error:'Record at least twenty characters describing the work completed before submitting it for review.'});}
   if(status==='Blocked'&&note.length<12){await client.query('ROLLBACK');return res.status(400).json({error:'Explain what is blocking the task or what correction is required.'});}
   if(status==='Cancelled'&&note.length<15){await client.query('ROLLBACK');return res.status(400).json({error:'Record why this task is being cancelled.'});}
   if(status==='Completed'){
    if(task.status!=='Submitted for review'){await client.query('ROLLBACK');return res.status(409).json({error:'A supervisor can complete a task only after the assigned officer submits it for review.'});}
    if(note.length<20){await client.query('ROLLBACK');return res.status(400).json({error:'Record the supervisory verification and acceptance basis.'});}
   }
   if(documentId){
    const doc=await client.query('SELECT id FROM case_documents WHERE id=$1 AND case_id=$2',[documentId,task.case_id]);
    if(!doc.rowCount){await client.query('ROLLBACK');return res.status(400).json({error:'A task deliverable must belong to the same complaint file.'});}
   }
   if(status==='Submitted for review'&&task.status==='Completed'){await client.query('ROLLBACK');return res.status(409).json({error:'A verified task cannot be resubmitted without supervisor reopening.'});}
   const saved=await client.query(
    "UPDATE case_tasks SET status=$2,completion_note_enc=CASE WHEN $2='Submitted for review' AND $3<>'' THEN $4 ELSE completion_note_enc END,completion_reference=COALESCE(NULLIF($5,''),completion_reference),deliverable_document_id=COALESCE($6::uuid,deliverable_document_id),submitted_by=CASE WHEN $2='Submitted for review' THEN $7 ELSE submitted_by END,submitted_at=CASE WHEN $2='Submitted for review' THEN NOW() ELSE submitted_at END,verified_by=CASE WHEN $2 IN ('Completed','Blocked','Cancelled') AND $8 THEN $7 ELSE verified_by END,verified_at=CASE WHEN $2='Completed' AND $8 THEN NOW() ELSE verified_at END,verification_note_enc=CASE WHEN $2 IN ('Completed','Blocked','Cancelled') AND $8 AND $3<>'' THEN $4 ELSE verification_note_enc END,completed_at=CASE WHEN $2='Completed' AND $8 THEN NOW() ELSE NULL END,updated_at=NOW() WHERE id=$1 RETURNING *",
    [task.id,status,note,note?enc({details:note}):null,reference,documentId,req.user.id,supervisorUser]
   );
   await client.query('INSERT INTO case_task_events(task_id,case_id,actor_id,event_type,from_status,to_status,details_enc,deliverable_document_id,completion_reference) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[task.id,task.case_id,req.user.id,status.toLowerCase().replaceAll(' ','_'),task.status,status,note?enc({details:note}):null,documentId,reference||null]);
   await client.query('INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,$3,$4,$5)',[task.case_id,req.user.id,'Task '+status.toLowerCase(),'Task "'+task.title+'" moved from '+task.status+' to '+status+'. '+(note||''),JSON.stringify({visibility:'internal',task_id:task.id,from_status:task.status,to_status:status,deliverable_document_id:documentId,completion_reference:reference||null})]);
   await client.query('INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,$2,$3,$4,$5,$6)',[req.user.id,'task.'+status.toLowerCase().replaceAll(' ','_'),'case_task',String(task.id),req.ip,JSON.stringify({case_id:task.case_id,from:task.status,to:status,deliverable_document_id:documentId,completion_reference:reference||null})]);
   await client.query('COMMIT');
   const {completion_note_enc,verification_note_enc,...safeTask}=saved.rows[0];
   res.json({task:{...safeTask,completion_note:note||''}});
  }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[task update]',error.message);res.status(503).json({error:'Task update could not be saved.'});}
  finally{client.release();}
 });
  return {ALLOWED,permitted,officeFor};
};
+values.length+' OR t.assigned_to IS NULL)');}
  const rows=await pool.query(
   "SELECT t.*,c.reference,c.status case_status,u.full_name assigned_name,v.full_name verified_by_name,d.filename deliverable_filename,COALESCE((SELECT json_agg(json_build_object('event_type',e.event_type,'from_status',e.from_status,'to_status',e.to_status,'created_at',e.created_at,'actor_name',actor.full_name,'details_enc',e.details_enc) ORDER BY e.created_at,e.id) FROM case_task_events e LEFT JOIN staff_users actor ON actor.id=e.actor_id WHERE e.task_id=t.id),'[]'::json) event_history FROM case_tasks t JOIN cases c ON c.id=t.case_id LEFT JOIN staff_users u ON u.id=t.assigned_to LEFT JOIN staff_users v ON v.id=t.verified_by LEFT JOIN case_documents d ON d.id=t.deliverable_document_id "+
   (where.length?'WHERE '+where.join(' AND '):'')+
   " ORDER BY CASE WHEN t.due_at<NOW() AND t.status NOT IN ('Completed','Cancelled') THEN 0 ELSE 1 END,t.due_at NULLS LAST,t.created_at DESC LIMIT 150",values
  );
  const tasks=rows.rows.map(({completion_note_enc,verification_note_enc,event_history,...t})=>({
   ...t,
   completion_note:(()=>{try{return completion_note_enc?dec(completion_note_enc)?.details||'':'';}catch{return '';}})(),
   verification_note:(()=>{try{return verification_note_enc?dec(verification_note_enc)?.details||'':'';}catch{return '';}})(),
   event_history:(Array.isArray(event_history)?event_history:[]).map(({details_enc,...e})=>({...e,details:(()=>{try{return details_enc?dec(details_enc)?.details||'':'';}catch{return '';}})()}))
  }));
  res.setHeader('Cache-Control','no-store, private');res.json({tasks});
 });
  app.post('/api/staff/tasks',auth,async(req,res)=>{
  const caseRef=clean(req.body?.case_id,80),title=clean(req.body?.title,180),description=clean(req.body?.description,1500),priority=['Low','Normal','High','Urgent'].includes(req.body?.priority)?req.body.priority:'Normal',due=req.body?.due_at||null,supervisorUser=supervisor(req.user);
  if(title.length<4||!caseRef)return res.status(400).json({error:'A complaint reference and task title are required.'});
  if(due&&Number.isNaN(Date.parse(due)))return res.status(400).json({error:'Enter a valid task due date.'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const found=await client.query('SELECT id,status,assigned_to,handling_office FROM cases WHERE id::text=$1 OR reference=$1 FOR UPDATE',[caseRef]);
   if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Case not found.'});}
   const row=found.rows[0];
   if(CLOSED.includes(row.status)){await client.query('ROLLBACK');return res.status(409).json({error:'Tasks cannot be added to a concluded complaint.'});}
   if(!supervisorUser&&(String(row.assigned_to||'')!==String(req.user.id)||String(row.handling_office||'')!==String(req.user.office||''))){await client.query('ROLLBACK');return res.status(403).json({error:'Only the current case handler can add work to this complaint.'});}
   const assigned=supervisorUser?row.assigned_to:req.user.id;
   const created=await client.query("INSERT INTO case_tasks(case_id,title,description,task_type,stage,status,priority,assigned_to,created_by,due_at) VALUES($1,$2,$3,'review',$4,'Open',$5,$6,$7,$8) RETURNING *",[row.id,title,description,stageFor(row.status),priority,assigned,req.user.id,due]);
   await client.query("INSERT INTO case_task_events(task_id,case_id,actor_id,event_type,to_status,details_enc) VALUES($1,$2,$3,'created','Open',$4)",[created.rows[0].id,row.id,req.user.id,enc({details:'Task created for the current workflow stage.'})]);
   await client.query('INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,$3,$4,$5)',[row.id,req.user.id,'Task created','Task "'+title+'" was created for the current workflow stage.',JSON.stringify({visibility:'internal',task_id:created.rows[0].id})]);
   await client.query('INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,$2,$3,$4,$5,$6)',[req.user.id,'task.create','case_task',String(created.rows[0].id),req.ip,JSON.stringify({case_id:row.id,assigned_to:assigned})]);
   await client.query('COMMIT');
   res.status(201).json({task:created.rows[0]});
  }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[task create]',error.message);res.status(503).json({error:'Task could not be created.'});}
  finally{client.release();}
 });
 app.patch('/api/staff/tasks/:id',auth,roles('admin','reviewer','officer','investigator'),async(req,res)=>{
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const found=await client.query('SELECT t.*,c.assigned_to case_assigned_to,c.status case_status,c.handling_office case_office FROM case_tasks t JOIN cases c ON c.id=t.case_id WHERE t.id=$1 FOR UPDATE OF t,c',[req.params.id]);
   if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Task not found.'});}
   const task=found.rows[0],supervisorUser=supervisor(req.user);
   if(CLOSED.includes(task.case_status)&&!['Completed','Cancelled'].includes(req.body.status)){await client.query('ROLLBACK');return res.status(409).json({error:'A concluded case allows only completion or cancellation of existing tasks.'});}
   if(!supervisorUser&&(String(task.case_assigned_to||'')!==String(req.user.id)||String(task.case_office||'')!==String(req.user.office||'')||(task.assigned_to&&String(task.assigned_to)!==String(req.user.id)))){await client.query('ROLLBACK');return res.status(403).json({error:'This task is outside your assigned case or division.'});}
   const status=clean(req.body.status,40),note=clean(req.body.note,3000),reference=clean(req.body.completion_reference,240),documentId=clean(req.body.deliverable_document_id,80)||null;
   const allowed=['Open','In progress','Blocked','Submitted for review','Completed','Cancelled'];
   if(!allowed.includes(status)){await client.query('ROLLBACK');return res.status(400).json({error:'Select a valid task status.'});}
   if(['Completed','Cancelled'].includes(status)&&!supervisorUser){await client.query('ROLLBACK');return res.status(403).json({error:'Only a supervisor may accept or cancel a task. Submit work for review instead.'});}
   if(status==='Submitted for review'&&!supervisorUser&&note.length<20){await client.query('ROLLBACK');return res.status(400).json({error:'Record at least twenty characters describing the work completed before submitting it for review.'});}
   if(status==='Blocked'&&note.length<12){await client.query('ROLLBACK');return res.status(400).json({error:'Explain what is blocking the task or what correction is required.'});}
   if(status==='Cancelled'&&note.length<15){await client.query('ROLLBACK');return res.status(400).json({error:'Record why this task is being cancelled.'});}
   if(status==='Completed'){
    if(task.status!=='Submitted for review'){await client.query('ROLLBACK');return res.status(409).json({error:'A supervisor can complete a task only after the assigned officer submits it for review.'});}
    if(note.length<20){await client.query('ROLLBACK');return res.status(400).json({error:'Record the supervisory verification and acceptance basis.'});}
   }
   if(documentId){
    const doc=await client.query('SELECT id FROM case_documents WHERE id=$1 AND case_id=$2',[documentId,task.case_id]);
    if(!doc.rowCount){await client.query('ROLLBACK');return res.status(400).json({error:'A task deliverable must belong to the same complaint file.'});}
   }
   if(status==='Submitted for review'&&task.status==='Completed'){await client.query('ROLLBACK');return res.status(409).json({error:'A verified task cannot be resubmitted without supervisor reopening.'});}
   const saved=await client.query(
    "UPDATE case_tasks SET status=$2,completion_note_enc=CASE WHEN $2='Submitted for review' AND $3<>'' THEN $4 ELSE completion_note_enc END,completion_reference=COALESCE(NULLIF($5,''),completion_reference),deliverable_document_id=COALESCE($6::uuid,deliverable_document_id),submitted_by=CASE WHEN $2='Submitted for review' THEN $7 ELSE submitted_by END,submitted_at=CASE WHEN $2='Submitted for review' THEN NOW() ELSE submitted_at END,verified_by=CASE WHEN $2 IN ('Completed','Blocked','Cancelled') AND $8 THEN $7 ELSE verified_by END,verified_at=CASE WHEN $2='Completed' AND $8 THEN NOW() ELSE verified_at END,verification_note_enc=CASE WHEN $2 IN ('Completed','Blocked','Cancelled') AND $8 AND $3<>'' THEN $4 ELSE verification_note_enc END,completed_at=CASE WHEN $2='Completed' AND $8 THEN NOW() ELSE NULL END,updated_at=NOW() WHERE id=$1 RETURNING *",
    [task.id,status,note,note?enc({details:note}):null,reference,documentId,req.user.id,supervisorUser]
   );
   await client.query('INSERT INTO case_task_events(task_id,case_id,actor_id,event_type,from_status,to_status,details_enc,deliverable_document_id,completion_reference) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[task.id,task.case_id,req.user.id,status.toLowerCase().replaceAll(' ','_'),task.status,status,note?enc({details:note}):null,documentId,reference||null]);
   await client.query('INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,$3,$4,$5)',[task.case_id,req.user.id,'Task '+status.toLowerCase(),'Task "'+task.title+'" moved from '+task.status+' to '+status+'. '+(note||''),JSON.stringify({visibility:'internal',task_id:task.id,from_status:task.status,to_status:status,deliverable_document_id:documentId,completion_reference:reference||null})]);
   await client.query('INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,$2,$3,$4,$5,$6)',[req.user.id,'task.'+status.toLowerCase().replaceAll(' ','_'),'case_task',String(task.id),req.ip,JSON.stringify({case_id:task.case_id,from:task.status,to:status,deliverable_document_id:documentId,completion_reference:reference||null})]);
   await client.query('COMMIT');
   const {completion_note_enc,verification_note_enc,...safeTask}=saved.rows[0];
   res.json({task:{...safeTask,completion_note:note||''}});
  }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[task update]',error.message);res.status(503).json({error:'Task update could not be saved.'});}
  finally{client.release();}
 });
  return {ALLOWED,permitted,officeFor};
};
