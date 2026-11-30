const crypto = require("crypto");

module.exports = function registerAdvocatePortal(ctx) {
  const { app, pool, auth, roles, clean, audit, sendCaseEmail, enc, dec, jwt, bcrypt, rateLimit, upload, validateUploads, encryptFile, decryptFile } = ctx;
  const loginLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });

  async function advocateAuth(req,res,next) {
    if(req.advocateAuthChecked){res.setHeader("Cache-Control","no-store, private");return next();}
    const raw=String(req.headers.authorization||"").replace(/^Bearer\s+/i,"");
    if(!raw)return res.status(401).json({error:"Sign in to the advocate portal to continue."});
    let payload;
    try{payload=jwt.verify(raw,process.env.JWT_SECRET);}catch{return res.status(401).json({error:"Sign in to the advocate portal to continue."});}
    if(payload.portal!=="advocate" || payload.role!=="advocate" || !payload.id)return res.status(403).json({error:"An advocate portal session is required."});
    try{
      const account=await pool.query("SELECT id,email,full_name,active FROM advocate_users WHERE id=$1 LIMIT 1",[payload.id]);
      if(!account.rowCount||!account.rows[0].active)return res.status(401).json({error:"This advocate account is inactive or no longer exists."});
      const current=account.rows[0];
      req.advocate={id:current.id,email:current.email,name:current.full_name,role:"advocate",portal:"advocate"};
      req.advocateAuthChecked=true;
      res.setHeader("Cache-Control","no-store, private");
      next();
    }catch(error){next(error);}
  }
  const tokenHash=value=>crypto.createHash("sha256").update(String(value)).digest("hex");
  const validEmail=value=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  const issueToken=account=>jwt.sign({id:account.id,email:account.email,name:account.full_name,role:"advocate",portal:"advocate"},process.env.JWT_SECRET,{expiresIn:"8h"});

  async function getAccess(caseId,advocateId) {
    const r=await pool.query("SELECT a.*,c.reference,c.status AS case_status,c.category,c.updated_at FROM case_advocate_access a JOIN cases c ON c.id=a.case_id WHERE (c.id::text=$1 OR c.reference=$1) AND a.advocate_id=$2 AND a.status='active' LIMIT 1",[caseId,advocateId]);
    return r.rows[0]||null;
  }
  async function queueSecureEmail(caseId,recipient,subject,body) {
    const q=await pool.query("INSERT INTO notifications(case_id,recipient,subject,body,body_enc,channel,status) VALUES($1,$2,$3,'',$4,'email','queued') RETURNING id",[caseId,recipient,subject,enc({body})]);
    return sendCaseEmail(caseId,recipient,subject,"",q.rows[0].id);
  }

  app.post("/api/advocate/login",loginLimit,async(req,res)=>{
    try {
      const email=clean(req.body?.email,180).toLowerCase(),password=String(req.body?.password||"");
      const r=await pool.query("SELECT * FROM advocate_users WHERE email=$1 AND active=TRUE",[email]),u=r.rows[0];
      if(Buffer.byteLength(password,'utf8')>72||!u||!u.password_hash||!(await bcrypt.compare(password,u.password_hash))) return res.status(401).json({error:"Invalid email or password. Advocate access is issued by the Commission."});
      await pool.query("UPDATE advocate_users SET last_login_at=NOW() WHERE id=$1",[u.id]);
      await pool.query("INSERT INTO audit_logs(action,entity_type,entity_id,details) VALUES('advocate.login','advocate',$1,$2)",[String(u.id),JSON.stringify({email:u.email,portal:"advocate"})]);
      res.json({token:issueToken(u),user:{id:u.id,name:u.full_name,email:u.email,role:"advocate"}});
    } catch(e) { console.error("[advocate login]",e.message); res.status(503).json({error:"Advocate sign-in is temporarily unavailable."}); }
  });

  app.post("/api/advocate/activate",loginLimit,async(req,res)=>{
    const invite=clean(req.body?.token,180),password=String(req.body?.password||"");
    if(!invite) return res.status(400).json({error:"The invitation link is missing or incomplete."});
    if(password.length<12||Buffer.byteLength(password,'utf8')>72) return res.status(400).json({error:"Choose a password with at least 12 characters and no more than 72 UTF-8 bytes."});
    try {
      const r=await pool.query("SELECT i.id invitation_id,i.expires_at,i.used_at,a.id access_id,a.status access_status,u.id advocate_id,u.email,u.full_name,u.password_hash,u.active FROM advocate_invitations i JOIN case_advocate_access a ON a.id=i.access_id JOIN advocate_users u ON u.id=a.advocate_id WHERE i.token_hash=$1 LIMIT 1",[tokenHash(invite)]);
      if(!r.rowCount) return res.status(400).json({error:"This invitation link is invalid."});
      const row=r.rows[0];
      if(row.used_at||new Date(row.expires_at)<new Date()||row.access_status==="revoked"||!row.active) return res.status(410).json({error:"This invitation has expired or been withdrawn. Contact the Commission for a new invitation."});
      if(row.password_hash) return res.status(409).json({error:"An advocate account already exists for this email. Sign in, then accept this invitation."});
      const hash=await bcrypt.hash(password,12),client=await pool.connect();
      try {
        await client.query("BEGIN");
        const passwordSet=await client.query("UPDATE advocate_users SET password_hash=$1,email_verified_at=NOW(),updated_at=NOW() WHERE id=$2 AND password_hash IS NULL AND active=TRUE RETURNING id",[hash,row.advocate_id]);
        if(!passwordSet.rowCount)throw Error("This invitation has already been activated. Sign in to your advocate account.");
        const accessActivated=await client.query("UPDATE case_advocate_access SET status='active',accepted_at=NOW(),updated_at=NOW() WHERE id=$1 AND status='invited' RETURNING id",[row.access_id]);
        if(!accessActivated.rowCount)throw Error("This invitation is no longer awaiting activation.");
        const invitationUsed=await client.query("UPDATE advocate_invitations SET used_at=NOW() WHERE id=$1 AND used_at IS NULL AND expires_at>NOW() RETURNING id",[row.invitation_id]);
        if(!invitationUsed.rowCount)throw Error("This invitation has already been used.");
        await client.query("INSERT INTO audit_logs(action,entity_type,entity_id,details) VALUES('advocate.invitation.accept','advocate_case_access',$1,$2)",[String(row.access_id),JSON.stringify({advocate_id:row.advocate_id,portal:"advocate"})]);
        await client.query("COMMIT");
      } catch(e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
      const account={id:row.advocate_id,email:row.email,full_name:row.full_name};
      res.status(201).json({token:issueToken(account),user:{id:account.id,name:account.full_name,email:account.email,role:"advocate"}});
    } catch(e) { console.error("[advocate activation]",e.message); res.status(503).json({error:"The advocate account could not be activated. Please retry or contact the Commission."}); }
  });

  app.post("/api/advocate/accept-invitation",advocateAuth,async(req,res)=>{
    const invite=clean(req.body?.token,180);
    if(!invite) return res.status(400).json({error:"Enter the invitation token."});
    const client=await pool.connect();
    try {
      await client.query("BEGIN");
      const r=await client.query("SELECT i.id invitation_id,i.expires_at,i.used_at,a.id access_id,a.status access_status FROM advocate_invitations i JOIN case_advocate_access a ON a.id=i.access_id WHERE i.token_hash=$1 AND a.advocate_id=$2 FOR UPDATE OF i,a",[tokenHash(invite),req.advocate.id]);
      if(!r.rowCount){await client.query("ROLLBACK");return res.status(400).json({error:"This invitation is not valid for the signed-in account."});}
      const row=r.rows[0];
      if(row.used_at&&row.access_status==="active"){await client.query("COMMIT");return res.json({accepted:true,already_accepted:true});}
      if(row.used_at||new Date(row.expires_at)<new Date()||row.access_status!=="invited"){await client.query("ROLLBACK");return res.status(410).json({error:"This invitation has expired or has been withdrawn."});}
      const activated=await client.query("UPDATE case_advocate_access SET status='active',accepted_at=COALESCE(accepted_at,NOW()),updated_at=NOW() WHERE id=$1 AND status='invited' RETURNING id",[row.access_id]);
      if(!activated.rowCount){await client.query("ROLLBACK");return res.status(409).json({error:"This case access is no longer awaiting acceptance."});}
      const used=await client.query("UPDATE advocate_invitations SET used_at=NOW() WHERE id=$1 AND used_at IS NULL AND expires_at>NOW() RETURNING id",[row.invitation_id]);
      if(!used.rowCount){await client.query("ROLLBACK");return res.status(410).json({error:"This invitation has expired or has already been used."});}
      await client.query("INSERT INTO audit_logs(action,entity_type,entity_id,ip_address,details) VALUES('advocate.invitation.accept','advocate_case_access',$1,$2,$3)",[String(row.access_id),req.ip,JSON.stringify({advocate_id:req.advocate.id,portal:"advocate"})]);
      await client.query("COMMIT");
      res.json({accepted:true});
    } catch(e) {
      try{await client.query("ROLLBACK");}catch{}
      console.error("[advocate accept invitation]",e.message);
      res.status(503).json({error:"The invitation could not be accepted."});
    } finally { client.release(); }
  });

  app.get("/api/advocate/me",advocateAuth,(req,res)=>{
    res.setHeader("Cache-Control","no-store, private");
    res.json({user:{id:req.advocate.id,name:req.advocate.name,email:req.advocate.email,role:"advocate"}});
  });

  app.get("/api/advocate/cases",advocateAuth,async(req,res)=>{
    try {
      const r=await pool.query("SELECT a.id access_id,a.status access_status,a.response_due_at,a.served_at,a.service_notice_enc,c.id case_id,c.reference,c.status case_status,c.category,c.updated_at FROM case_advocate_access a JOIN cases c ON c.id=a.case_id WHERE a.advocate_id=$1 AND a.status='active' ORDER BY COALESCE(a.response_due_at,c.updated_at) ASC,c.updated_at DESC",[req.advocate.id]);
      const cases=r.rows.map(row=>{
        let notice={}; try{notice=dec(row.service_notice_enc)||{};}catch{}
        return {access_id:row.access_id,case_id:row.case_id,reference:row.reference,status:row.case_status,category:row.category,response_due_at:row.response_due_at,served_at:row.served_at,updated_at:row.updated_at,service_method:clean(notice.service_method||"",160),notice_preview:clean(notice.notice||"",260)};
      });
      res.setHeader("Cache-Control","no-store, private"); res.json({cases});
    } catch(e) { console.error("[advocate cases]",e.message); res.status(503).json({error:"Your served matters could not be loaded."}); }
  });

  app.get("/api/advocate/cases/:id",advocateAuth,async(req,res)=>{
    try {
      const access=await getAccess(req.params.id,req.advocate.id);
      if(!access) return res.status(404).json({error:"No active advocate access exists for this matter."});
      let notice={}; try{notice=dec(access.service_notice_enc)||{};}catch{return res.status(500).json({error:"The served notice could not be decrypted. Contact the Commission."});}
      const [docs,subs]=await Promise.all([
        pool.query("SELECT d.document_id,d.disclosed_at,doc.filename,doc.mime_type,doc.byte_size FROM case_advocate_disclosures d JOIN case_documents doc ON doc.id=d.document_id WHERE d.access_id=$1 AND d.revoked_at IS NULL ORDER BY d.disclosed_at DESC",[access.id]),
        pool.query("SELECT id,submission_type,title,content_enc,status,created_at,reviewed_at,review_note_enc FROM advocate_submissions WHERE access_id=$1 ORDER BY created_at DESC LIMIT 50",[access.id])
      ]);
      const submissions=subs.rows.map(row=>{
        let content="",review_note="";
        try{content=dec(row.content_enc)?.content||"";}catch{content="This submission could not be decrypted.";}
        try{review_note=row.review_note_enc?dec(row.review_note_enc)?.note||"":"";}catch{review_note="Saved review note unavailable.";}
        return {id:row.id,type:row.submission_type,title:row.title,content,status:row.status,created_at:row.created_at,reviewed_at:row.reviewed_at,review_note};
      });
      res.setHeader("Cache-Control","no-store, private");
      res.json({
        matter:{id:access.case_id,reference:access.reference,status:access.case_status,category:access.category,updated_at:access.updated_at},
        service:{notice:clean(notice.notice||"",9000),response_due_at:access.response_due_at,served_at:access.served_at,service_reference:clean(notice.service_reference||"",120),service_method:clean(notice.service_method||"",160)},
        disclosed_documents:docs.rows,submissions,
        procedural_note:"This is a secure channel for submissions to the Commission. It does not determine the complaint or replace any formal hearing, service or filing requirements."
      });
    } catch(e) { console.error("[advocate case detail]",e.message); res.status(503).json({error:"The matter could not be opened."}); }
  });

  app.get("/api/advocate/cases/:id/disclosures/:documentId",advocateAuth,async(req,res)=>{
    try {
      const access=await getAccess(req.params.id,req.advocate.id);
      if(!access) return res.status(404).json({error:"No active advocate access exists for this matter."});
      const r=await pool.query("SELECT doc.filename,doc.mime_type,doc.content,doc.iv,doc.auth_tag FROM case_advocate_disclosures d JOIN case_documents doc ON doc.id=d.document_id WHERE d.access_id=$1 AND d.document_id=$2 AND d.revoked_at IS NULL LIMIT 1",[access.id,req.params.documentId]);
      if(!r.rowCount) return res.status(404).json({error:"This document has not been disclosed to your account."});
      const row=r.rows[0],buffer=decryptFile(row);
      res.setHeader("Cache-Control","no-store, private");res.setHeader("Content-Type",row.mime_type);
      res.setHeader("Content-Disposition",'attachment; filename="'+row.filename.replace(/[^a-zA-Z0-9._-]/g,"_")+'"');res.send(buffer);
    } catch(e) { console.error("[advocate disclosure download]",e.message);res.status(503).json({error:"The disclosed document could not be downloaded."}); }
  });

    app.post("/api/advocate/cases/:id/submissions",advocateAuth,async(req,res)=>{
    const type=clean(req.body?.submission_type,40),title=clean(req.body?.title,180),content=clean(req.body?.content,20000);
    if(!["initial_response","supplementary_response","procedural_request","reconciliation_proposal"].includes(type))return res.status(400).json({error:"Choose a valid response type."});
    if(title.length<4||content.length<30)return res.status(400).json({error:"Provide a title and a substantive response of at least 30 characters."});
    const client=await pool.connect();
    let saved,reference,caseId;
    try{
      await client.query("BEGIN");
      const accessResult=await client.query("SELECT a.id access_id,a.case_id,c.reference FROM case_advocate_access a JOIN cases c ON c.id=a.case_id WHERE (c.id::text=$1 OR c.reference=$1) AND a.advocate_id=$2 AND a.status='active' LIMIT 1 FOR UPDATE OF a",[req.params.id,req.advocate.id]);
      if(!accessResult.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"No active advocate access exists for this matter."});}
      const access=accessResult.rows[0];caseId=access.case_id;reference=access.reference;
      saved=await client.query("INSERT INTO advocate_submissions(access_id,case_id,advocate_id,submission_type,title,content_enc) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,submission_type,title,status,created_at",[access.access_id,access.case_id,req.advocate.id,type,title,enc({content})]);
      await client.query("INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,NULL,'Advocate submission received',$2,$3)",[access.case_id,"A submission was received through the secure advocate portal.",JSON.stringify({visibility:"internal",source:"advocate_portal",advocate_id:req.advocate.id,submission_id:saved.rows[0].id})]);
      await client.query("INSERT INTO audit_logs(action,entity_type,entity_id,details) VALUES('advocate.submission.create','advocate_submission',$1,$2)",[String(saved.rows[0].id),JSON.stringify({advocate_id:req.advocate.id,case_id:access.case_id,reference})]);
      await client.query("COMMIT");
    }catch(error){
      try{await client.query("ROLLBACK");}catch{}
      console.error("[advocate submission]",error.message);
      return res.status(503).json({error:"The submission could not be recorded. Please retry."});
    }finally{client.release();}
    const officeEmail=clean(process.env.COMMISSION_NOTIFICATION_EMAIL||process.env.ADMIN_EMAIL||"",180).toLowerCase();
    if(validEmail(officeEmail)){
      try{await queueSecureEmail(caseId,officeEmail,"Advocate submission received — "+reference,"A submission has been received through the secure advocate portal.\n\nMatter: "+reference+"\nSubmission type: "+type.replaceAll("_"," ")+"\nTitle: "+title+"\n\nOpen the Commission dashboard to review it. The submission has not been accepted or determined on its merits.");}
      catch(error){console.error("[advocate submission notice]",error.message);}
    }
    res.status(201).json({submission:saved.rows[0],message:"Your submission has been securely recorded for Commission review."});
  });

    app.post("/api/advocate/submissions/:id/documents",advocateAuth,upload.array("documents",5),validateUploads,async(req,res)=>{
    const files=req.files||[];
    if(!files.length)return res.status(400).json({error:"Select at least one supporting document to upload."});
    const client=await pool.connect();const docs=[];
    try{
      await client.query("BEGIN");
      const target=await client.query("SELECT sub.id,sub.case_id,a.id access_id FROM advocate_submissions sub JOIN case_advocate_access a ON a.id=sub.access_id WHERE sub.id=$1 AND sub.advocate_id=$2 AND a.status='active' FOR UPDATE OF a",[req.params.id,req.advocate.id]);
      if(!target.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Submission not found for this advocate or access has been revoked."});}
      for(const file of files){
        const encrypted=encryptFile(file.buffer);
        const result=await client.query("INSERT INTO advocate_submission_documents(submission_id,filename,mime_type,byte_size,content,iv,auth_tag) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,filename,mime_type,byte_size,uploaded_at",[target.rows[0].id,clean(String(file.originalname||"").split(/[\\/]/).pop(),180),file.mimetype,file.size,encrypted.data,encrypted.iv,encrypted.tag]);
        docs.push(result.rows[0]);
      }
      await client.query("INSERT INTO audit_logs(action,entity_type,entity_id,details) VALUES('advocate.submission.documents','advocate_submission',$1,$2)",[String(req.params.id),JSON.stringify({advocate_id:req.advocate.id,file_count:docs.length})]);
      await client.query("COMMIT");
      res.status(201).json({documents:docs});
    }catch(error){
      try{await client.query("ROLLBACK");}catch{}
      console.error("[advocate submission documents]",error.message);
      res.status(503).json({error:"The supporting documents could not be saved. No partial upload was retained."});
    }finally{
      client.release();
      for(const file of files){try{file.buffer?.fill(0);}catch{}}
    }
  });

  app.get("/api/advocate/submission-documents/:id",advocateAuth,async(req,res)=>{
    try {
      const r=await pool.query("SELECT d.filename,d.mime_type,d.content,d.iv,d.auth_tag FROM advocate_submission_documents d JOIN advocate_submissions s ON s.id=d.submission_id JOIN case_advocate_access a ON a.id=s.access_id WHERE d.id=$1 AND s.advocate_id=$2 AND a.status='active' LIMIT 1",[req.params.id,req.advocate.id]);
      if(!r.rowCount) return res.status(404).json({error:"Supporting document not found."});
      const row=r.rows[0],buffer=decryptFile(row);
      res.setHeader("Cache-Control","no-store, private");res.setHeader("Content-Type",row.mime_type);
      res.setHeader("Content-Disposition",'attachment; filename="'+row.filename.replace(/[^a-zA-Z0-9._-]/g,"_")+'"');res.send(buffer);
    } catch(e) { console.error("[advocate submission document download]",e.message);res.status(503).json({error:"The supporting document could not be downloaded."}); }
  });

  app.post("/api/staff/cases/:id/advocate-access",auth,roles("admin","reviewer"),async(req,res)=>{
    const caseId=clean(req.params.id,80),fullName=clean(req.body?.full_name,180),email=clean(req.body?.email,180).toLowerCase();
    const firmName=clean(req.body?.firm_name,180),enrolmentNumber=clean(req.body?.enrolment_number,80);
    const notice=clean(req.body?.service_notice,9000),dueAt=req.body?.response_due_at||null,serviceReference=clean(req.body?.service_reference,120),serviceMethod=clean(req.body?.service_method,160),servedAt=req.body?.served_at||null;
    const disclosedIds=Array.isArray(req.body?.disclose_document_ids)?[...new Set(req.body.disclose_document_ids.map(x=>clean(x,50)).filter(Boolean))].slice(0,10):[];
    if(!fullName||!validEmail(email)||notice.length<30||!serviceReference||!serviceMethod||!servedAt||req.body?.identity_verified!==true||req.body?.service_authorised!==true||req.body?.service_completed!==true) return res.status(400).json({error:"Provide verified advocate identity, the served notice, actual service method/date/reference, and all required Commission confirmations."});
    if(dueAt&&Number.isNaN(Date.parse(dueAt))) return res.status(400).json({error:"Enter the response date exactly as recorded in the approved notice."});
    if(Number.isNaN(Date.parse(servedAt))||Date.parse(servedAt)>Date.now()) return res.status(400).json({error:"Enter a valid actual service date and time; future dates are not accepted."});
    if(!process.env.PUBLIC_APP_URL) return res.status(503).json({error:"Set PUBLIC_APP_URL to the public HTTPS site URL before issuing advocate invitations."});
    let baseUrl;try{baseUrl=new URL(process.env.PUBLIC_APP_URL);if(baseUrl.protocol!=="https:")throw Error("HTTPS required");}catch{return res.status(503).json({error:"PUBLIC_APP_URL must be a valid HTTPS URL."});}
    try {
      const cResult=await pool.query("SELECT id,reference,status,complaint_data_enc FROM cases WHERE id::text=$1 OR reference=$1",[caseId]);
      if(!cResult.rowCount) return res.status(404).json({error:"Case not found."});
      const c=cResult.rows[0];
      if(c.status!=="Awaiting response")return res.status(409).json({error:"A formal advocate response notice can be issued only after the Commission has completed its preliminary review and placed the matter at Awaiting response."});
      const complaint=dec(c.complaint_data_enc)||{};
      const complainantEmail=clean(complaint.s1_email||complaint.complainant_email,180).toLowerCase();
      const recordedEmail=clean(complaint.s2_adv_email||"",180).toLowerCase();
      if(email===complainantEmail) return res.status(400).json({error:"The complainant address cannot be used for advocate access."});
      if(recordedEmail&&recordedEmail!==email&&req.body?.contact_override_confirmed!==true) return res.status(400).json({error:"The email differs from the complaint form. Confirm that the new contact was independently verified."});
      if(disclosedIds.length) {
        const validDocs=await pool.query("SELECT id FROM case_documents WHERE case_id=$1 AND id=ANY($2::uuid[]) AND iv IS NOT NULL AND auth_tag IS NOT NULL",[c.id,disclosedIds]);
        if(validDocs.rowCount!==disclosedIds.length) return res.status(400).json({error:"One or more selected disclosures do not belong to this complaint."});
      }
      const client=await pool.connect();let accessId,account;
      try {
        await client.query("BEGIN");
        const accountResult=await client.query("INSERT INTO advocate_users(full_name,email,firm_name,enrolment_number,identity_verified_by,identity_verified_at) VALUES($1,$2,$3,$4,$5,NOW()) ON CONFLICT(email) DO UPDATE SET firm_name=COALESCE(NULLIF(EXCLUDED.firm_name,''),advocate_users.firm_name),enrolment_number=COALESCE(NULLIF(EXCLUDED.enrolment_number,''),advocate_users.enrolment_number),identity_verified_by=EXCLUDED.identity_verified_by,identity_verified_at=NOW(),updated_at=NOW() RETURNING id,full_name,email,password_hash,active",[fullName,email,firmName,enrolmentNumber,req.user.id]);
        account=accountResult.rows[0];
        if(!account.active)throw Object.assign(new Error("This advocate account has been deactivated. Restore the account through the Commission's advocate-access process before issuing another invitation."),{portalStatus:409});
        const access=await client.query("INSERT INTO case_advocate_access(case_id,advocate_id,status,service_notice_enc,response_due_at,served_by,served_at,revoked_at) VALUES($1,$2,'invited',$3,$4,$5,$6,NULL) ON CONFLICT(case_id,advocate_id) DO UPDATE SET status='invited',service_notice_enc=EXCLUDED.service_notice_enc,response_due_at=EXCLUDED.response_due_at,served_by=EXCLUDED.served_by,served_at=EXCLUDED.served_at,accepted_at=NULL,revoked_at=NULL,updated_at=NOW() RETURNING id",[c.id,account.id,enc({notice,service_reference:serviceReference,service_method:serviceMethod,served_at:servedAt}),dueAt,req.user.id,servedAt]);
        accessId=access.rows[0].id;
        if(disclosedIds.length) {
          await client.query("UPDATE case_advocate_disclosures SET revoked_at=NOW() WHERE access_id=$1 AND document_id<>ALL($2::uuid[]) AND revoked_at IS NULL",[accessId,disclosedIds]);
          for(const docId of disclosedIds) await client.query("INSERT INTO case_advocate_disclosures(access_id,document_id,disclosed_by) VALUES($1,$2,$3) ON CONFLICT(access_id,document_id) DO UPDATE SET disclosed_by=EXCLUDED.disclosed_by,disclosed_at=NOW(),revoked_at=NULL",[accessId,docId,req.user.id]);
        } else await client.query("UPDATE case_advocate_disclosures SET revoked_at=NOW() WHERE access_id=$1 AND revoked_at IS NULL",[accessId]);
        const rawToken=crypto.randomBytes(32).toString("base64url");
        await client.query("DELETE FROM advocate_invitations WHERE access_id=$1 AND used_at IS NULL",[accessId]);
        await client.query("INSERT INTO advocate_invitations(access_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '7 days')",[accessId,tokenHash(rawToken)]);
        await client.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,'advocate.access.invite','case_advocate_access',$2,$3,$4)",[req.user.id,String(accessId),req.ip,JSON.stringify({case_id:c.id,advocate_id:account.id,identity_verified:true,service_authorised:true,service_completed:true,service_method:serviceMethod,service_reference:serviceReference,served_at:servedAt,disclosed_document_count:disclosedIds.length})]);
        await client.query("COMMIT");
        const link=new URL("/advocate?invite="+encodeURIComponent(rawToken),baseUrl).toString();
        const body="The Advocates Complaints Commission has recorded service of a response notice in a matter naming you.\n\nMatter reference: "+c.reference+"\nService method recorded: "+serviceMethod+"\nService reference: "+serviceReference+"\nService date recorded: "+new Date(servedAt).toLocaleString("en-KE")+"\n\nOpen the secure Advocate Portal to review the notice and respond: "+link+"\n\n"+
          (dueAt?"Response date recorded in the notice: "+new Date(dueAt).toLocaleString("en-KE")+"\n\n":"No response date is specified in the notice. Check the served notice in the portal.\n\n")+
          "This email provides portal access to a notice already served through the process recorded by the Commission; this email is not itself proof of formal service. It is not a finding of misconduct. Do not forward this secure link.";
        let emailQueued=false;try{const delivery=await queueSecureEmail(c.id,email,"Commission response notice — "+c.reference,body);emailQueued=!!delivery.sent||!!delivery.queued;}catch(e){console.error("[advocate invitation email]",e.message);}
      } catch(e) { await client.query("ROLLBACK");throw e; } finally {client.release();}
      res.status(201).json({access:{id:accessId,status:"invited",email:account.email,account_exists:!!account.password_hash},email_queued:emailQueued,message:emailQueued?"Advocate access has been issued and the notice email is queued or sent. Only this verified advocate account can see the matter and selected disclosures.":"Advocate access has been issued, but the notice email could not be queued. Verify the email configuration and send the notice through the Commission process."});
    } catch(e) { console.error("[advocate access invite]",e.message);res.status(e.portalStatus||503).json({error:e.portalStatus?e.message:"Advocate access could not be issued. Check the case, verified identity and database connection."}); }
  });

  app.get("/api/staff/cases/:id/advocate-access",auth,roles("admin","reviewer"),async(req,res)=>{
    try {
      const r=await pool.query("SELECT a.id,a.status,a.response_due_at,a.served_at,a.service_notice_enc,a.accepted_at,u.full_name,u.email,u.firm_name,u.enrolment_number FROM case_advocate_access a JOIN advocate_users u ON u.id=a.advocate_id JOIN cases c ON c.id=a.case_id WHERE c.id::text=$1 OR c.reference=$1 ORDER BY a.created_at DESC",[req.params.id]);
      const access=r.rows.map(row=>{let service={};try{service=dec(row.service_notice_enc)||{};}catch{}return{id:row.id,status:row.status,response_due_at:row.response_due_at,served_at:row.served_at,accepted_at:row.accepted_at,full_name:row.full_name,email:row.email,firm_name:row.firm_name,enrolment_number:row.enrolment_number,service_method:clean(service.service_method||"",160),service_reference:clean(service.service_reference||"",120)};});
      res.json({access});
    } catch(e) {console.error("[advocate access list]",e.message);res.status(503).json({error:"Advocate access records could not be loaded."});}
  });

  app.patch("/api/staff/advocate-access/:id",auth,roles("admin","reviewer"),async(req,res)=>{
    const status=clean(req.body?.status,20);
    if(status!=="revoked") return res.status(400).json({error:"Access can only be revoked here. The advocate must accept a new Commission invitation before access is restored."});
    try {
      const r=await pool.query("UPDATE case_advocate_access SET status='revoked',revoked_at=NOW(),updated_at=NOW() WHERE id=$1 RETURNING id,status,case_id,advocate_id",[req.params.id]);
      if(!r.rowCount) return res.status(404).json({error:"Advocate access not found."});
      await audit(req,"advocate.access.update","case_advocate_access",req.params.id,{status});
      res.json({access:r.rows[0]});
    } catch(e) {console.error("[advocate access update]",e.message);res.status(503).json({error:"Advocate access could not be updated."});}
  });

  app.get("/api/staff/cases/:id/advocate-submissions",auth,roles("admin","reviewer","officer","investigator"),async(req,res)=>{
    try {
      const r=await pool.query("SELECT s.id,s.submission_type,s.title,s.content_enc,s.status,s.created_at,s.reviewed_at,s.review_note_enc,u.full_name advocate_name,u.email advocate_email FROM advocate_submissions s JOIN advocate_users u ON u.id=s.advocate_id JOIN cases c ON c.id=s.case_id WHERE (c.id::text=$1 OR c.reference=$1) ORDER BY s.created_at DESC LIMIT 80",[req.params.id]);
      const documentRows=r.rows.length?await pool.query("SELECT d.id,d.submission_id,d.filename,d.mime_type,d.byte_size,d.uploaded_at FROM advocate_submission_documents d JOIN advocate_submissions s ON s.id=d.submission_id JOIN cases c ON c.id=s.case_id WHERE (c.id::text=$1 OR c.reference=$1) ORDER BY d.uploaded_at",[req.params.id]):{rows:[]};
      const submissions=r.rows.map(row=>{
        let content="",review_note="";
        try{content=dec(row.content_enc)?.content||"";}catch{content="Submission could not be decrypted.";}
        try{review_note=row.review_note_enc?dec(row.review_note_enc)?.note||"":"";}catch{review_note="Review note unavailable.";}
        return{id:row.id,type:row.submission_type,title:row.title,content,status:row.status,created_at:row.created_at,reviewed_at:row.reviewed_at,review_note,advocate_name:row.advocate_name,advocate_email:row.advocate_email,documents:documentRows.rows.filter(d=>d.submission_id===row.id)};
      });
      res.setHeader("Cache-Control","no-store, private");res.json({submissions});
    } catch(e) {console.error("[staff advocate submissions]",e.message);res.status(503).json({error:"Advocate submissions could not be loaded."});}
  });

  app.get("/api/staff/advocate-submission-documents/:id",auth,roles("admin","reviewer","officer","investigator"),async(req,res)=>{
    try{
      const supervisor=["admin","reviewer"].includes(req.user.role);
      const r=await pool.query("SELECT d.filename,d.mime_type,d.content,d.iv,d.auth_tag,c.assigned_to FROM advocate_submission_documents d JOIN advocate_submissions s ON s.id=d.submission_id JOIN cases c ON c.id=s.case_id WHERE d.id=$1 LIMIT 1",[req.params.id]);
      if(!r.rowCount)return res.status(404).json({error:"Advocate supporting document not found."});
      if(!supervisor&&String(r.rows[0].assigned_to||"")!==String(req.user.id))return res.status(403).json({error:"This supporting document belongs to a case not assigned to your account."});
      const row=r.rows[0],buffer=decryptFile(row);
      res.setHeader("Cache-Control","no-store, private");res.setHeader("Content-Type",row.mime_type);
      res.setHeader("Content-Disposition",'attachment; filename="'+row.filename.replace(/[^a-zA-Z0-9._-]/g,"_")+'"');res.send(buffer);
    }catch(error){console.error("[staff advocate supporting document]",error.message);res.status(503).json({error:"The advocate supporting document could not be downloaded."});}
  });
  app.patch("/api/staff/advocate-submissions/:id",auth,roles("admin","reviewer"),async(req,res)=>{
    const status=clean(req.body?.status,30),note=clean(req.body?.note,1800);
    if(!["Acknowledged","Under review","Response recorded"].includes(status)) return res.status(400).json({error:"Choose a valid administrative review state."});
    try {
      const target=await pool.query("SELECT s.id,s.case_id,s.title,c.reference,u.email FROM advocate_submissions s JOIN cases c ON c.id=s.case_id JOIN advocate_users u ON u.id=s.advocate_id WHERE s.id=$1",[req.params.id]);
      if(!target.rowCount) return res.status(404).json({error:"Advocate submission not found."});
      const r=await pool.query("UPDATE advocate_submissions SET status=$1,reviewed_by=$2,reviewed_at=NOW(),review_note_enc=$3,updated_at=NOW() WHERE id=$4 RETURNING id,case_id,status",[status,req.user.id,note?enc({note}):null,req.params.id]);
      await audit(req,"advocate.submission.review","advocate_submission",req.params.id,{status,advocate_message_visible:true});
      try{await queueSecureEmail(target.rows[0].case_id,target.rows[0].email,"Commission portal update — "+target.rows[0].reference,"The Commission has updated the review status of your portal submission titled: "+target.rows[0].title+".\n\nSign in to the secure Advocate Portal to view the current status and any message recorded for you. This update is administrative and is not a determination of the complaint.");}
      catch(emailError){console.error("[advocate submission status email]",emailError.message);}
      res.json({submission:r.rows[0]});
    } catch(e) {console.error("[staff advocate submission review]",e.message);res.status(503).json({error:"The review status could not be saved."});}
  });
};
