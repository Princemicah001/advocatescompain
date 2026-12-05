'use strict';

module.exports=function registerStaffSecurity({
 app,pool,auth,roles,clean,audit,queueEmailNotification,sendCaseEmail,bcrypt,crypto,staffPasswordSetupBaseUrl,staffPasswordResetEmail
}){
 const offices=['Registry & Intake','Review & Investigations','IHADR','Prosecution','Commission','Administration'];
 const validPair=(role,office)=>{
  if(role==='admin')return office==='Administration';
  if(role==='investigator')return office==='Review & Investigations';
  if(role==='officer')return ['Registry & Intake','Review & Investigations','IHADR','Prosecution','Commission'].includes(office);
  if(role==='reviewer')return offices.includes(office);
  return false;
 };
 const isSupervisor=user=>['admin','reviewer'].includes(user?.role);

 // Re-read authority and session version for every protected route. This means
 // role, office, active-state or password changes take effect on the next request.
 const secureAuth=(req,res,next)=>auth(req,res,async()=>{
  try{
   const found=await pool.query('SELECT id,email,full_name,role,active,must_change_password,office,session_version FROM staff_users WHERE id=$1',[req.user.id]);
   if(!found.rowCount||!found.rows[0].active)return res.status(401).json({error:'This staff account is inactive or no longer exists.'});
   const current=found.rows[0];
   const token=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
   let payload={};
   try{payload=require('jsonwebtoken').verify(token,process.env.JWT_SECRET);}catch{return res.status(401).json({error:'Your session is invalid. Sign in again.'});}
   if(Number(payload.sv||0)!==Number(current.session_version||1))return res.status(401).json({error:'Your permissions or credentials changed. Sign in again.'});
   if(current.must_change_password&&!(req.method==='POST'&&req.originalUrl.split('?')[0]==='/api/auth/change-password'))return res.status(428).json({error:'Change your temporary password before continuing.',must_change_password:true});
   req.user={id:current.id,email:current.email,name:current.full_name,role:current.role,office:current.office||'Review & Investigations',session_version:current.session_version,portal:'staff'};
   res.setHeader('Cache-Control','no-store, private');res.setHeader('Referrer-Policy','no-referrer');
   next();
  }catch(error){console.error('[staff live authorisation]',error.message);res.status(503).json({error:'Staff permissions could not be verified.'});}
 });

 // Extra office boundary after the legacy assignment guard. Supervisors retain
 // cross-division oversight; officers and investigators only see their own division.
 app.use('/api/staff/cases/:id',secureAuth,async(req,res,next)=>{
  try{
   if(isSupervisor(req.user))return next();
   const result=await pool.query('SELECT id,assigned_to,handling_office FROM cases WHERE id::text=$1 OR reference=$1',[clean(req.params.id,80)]);
   if(!result.rowCount)return res.status(404).json({error:'Case not found.'});
   const c=result.rows[0];
   if(String(c.assigned_to||'')!==String(req.user.id)||String(c.handling_office||'')!==String(req.user.office||''))return res.status(403).json({error:'This complaint is not assigned to your account in your current ACC division.'});
   const pending=await pool.query("SELECT id FROM case_handoffs WHERE case_id=$1 AND to_staff_id=$2 AND status='awaiting_acceptance' ORDER BY created_at DESC LIMIT 1",[c.id,req.user.id]);
   if(pending.rowCount)return res.status(409).json({error:'A case handover is waiting for your acknowledgement. Accept it from the Handover queue before opening the casework.',handoff_required:true,handoff_id:pending.rows[0].id});
   next();
  }catch(error){console.error('[case division guard]',error.message);res.status(503).json({error:'Case division access could not be verified.'});}
 });
 app.use('/api/staff/documents/:id',secureAuth,async(req,res,next)=>{
  try{
   if(isSupervisor(req.user))return next();
   const result=await pool.query('SELECT c.assigned_to,c.handling_office FROM case_documents d JOIN cases c ON c.id=d.case_id WHERE d.id=$1',[req.params.id]);
   if(!result.rowCount)return res.status(404).json({error:'Document not found.'});
   const d=result.rows[0];
   if(String(d.assigned_to||'')!==String(req.user.id)||String(d.handling_office||'')!==String(req.user.office||''))return res.status(403).json({error:'This evidence is outside your assigned case or ACC division.'});
   next();
  }catch(error){console.error('[document division guard]',error.message);res.status(503).json({error:'Document access could not be verified.'});}
 });
 app.use('/api/staff/public-requests/:id',secureAuth,async(req,res,next)=>{
  try{
   if(isSupervisor(req.user))return next();
   const result=await pool.query('SELECT c.assigned_to,c.handling_office FROM case_public_requests r JOIN cases c ON c.id=r.case_id WHERE r.id=$1',[req.params.id]);
   if(!result.rowCount)return res.status(404).json({error:'Request not found.'});
   const c=result.rows[0];
   if(String(c.assigned_to||'')!==String(req.user.id)||String(c.handling_office||'')!==String(req.user.office||''))return res.status(403).json({error:'This request belongs to a complaint outside your assignment or division.'});
   if(req.method==='PATCH'&&req.body?.status==='Approved')return res.status(403).json({error:'Only a supervisor may approve a withdrawal request.'});
   next();
  }catch(error){console.error('[public request division guard]',error.message);res.status(503).json({error:'Request access could not be verified.'});}
 });

  // Validate the legacy case PATCH assignment field too. The dedicated /assign endpoint
 // is the normal workflow, but this prevents an API caller bypassing division eligibility.
 app.patch('/api/staff/cases/:id',secureAuth,roles('admin','reviewer'),async(req,res,next)=>{
  try{
   if(req.body?.assigned_to===undefined||req.body.assigned_to===null||req.body.assigned_to==='')return next();
   const current=await pool.query('SELECT status,handling_office FROM cases WHERE id::text=$1 OR reference=$1',[clean(req.params.id,80)]);
   if(!current.rowCount)return res.status(404).json({error:'Case not found.'});
   if(['Resolved','Closed','Withdrawn'].includes(current.rows[0].status))return res.status(409).json({error:'A concluded complaint cannot be reassigned.'});
   const eligible=await pool.query("SELECT id FROM staff_users WHERE id=$1 AND active=TRUE AND office=$2 AND role IN ('officer','investigator') AND (role<>'investigator' OR office='Review & Investigations')",[req.body.assigned_to,current.rows[0].handling_office]);
   if(!eligible.rowCount)return res.status(400).json({error:'Choose an active officer or investigator in this complaint’s current ACC division.'});
   next();
  }catch(error){console.error('[legacy case assignment guard]',error.message);res.status(503).json({error:'Case assignment permissions could not be verified.'});}
 });
 
// Directory is case-aware. A supervisor opening a case only sees eligible handlers
 // from that case's division, not administrators or staff in unrelated divisions.
 app.get('/api/staff/directory',secureAuth,roles('admin','reviewer'),async(req,res)=>{
  try{
   const reference=clean(req.query.case_id,80);let office=null;
   if(reference){const c=await pool.query('SELECT handling_office FROM cases WHERE id::text=$1 OR reference=$1',[reference]);if(!c.rowCount)return res.status(404).json({error:'Case not found.'});office=c.rows[0].handling_office;}
   const users=await pool.query("SELECT id,full_name,role,office,speciality,max_active_cases FROM staff_users WHERE active=TRUE AND role IN ('officer','investigator') AND ($1::text IS NULL OR office=$1) AND (role<>'investigator' OR office='Review & Investigations') ORDER BY full_name",[office]);
   res.json({users:users.rows,offices,case_office:office});
  }catch(error){console.error('[staff directory]',error.message);res.status(503).json({error:'The staff directory is unavailable.'});}
 });

 // Create accounts with a cryptographically random initial credential and a
 // single-use password-reset link. The random credential is never emailed; the
 // recipient chooses their own password through the account-bound reset token.
 app.post('/api/staff/users',secureAuth,roles('admin'),async(req,res)=>{
  const name=clean(req.body?.name,150),email=clean(req.body?.email,180).toLowerCase(),role=clean(req.body?.role,20),office=clean(req.body?.office,80)||(role==='admin'?'Administration':'Review & Investigations'),supervisorId=clean(req.body?.supervisor_id,50)||null;
  if(!name||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!validPair(role,office))return res.status(400).json({error:'Enter a valid name and email, and choose a permitted role and ACC division.'});
  if(supervisorId===req.user.id)return res.status(400).json({error:'A staff member cannot report to themselves.'});
  const client=await pool.connect();let notificationId=null,createdUser=null,subject='',body='',html='';
  try{
   await client.query('BEGIN');
   let supervisorName='Not assigned';
   if(supervisorId){
    const sup=await client.query("SELECT id,full_name FROM staff_users WHERE id=$1 AND active=TRUE AND role IN ('admin','reviewer') FOR SHARE",[supervisorId]);
    if(!sup.rowCount)throw Object.assign(new Error('Choose an active administrator or reviewer as supervisor.'),{status:400});
    supervisorName=sup.rows[0].full_name;
   }
   const token=crypto.randomBytes(32).toString('base64url'),tokenHash=crypto.createHash('sha256').update(token).digest('hex');
   const initialRandomPassword=crypto.randomBytes(48).toString('base64url');
   const inserted=await client.query('INSERT INTO staff_users(full_name,email,password_hash,role,office,supervisor_id,must_change_password) VALUES($1,$2,$3,$4,$5,$6,TRUE) RETURNING id,full_name,email,role,active,office,supervisor_id',[name,email,await bcrypt.hash(initialRandomPassword,12),role,office,supervisorId]);
   createdUser=inserted.rows[0];
   const base=staffPasswordSetupBaseUrl(req),resetUrl=base+'/password-reset?token='+encodeURIComponent(token),signInUrl=base+(['officer','investigator'].includes(role)?'/agent':'/staff');
   await client.query("INSERT INTO staff_password_setup_tokens(staff_user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '24 hours')",[createdUser.id,tokenHash]);
   const mail=staffPasswordResetEmail({name,email,role,office,supervisorName,resetUrl,signInUrl,mode:'welcome'});
   subject=mail.subject;body=mail.text;html=mail.html;
   const queued=await queueEmailNotification(client,null,email,subject,body,html);notificationId=queued.rows[0].id;
   await client.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,'staff.create','user',$2,$3,$4)",[req.user.id,String(createdUser.id),req.ip,JSON.stringify({role,office,supervisor_id:supervisorId,password_reset_link_issued:true})]);
   await client.query('COMMIT');
   setImmediate(()=>sendCaseEmail(null,email,subject,body,notificationId).catch(e=>console.error('[staff welcome email]',e.message)));
   res.status(201).json({user:createdUser,email:{status:'queued',provider_configured:!!(process.env.RESEND_API_KEY&&process.env.RESEND_FROM_EMAIL)}});
  }catch(error){
   try{await client.query('ROLLBACK');}catch{}
   if(error.code==='23505')return res.status(409).json({error:'A staff account already uses this email.'});
   if(error.status)return res.status(error.status).json({error:error.message});
   console.error('[staff create]',error.message);res.status(503).json({error:'The staff account could not be created.'});
  }finally{client.release();}
 });

 // Only administrators manage accounts. Active assignments must be moved before
 // role/office/deactivation changes. Changes revoke previous sign-in tokens.
 app.patch('/api/staff/users/:id',secureAuth,roles('admin'),async(req,res)=>{
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const admins=await client.query("SELECT id FROM staff_users WHERE active=TRUE AND role='admin' ORDER BY id FOR UPDATE");
   const found=await client.query('SELECT id,role,active,office,supervisor_id FROM staff_users WHERE id=$1 FOR UPDATE',[req.params.id]);
   if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Staff account not found.'});}
   const current=found.rows[0],fields=[],values=[];
   if(req.body?.role!==undefined&&!['admin','officer','investigator','reviewer'].includes(req.body.role)){await client.query('ROLLBACK');return res.status(400).json({error:'Choose a valid staff role.'});}
   if(req.body?.role!==undefined&&req.params.id===req.user.id&&req.body.role!=='admin'){await client.query('ROLLBACK');return res.status(409).json({error:'You cannot demote your own administrator account.'});}
   if(req.body?.active!==undefined&&typeof req.body.active!=='boolean'){await client.query('ROLLBACK');return res.status(400).json({error:'Active must be true or false.'});}
   if(req.body?.active===false&&req.params.id===req.user.id){await client.query('ROLLBACK');return res.status(409).json({error:'You cannot deactivate your own administrator account.'});}
   const role=req.body.role||current.role,office=req.body.office!==undefined?clean(req.body.office,80):(current.office||'Review & Investigations');
   if(!validPair(role,office)){await client.query('ROLLBACK');return res.status(400).json({error:'The selected staff role and ACC division combination is not permitted.'});}
   const accessChange=role!==current.role||office!==current.office||req.body.active!==undefined;
   if(accessChange){
    const assigned=await client.query("SELECT COUNT(*)::int count FROM cases WHERE assigned_to=$1 AND status NOT IN ('Resolved','Closed','Withdrawn')",[req.params.id]);
    if(Number(assigned.rows[0].count)>0){await client.query('ROLLBACK');return res.status(409).json({error:'Reassign this staff member’s active complaints before changing role, division or active status.'});}
   }
   if((req.body.role!==undefined&&!['admin','reviewer'].includes(req.body.role))||req.body.active===false){
    const reports=await client.query('SELECT id FROM staff_users WHERE supervisor_id=$1 AND active=TRUE LIMIT 1',[req.params.id]);
    if(reports.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Reassign this supervisor’s direct reports before demotion or deactivation.'});}
   }
   if(req.body.role!==undefined){values.push(role);fields.push('role=$'+values.length);}
   if(req.body.office!==undefined){values.push(office);fields.push('office=$'+values.length);}
   if(req.body.active!==undefined){values.push(req.body.active);fields.push('active=$'+values.length);}
   if(req.body.max_active_cases!==undefined){const capacity=Number(req.body.max_active_cases);if(!Number.isInteger(capacity)||capacity<1||capacity>200){await client.query('ROLLBACK');return res.status(400).json({error:'Case capacity must be an integer between 1 and 200.'});}values.push(capacity);fields.push('max_active_cases=$'+values.length);}
   if(req.body.speciality!==undefined){values.push(clean(req.body.speciality,180)||null);fields.push('speciality=$'+values.length);}
   if(req.body.supervisor_id!==undefined){
    const supervisorId=clean(req.body.supervisor_id,50)||null;
    if(supervisorId===req.params.id){await client.query('ROLLBACK');return res.status(400).json({error:'A staff member cannot supervise themselves.'});}
    if(supervisorId){
     const sup=await client.query("SELECT id FROM staff_users WHERE id=$1 AND active=TRUE AND role IN ('admin','reviewer') FOR SHARE",[supervisorId]);
     if(!sup.rowCount){await client.query('ROLLBACK');return res.status(400).json({error:'Choose an active administrator or reviewer.'});}
     const cycle=await client.query("WITH RECURSIVE ancestors(id,supervisor_id) AS (SELECT id,supervisor_id FROM staff_users WHERE id=$1 UNION ALL SELECT u.id,u.supervisor_id FROM staff_users u JOIN ancestors a ON u.id=a.supervisor_id WHERE a.supervisor_id IS NOT NULL) SELECT 1 FROM ancestors WHERE id=$2 LIMIT 1",[supervisorId,req.params.id]);
     if(cycle.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'This reporting line would create a cycle.'});}
    }
    values.push(supervisorId);fields.push('supervisor_id=$'+values.length);
   }
   const losesAdmin=current.active&&current.role==='admin'&&((req.body.role!==undefined&&role!=='admin')||req.body.active===false);
   if(losesAdmin&&admins.rowCount<=1){await client.query('ROLLBACK');return res.status(409).json({error:'The last active administrator cannot be demoted or deactivated.'});}
   if(!fields.length){await client.query('ROLLBACK');return res.status(400).json({error:'No staff account changes supplied.'});}
   if(accessChange)fields.push('session_version=session_version+1');
   values.push(req.params.id);
   const updated=await client.query('UPDATE staff_users SET '+fields.join(',')+' WHERE id=$'+values.length+' RETURNING id,full_name,email,role,active,office,supervisor_id,max_active_cases,speciality,session_version',values);
   await client.query('INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,$2,$3,$4,$5,$6)',[req.user.id,'staff.update','user',String(req.params.id),req.ip,JSON.stringify({before:current,after:updated.rows[0],fields:Object.keys(req.body)})]);
   await client.query('COMMIT');res.json({user:updated.rows[0]});
  }catch(error){try{await client.query('ROLLBACK');}catch{}console.error('[staff update]',error.message);res.status(503).json({error:'Staff account could not be updated.'});}
  finally{client.release();}
 });
  app.delete('/api/staff/users/:id',secureAuth,roles('admin'),async(req,res)=>{
   const targetId=clean(req.params.id,50);
   if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(targetId))return res.status(400).json({error:'A valid staff account ID is required.'});
   if(String(targetId)===String(req.user.id))return res.status(409).json({error:'You cannot delete the administrator account currently in use.'});
   const client=await pool.connect();
   try{
    await client.query('BEGIN');
    const admins=await client.query("SELECT id FROM staff_users WHERE active=TRUE AND role='admin' ORDER BY id FOR UPDATE");
    const found=await client.query('SELECT id,full_name,email,role,active,office,supervisor_id FROM staff_users WHERE id=$1 FOR UPDATE',[targetId]);
    if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Staff account not found.'});}
    const target=found.rows[0];
    if(target.active&&target.role==='admin'&&admins.rowCount<=1){await client.query('ROLLBACK');return res.status(409).json({error:'The last active administrator cannot be deleted. Create another active administrator first.'});}
    const assigned=await client.query("SELECT COUNT(*)::int AS count FROM cases WHERE assigned_to=$1 AND status NOT IN ('Resolved','Closed','Withdrawn')",[targetId]);
    if(Number(assigned.rows[0].count)>0){await client.query('ROLLBACK');return res.status(409).json({error:'Reassign this staff member’s active complaints before deleting the account.'});}
    const reports=await client.query('SELECT COUNT(*)::int AS count FROM staff_users WHERE supervisor_id=$1',[targetId]);
    if(Number(reports.rows[0].count)>0){await client.query('ROLLBACK');return res.status(409).json({error:'Reassign this staff member’s direct reports before deleting the account.'});}
    await client.query("UPDATE case_tasks SET assigned_to=NULL,status='Cancelled',updated_at=NOW() WHERE assigned_to=$1 AND status NOT IN ('Completed','Cancelled')",[targetId]);
    await client.query("UPDATE notifications SET status='cancelled',next_attempt_at=NULL,updated_at=NOW() WHERE channel='email' AND LOWER(recipient)=LOWER($1) AND status IN ('queued','failed') AND subject ILIKE '%password%'",[target.email]);
    await client.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,'staff.delete','user',$2,$3,$4)",[req.user.id,String(targetId),req.ip,JSON.stringify({deleted_staff:{full_name:target.full_name,email:target.email,role:target.role,office:target.office,active:target.active}})]);
    await client.query('DELETE FROM staff_users WHERE id=$1',[targetId]);
    await client.query('COMMIT');
    res.json({deleted:true,message:'Staff account permanently deleted. Historical case and audit records were retained where supported.'});
   }catch(error){
    try{await client.query('ROLLBACK');}catch{}
    console.error('[staff delete]',error.message);
    if(error.code==='23503')return res.status(409).json({error:'This account is still referenced by records that must be reassigned before deletion.'});
    res.status(503).json({error:'The staff account could not be deleted.'});
   }finally{client.release();}
  });
 return secureAuth;
};
