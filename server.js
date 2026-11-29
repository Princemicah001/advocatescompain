require('dotenv').config();
const express=require('express'),helmet=require('helmet'),compression=require('compression'),rateLimit=require('express-rate-limit'),bcrypt=require('bcryptjs'),jwt=require('jsonwebtoken'),multer=require('multer'),{Pool}=require('pg'),crypto=require('crypto'),fs=require('fs'),path=require('path');
const app=express(),prod=process.env.NODE_ENV==='production',pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:prod?{rejectUnauthorized:false}:undefined,max:10});
app.disable('x-powered-by');app.use(helmet({contentSecurityPolicy:false,crossOriginEmbedderPolicy:false}));app.use(compression());app.use(express.json({limit:'2mb'}));app.use(express.urlencoded({extended:false,limit:'2mb'}));
app.use(express.static(path.join(__dirname,'public')));
app.use('/api/auth',rateLimit({windowMs:900000,limit:20}));app.use('/api/public',rateLimit({windowMs:3600000,limit:12}));
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:8*1024*1024,files:5},fileFilter:(req,file,cb)=>['application/pdf','image/jpeg','image/png','application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(file.mimetype)?cb(null,true):cb(new Error('Only PDF, JPG, PNG and DOCX evidence files are accepted.'))});
const idUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:2*1024*1024,files:2},fileFilter:(req,file,cb)=>['image/jpeg','image/png','image/webp'].includes(file.mimetype)?cb(null,true):cb(new Error('ID scans must be JPEG, PNG or WebP images.'))});

const EMAIL_MAX_ATTEMPTS=Math.max(1,Math.min(12,Number.parseInt(process.env.EMAIL_MAX_ATTEMPTS||'8',10)||8));
const EMAIL_QUEUE_POLL_MS=Math.max(10000,Math.min(300000,Number.parseInt(process.env.EMAIL_QUEUE_POLL_MS||'30000',10)||30000));
const EMAIL_RETRY_DELAYS_MINUTES=[1,5,15,60,180,360,720];

async function deliverClaimedNotification(notification){
 try{
  const response=await fetch('https://api.brevo.com/v3/smtp/email',{method:'POST',headers:{'api-key':process.env.BREVO_API_KEY,'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({sender:{name:process.env.BREVO_SENDER_NAME||'Advocates Complaints Commission',email:process.env.BREVO_SENDER_EMAIL},to:[{email:notification.recipient}],subject:notification.subject,textContent:notification.body}),signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw Error('Brevo API returned HTTP '+response.status);
  await pool.query("UPDATE notifications SET status='sent',sent_at=NOW(),next_attempt_at=NULL,last_error=NULL,updated_at=NOW() WHERE id=$1 AND status='sending'",[notification.id]);
  return{sent:true};
 }catch(e){
  const attempt=Number(notification.attempts)||1;
  const delay=EMAIL_RETRY_DELAYS_MINUTES[Math.min(attempt-1,EMAIL_RETRY_DELAYS_MINUTES.length-1)];
  const message=clean(e.message||'Email delivery failed.',300);
  console.error('[Brevo email delivery]',message);
  await pool.query("UPDATE notifications SET status='failed',last_error=$2,next_attempt_at=CASE WHEN $3 >= $4 THEN NULL ELSE NOW()+($5 * INTERVAL '1 minute') END,updated_at=NOW() WHERE id=$1 AND status='sending'",[notification.id,message,attempt,EMAIL_MAX_ATTEMPTS,delay]);
  return{sent:false,queued:attempt<EMAIL_MAX_ATTEMPTS,reason:attempt<EMAIL_MAX_ATTEMPTS?'Email delivery failed; it is scheduled for automatic retry.':'Email delivery failed after the maximum automatic attempts.'};
 }
}

async function sendCaseEmail(caseId,to,subject,textBody,notificationId){
 if(!to)return{sent:false,reason:'No recipient email address on record.'};
 let id=notificationId;
 if(!id){
  const q=await pool.query('INSERT INTO notifications(case_id,recipient,subject,body,channel,status) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',[caseId,to,subject,textBody,'email','queued']);
  id=q.rows[0].id;
 }
 if(!process.env.BREVO_API_KEY||!process.env.BREVO_SENDER_EMAIL)return{sent:false,queued:true,reason:'Brevo is not fully configured; notification retained.'};
 const claimed=await pool.query("UPDATE notifications SET status='sending',attempts=attempts+1,updated_at=NOW() WHERE id=$1 AND channel='email' AND status IN ('queued','failed') AND attempts < $2 AND next_attempt_at IS NOT NULL AND next_attempt_at <= NOW() RETURNING *",[id,EMAIL_MAX_ATTEMPTS]);
 if(!claimed.rowCount)return{sent:false,queued:true,reason:'Notification is already being processed or is not yet due for retry.'};
 return deliverClaimedNotification(claimed.rows[0]);
}

let emailQueueRunning=false;
async function processEmailQueue(){
 if(emailQueueRunning||!process.env.BREVO_API_KEY||!process.env.BREVO_SENDER_EMAIL)return;
 emailQueueRunning=true;
 try{
  await pool.query("UPDATE notifications SET status=CASE WHEN attempts >= $1 THEN 'failed' ELSE 'queued' END,next_attempt_at=CASE WHEN attempts >= $1 THEN NULL ELSE NOW() END,last_error=COALESCE(last_error,'Previous delivery was interrupted.'),updated_at=NOW() WHERE channel='email' AND status='sending' AND updated_at < NOW()-INTERVAL '10 minutes'",[EMAIL_MAX_ATTEMPTS]);
  const claimed=await pool.query("WITH candidates AS (SELECT id FROM notifications WHERE channel='email' AND status IN ('queued','failed') AND attempts < $1 AND next_attempt_at IS NOT NULL AND next_attempt_at <= NOW() ORDER BY next_attempt_at,created_at LIMIT 5 FOR UPDATE SKIP LOCKED) UPDATE notifications n SET status='sending',attempts=n.attempts+1,updated_at=NOW() FROM candidates c WHERE n.id=c.id RETURNING n.*",[EMAIL_MAX_ATTEMPTS]);
  for(const notification of claimed.rows)await deliverClaimedNotification(notification);
 }catch(e){console.error('[email queue worker]',e.message);}
 finally{emailQueueRunning=false;}
}
function startEmailQueueWorker(){
 processEmailQueue().catch(e=>console.error('[email queue startup]',e.message));
 const timer=setInterval(()=>processEmailQueue().catch(e=>console.error('[email queue poll]',e.message)),EMAIL_QUEUE_POLL_MS);
 if(typeof timer.unref==='function')timer.unref();
 return timer;
}

async function extractIdentityWithQwen(front,back){
 if(!process.env.QWEN_API_KEY)throw Object.assign(new Error('ID scanning is not configured yet. You can enter your details manually.'),{status:503});
 const base=(process.env.QWEN_BASE_URL||'https://dashscope-intl.aliyuncs.com/compatible-mode/v1').replace(/\/+$/,'');
 const image=(f)=>'data:'+(f.mimetype||'image/jpeg')+';base64,'+f.buffer.toString('base64');
 const content=[
  {type:'text',text:'Read the front and back of this Kenyan National ID or passport. Extract only text that is visibly present. Do not infer missing values, citizenship, authenticity, address, county or any other fact. If a field is unclear, return an empty string and low confidence. Return JSON only with keys: document_type, full_name, id_number, date_of_birth, sex, nationality, place_of_issue, county, sub_county, division, location, sub_location, confidence (object with a 0 to 1 score for each extracted field), warnings (array). Use uppercase for names and document numbers. Never invent a value. Do not treat OCR as proof of identity or document authenticity.'},
  {type:'image_url',image_url:{url:image(front),detail:'high'}},
  {type:'image_url',image_url:{url:image(back),detail:'high'}}
 ];
 const response=await fetch(base+'/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+process.env.QWEN_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({model:process.env.QWEN_MODEL||'qwen3-vl-plus',messages:[{role:'system',content:'You are a careful document transcription engine. Output valid JSON only. Extract visible text without guessing.'},{role:'user',content}],temperature:0.1,max_tokens:900}),signal:AbortSignal.timeout(22000)});
 if(!response.ok)throw Object.assign(new Error('The ID text service is temporarily unavailable ('+response.status+'). Please try again or enter details manually.'),{status:502});
 const payload=await response.json(),raw=payload.choices&&payload.choices[0]&&payload.choices[0].message&&payload.choices[0].message.content;
 if(!raw)throw Object.assign(new Error('No text was returned. Try clearer images or enter details manually.'),{status:502});
 let parsed;
 try{parsed=JSON.parse(String(raw).trim());}
 catch{throw Object.assign(new Error('The ID text could not be interpreted. Please retry or enter details manually.'),{status:502});}
 const confidence=parsed.confidence&&typeof parsed.confidence==='object'?parsed.confidence:{};
 const value=(v,n=180)=>typeof v==='string'?clean(v,n):'';
 const fields={fullName:value(parsed.full_name),idNumber:value(parsed.id_number,24),dateOfBirth:value(parsed.date_of_birth,30),sex:value(parsed.sex,20),nationality:value(parsed.nationality,40),placeOfIssue:value(parsed.place_of_issue,100),county:value(parsed.county,100),subCounty:value(parsed.sub_county,100),division:value(parsed.division,100),location:value(parsed.location,100),subLocation:value(parsed.sub_location,100)};
 const allowed={};
 for(const [k,v] of Object.entries(fields)){
  const confidenceKey=k.replace(/[A-Z]/g,m=>'_'+m.toLowerCase()),score=Number(confidence[k]||confidence[confidenceKey]||0);
  const valid=k==='idNumber'?(/^[0-9]{6,10}$/.test(v)||/^[A-Z0-9]{7,12}$/.test(v)):k==='fullName'?v.trim().split(/\s+/).length>=2:v.length>0;
  allowed[k]=v&&valid&&score>=0.62?v:'';
 }
 return{documentType:value(parsed.document_type,60)||'Unclear',fields:allowed,confidence,warnings:Array.isArray(parsed.warnings)?parsed.warnings.slice(0,5).map(x=>clean(x,180)):[]};
}

const STATUSES=['Received','Under review','Awaiting response','Investigation','ADR review','Tribunal referral','Resolved','Closed'],PRIORITIES=['Low','Normal','High','Urgent'],CATEGORIES=['Professional misconduct','Negligence / incompetence','Misappropriation of client funds','Conflict of interest','Failure to communicate','Delay / failure to act','Overcharging / fee dispute','Breach of undertaking','Other'];
const clean=(v,n=4000)=>Array.isArray(v)?v.map(x=>clean(x,500)):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).slice(0,120).map(([k,x])=>[String(k).slice(0,80),clean(x,n)])):String(v??'').replace(/\u0000/g,'').trim().slice(0,n);
function key(){const x=process.env.APP_ENCRYPTION_KEY||'';if(/^[a-f0-9]{64}$/i.test(x))return Buffer.from(x,'hex');if(x.length>=32)return crypto.createHash('sha256').update(x).digest();if(!prod&&process.env.JWT_SECRET)return crypto.createHash('sha256').update(process.env.JWT_SECRET).digest();throw Error('APP_ENCRYPTION_KEY must be 64 hex characters.');}
function enc(v){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key(),iv),d=Buffer.concat([c.update(JSON.stringify(v)),c.final()]);return [iv.toString('base64'),c.getAuthTag().toString('base64'),d.toString('base64')].join('.');}
function dec(v){const [i,t,d]=v.split('.'),c=crypto.createDecipheriv('aes-256-gcm',key(),Buffer.from(i,'base64'));c.setAuthTag(Buffer.from(t,'base64'));return JSON.parse(Buffer.concat([c.update(Buffer.from(d,'base64')),c.final()]).toString());}
function encryptFile(buffer){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key(),iv);return{data:Buffer.concat([c.update(buffer),c.final()]),iv,tag:c.getAuthTag()};}
function decryptFile(row){const c=crypto.createDecipheriv('aes-256-gcm',key(),row.iv);c.setAuthTag(row.auth_tag);return Buffer.concat([c.update(row.content),c.final()]);}
function auth(req,res,next){try{const t=(req.headers.authorization||'').replace(/^Bearer\s+/i,'');if(!t)throw Error();req.user=jwt.verify(t,process.env.JWT_SECRET);next();}catch{return res.status(401).json({error:'Authentication required or session expired.'});}}
function roles(...r){return(req,res,next)=>r.includes(req.user.role)?next():res.status(403).json({error:'Insufficient permissions.'});}
async function audit(req,action,type,id,details={}){await pool.query('INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address,details) VALUES($1,$2,$3,$4,$5,$6)',[req.user?.id||null,action,type,String(id||''),req.ip,JSON.stringify(details)]);}
async function askGroq(messages,json=false){if(!process.env.GROQ_API_KEY)return null;const r=await fetch('https://api.groq.com/openai/v1/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+process.env.GROQ_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({model:process.env.GROQ_MODEL||'openai/gpt-oss-120b',messages,temperature:.15,max_tokens:1400,...(json?{response_format:{type:'json_object'}}:{})}),signal:AbortSignal.timeout(9000)});if(!r.ok)throw Error('Groq API '+r.status+': '+(await r.text()).slice(0,300));return(await r.json()).choices?.[0]?.message?.content||'';}
function triageScore(d,priority){const base={Low:25,Normal:45,High:70,Urgent:90}[priority]||45,txt=JSON.stringify(d).toLowerCase(),extra=/(imminent|deadline|limitation|detained|eviction|custody|court date|execution)/.test(txt)?8:0;return Math.min(100,base+extra);}
function fallback(d){const s=JSON.stringify(d).toLowerCase(),rules=[['Misappropriation of client funds',/money|funds|misappropriat|withheld|refund/],['Negligence / incompetence',/neglig|incompet|missed deadline|failed to file/],['Delay / failure to act',/delay|inaction|no response/],['Overcharging / fee dispute',/fee|bill|overcharg|invoice/],['Conflict of interest',/conflict of interest|acting against/],['Breach of undertaking',/undertaking|promise/],['Failure to communicate',/communicat|not informed/]],hit=rules.find(x=>x[1].test(s)),priority=/urgent|evict|custody|limitation|detained|deadline/.test(s)?'High':'Normal';return{category:hit?.[0]||'Other',priority,triage_score:triageScore(d,priority),summary:'Initial complaint received. Officer review required.',rationale:'Rule-based fallback; configure GROQ_API_KEY for Groq AI classification.',confidence:.3,recommended_department:'Complaints Intake',next_steps:['Check completeness','Review supporting evidence','Determine appropriate next action'],ai_available:false};}
function redactForAI(value){return clean(value,6000).replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'[email redacted]').replace(/\b(?:0[17]\d{8}|\+254[17]\d{8})\b/g,'[phone redacted]').replace(/\b\d{7,8}\b/g,'[identifier redacted]');}
async function classify(d){const narrative=redactForAI(d.s5_complaint_details||d.s5_complaint||d.complaint||d.description);if(!narrative)return fallback(d);const prompt='Classify this complaint for administrative intake at a Kenyan advocates complaints prototype. Allegations are not findings; do not infer guilt or liability. Return JSON: category (choose from '+CATEGORIES.join(', ')+'), priority (Low, Normal, High, Urgent), summary (max 60 words), rationale, confidence 0-1, recommended_department, next_steps (array). Prioritise apparent urgency only; an officer decides. Complaint: '+JSON.stringify({narrative,advocate:clean(d.s2_adv_fullname,180),firm:clean(d.s2_firm_name,180),matter:clean(d.s3_work_type,150),remedies:d.s6_remedy});let a;try{a=await askGroq([{role:'system',content:'Return valid JSON only. Be cautious, neutral and concise.'},{role:'user',content:prompt}],true);}catch(e){console.error('[groq intake]',e.message);return fallback(d);}if(!a)return fallback(d);try{const x=JSON.parse(a);const priority=PRIORITIES.includes(x.priority)?x.priority:'Normal';return{category:CATEGORIES.includes(x.category)?x.category:'Other',priority,triage_score:triageScore(d,priority),summary:clean(x.summary,600),rationale:clean(x.rationale,600),confidence:Math.max(0,Math.min(1,Number(x.confidence)||0)),recommended_department:clean(x.recommended_department||'Complaints Intake',100),next_steps:Array.isArray(x.next_steps)?x.next_steps.slice(0,5).map(y=>clean(y,160)):[],ai_available:true};}catch{return fallback(d);}}
async function init(){if(!process.env.DATABASE_URL)throw Error('DATABASE_URL required');if(!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)throw Error('JWT_SECRET must be at least 32 characters');key();await pool.query(fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8'));const email=(process.env.ADMIN_EMAIL||'').toLowerCase().trim(),pw=process.env.ADMIN_PASSWORD||'';if(email&&pw){const q=await pool.query('SELECT id FROM staff_users WHERE email=$1',[email]);if(!q.rowCount)await pool.query('INSERT INTO staff_users(full_name,email,password_hash,role) VALUES($1,$2,$3,$4)',[process.env.ADMIN_NAME||'System Administrator',email,await bcrypt.hash(pw,12),'admin']);}}
app.get('/api/health',async(q,s)=>{try{await pool.query('SELECT 1');s.json({status:'ok',database:'connected',ai:!!process.env.GROQ_API_KEY});}catch{s.status(503).json({status:'degraded',database:'unavailable',ai:!!process.env.GROQ_API_KEY});}});
app.post('/api/public/id-extract',idUpload.fields([{name:'front',maxCount:1},{name:'back',maxCount:1}]),async(req,res)=>{
 const files=req.files||{},front=files.front&&files.front[0],back=files.back&&files.back[0];
 try{
  if(!req.body||req.body.consent!=='true')return res.status(400).json({error:'Consent is required before sending ID images for extraction.'});
  if(!front||!back)return res.status(400).json({error:'Capture or select both the front and back of the ID.'});
  const result=await extractIdentityWithQwen(front,back);
  res.json({...result,provider:'Qwen Vision',imageHandling:'Images were processed in memory for extraction and are not saved in the complaint database.'});
 }catch(e){console.error('[Qwen ID extraction]',e.message);res.status(e.status||502).json({error:e.message||'Unable to read the ID images.'});}
 finally{for(const f of [].concat(files.front||[],files.back||[])){try{f.buffer.fill(0);}catch{}}}
});


app.post('/api/public/complaints',upload.array('evidence',5),async(req,res)=>{
 const raw=req.body&&req.body.data||req.body;let client;
 try{
  const d=clean(typeof raw==='string'?JSON.parse(raw):raw),name=clean(d.s1_fullname||d.complainant_name,180),email=clean(d.s1_email||d.complainant_email,180).toLowerCase(),adv=clean(d.s2_adv_fullname||d.advocate_name,180),advEmail=clean(d.s2_adv_email,180).toLowerCase(),narrative=clean(d.s5_complaint_details||d.s5_complaint||d.complaint||d.description,6000),submissionId=String(req.body&&req.body.submission_id||'');
  if(!name||!adv||narrative.length<30)return res.status(400).json({error:'Name, advocate name and complaint narrative (at least 30 characters) are required.'});
  if(!email||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return res.status(400).json({error:'Enter a valid email address.'});
  if(advEmail&&(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(advEmail)||advEmail===email))return res.status(400).json({error:'Check the advocate email address. It must be valid and different from your email.'});
  const idempotencyKey=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(submissionId)?submissionId:null;
  if(idempotencyKey){const prior=await pool.query('SELECT id,reference,status,priority,category,received_at FROM cases WHERE submission_key=$1',[idempotencyKey]);if(prior.rowCount){const notices=await pool.query('SELECT recipient,status FROM notifications WHERE case_id=$1',[prior.rows[0].id]),delivery=(address)=>{const item=notices.rows.find(n=>n.recipient===address);return{sent:!!item&&item.status==='sent',pending:!item||item.status!=='sent'};};return res.status(200).json({message:'This complaint was already received.',case:prior.rows[0],alreadyReceived:true,email:{complainant:delivery(email),respondent:advEmail?delivery(advEmail):{sent:false,pending:false},admin:delivery(clean(process.env.ADMIN_EMAIL,180).toLowerCase())},ai:{ai_available:false},note:'Use the same reference to track the complaint.'});}}
  const ai=await classify(d),ref='ACC-'+new Date().getFullYear()+'-'+crypto.randomBytes(8).toString('hex').toUpperCase();
  client=await pool.connect();await client.query('BEGIN');
  const inserted=await client.query('INSERT INTO cases(reference,category,county,advocate_name,firm_name,status,priority,summary,complaint_data_enc,ai_analysis,submission_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id,reference,status,priority,category,received_at',[ref,ai.category,clean(d.s1_county,100)||null,adv,clean(d.s2_firm_name,180)||null,'Received',ai.priority,ai.summary,enc(d),JSON.stringify(ai),idempotencyKey]);
  const c=inserted.rows[0];
  for(const file of(req.files||[])){const encrypted=encryptFile(file.buffer);await client.query('INSERT INTO case_documents(case_id,filename,mime_type,byte_size,content,iv,auth_tag) VALUES($1,$2,$3,$4,$5,$6,$7)',[c.id,clean(path.basename(file.originalname),180),file.mimetype,file.size,encrypted.data,encrypted.iv,encrypted.tag]);}
  const complainantBody='Dear '+name+',\n\nYour complaint has been received. Your tracking reference is: '+ref+'\n\nVisit '+(process.env.PUBLIC_APP_URL||'the complaints portal')+' and enter this reference to follow its progress. We will email you when its status changes.\n\nPlease keep this reference safe. Submission is not a finding that the allegations are established.';
  const complainantQueue=await client.query('INSERT INTO notifications(case_id,recipient,subject,body,channel,status) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',[c.id,email,'Complaint received — '+ref,complainantBody,'email','queued']);
  const respondentBody='Dear Advocate,\n\nA complaint naming you has been lodged with the Advocates Complaints Commission prototype and is recorded as pending initial review. Reference: '+ref+'.\n\nThis notice is not a finding of misconduct or liability. Any formal request for a response and relevant particulars will be communicated through the appropriate Commission process. Please preserve records relevant to the matter.\n\nAdvocates Complaints Commission — Demonstration Environment.';
  let respondentQueue=null;if(advEmail)respondentQueue=await client.query('INSERT INTO notifications(case_id,recipient,subject,body,channel,status) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',[c.id,advEmail,'Notice of pending complaint — '+ref,respondentBody,'email','queued']);
  const adminEmail=clean(process.env.ADMIN_EMAIL,180).toLowerCase();let adminQueue=null,adminBody='';
  if(adminEmail&&adminEmail!==email&&adminEmail!==advEmail){adminBody='A new complaint has been received.\n\nReference: '+ref+'\nComplainant: '+name+'\nAdvocate: '+adv+'\nCategory: '+ai.category+'\nInitial priority: '+ai.priority+'\n\nOpen the staff case-management workspace to review, assign and follow up. AI triage is advisory only.';adminQueue=await client.query('INSERT INTO notifications(case_id,recipient,subject,body,channel,status) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',[c.id,adminEmail,'New complaint received — '+ref,adminBody,'email','queued']);}
  await client.query('COMMIT');client.release();client=null;
  let complainantNotice={sent:false,pending:true},respondentNotice={sent:false,pending:false},adminNotice={sent:false,pending:false};
  const emailJobs=[sendCaseEmail(c.id,email,'Complaint received — '+ref,complainantBody,complainantQueue.rows[0].id).then(result=>{complainantNotice={sent:!!result.sent,pending:!!result.queued};}).catch(e=>{console.error('[complainant receipt]',e.message);})];
  if(advEmail)emailJobs.push(sendCaseEmail(c.id,advEmail,'Notice of pending complaint — '+ref,respondentBody,respondentQueue.rows[0].id).then(result=>{respondentNotice={sent:!!result.sent,pending:!!result.queued};}).catch(e=>{console.error('[respondent notice]',e.message);respondentNotice={sent:false,pending:true};}));
  if(adminQueue)emailJobs.push(sendCaseEmail(c.id,adminEmail,'New complaint received — '+ref,adminBody,adminQueue.rows[0].id).then(result=>{adminNotice={sent:!!result.sent,pending:!!result.queued};}).catch(e=>{console.error('[admin notice]',e.message);adminNotice={sent:false,pending:true};}));
  await Promise.all(emailJobs);
  return res.status(201).json({message:'Complaint received.',case:c,email:{complainant:complainantNotice,respondent:respondentNotice,admin:adminNotice},ai:{category:ai.category,priority:ai.priority,triage_score:ai.triage_score,ai_available:ai.ai_available},note:'Submission is not a finding that the allegations are established.'});
 }catch(e){
  if(client){try{await client.query('ROLLBACK');}catch{}client.release();}
  if(e.code==='23505'&&req.body&&req.body.submission_id){const prior=await pool.query('SELECT id,reference,status,priority,category,received_at FROM cases WHERE submission_key=$1',[req.body.submission_id]);if(prior.rowCount)return res.status(200).json({message:'This complaint was already received.',case:prior.rows[0],alreadyReceived:true});}
  console.error('[submit]',e);return res.status(500).json({error:'The complaint could not be saved. No success was recorded. Please retry using the same submission session.'});
 }
});
app.get('/api/public/track/:reference',async(req,res)=>{const ref=clean(req.params.reference,40).toUpperCase(),r=await pool.query('SELECT reference,status,received_at,updated_at FROM cases WHERE reference=$1',[ref]);if(!r.rowCount)return res.status(404).json({error:'No case found for that reference.'});const e=await pool.query("SELECT event_type,description,created_at FROM case_events WHERE case_id=(SELECT id FROM cases WHERE reference=$1) AND event_type IN ('Complaint received','Status changed','Public update') ORDER BY created_at",[ref]);res.json({case:r.rows[0],events:e.rows});});
app.post('/api/auth/login',async(req,res)=>{const email=clean(req.body?.email,180).toLowerCase(),pw=String(req.body?.password||''),r=await pool.query('SELECT * FROM staff_users WHERE email=$1',[email]),u=r.rows[0];if(!u||!u.active||!(await bcrypt.compare(pw,u.password_hash)))return res.status(401).json({error:'Invalid email or password.'});const token=jwt.sign({id:u.id,email:u.email,role:u.role,name:u.full_name},process.env.JWT_SECRET,{expiresIn:'8h'});await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_address) VALUES($1,'staff.login','user',$1,$2)",[u.id,req.ip]);res.json({token,user:{id:u.id,name:u.full_name,email:u.email,role:u.role}});});
app.get('/api/auth/me',auth,(req,res)=>res.json({user:req.user}));
app.get('/api/staff/overview',auth,async(req,res)=>{const [a,b,c,d,e]=await Promise.all([pool.query("SELECT COUNT(*)::int total,COUNT(*) FILTER(WHERE status NOT IN ('Resolved','Closed'))::int active,COUNT(*) FILTER(WHERE status='Received')::int received,COUNT(*) FILTER(WHERE priority IN ('High','Urgent') AND status NOT IN ('Resolved','Closed'))::int priority,COUNT(*) FILTER(WHERE status='Resolved')::int resolved FROM cases"),pool.query("SELECT TO_CHAR(date_trunc('month',received_at),'Mon YYYY') month,COUNT(*)::int count FROM cases WHERE received_at>=NOW()-INTERVAL '6 months' GROUP BY 1,date_trunc('month',received_at) ORDER BY date_trunc('month',received_at)"),pool.query('SELECT category,COUNT(*)::int count FROM cases GROUP BY category HAVING COUNT(*) >= 5 ORDER BY count DESC LIMIT 8'),pool.query('SELECT priority,COUNT(*)::int count FROM cases GROUP BY priority'),pool.query('SELECT c.reference,e.event_type,e.description,e.created_at FROM case_events e JOIN cases c ON c.id=e.case_id ORDER BY e.created_at DESC LIMIT 8')]);res.json({counts:a.rows[0],monthly:b.rows,categories:c.rows,priority:d.rows,activity:e.rows});});

app.get('/api/staff/reports',auth,async(req,res)=>{try{const [byCounty,byStatus,aging,byCategory]=await Promise.all([pool.query("SELECT COALESCE(NULLIF(county,''),'Not recorded') label,COUNT(*)::int count FROM cases GROUP BY 1 ORDER BY count DESC LIMIT 12"),pool.query('SELECT status label,COUNT(*)::int count FROM cases GROUP BY status ORDER BY count DESC'),pool.query("SELECT CASE WHEN NOW()-received_at<INTERVAL '7 days' THEN '0–6 days' WHEN NOW()-received_at<INTERVAL '30 days' THEN '7–29 days' WHEN NOW()-received_at<INTERVAL '90 days' THEN '30–89 days' ELSE '90+ days' END label,COUNT(*)::int count FROM cases WHERE status NOT IN ('Resolved','Closed') GROUP BY 1 ORDER BY MIN(received_at)"),pool.query('SELECT category label,COUNT(*)::int count FROM cases GROUP BY category ORDER BY count DESC')]);res.json({byCounty:byCounty.rows,byStatus:byStatus.rows,openCaseAge:aging.rows,byCategory:byCategory.rows,disclaimer:'Operational grouping only. Triage scores are prioritisation aids, not findings of misconduct.'});}catch(e){console.error('[staff reports]',e.message);res.status(503).json({error:'Reports are temporarily unavailable.'});}});

app.get('/api/staff/cases',auth,async(req,res)=>{
 const page=Math.max(1,Number(req.query.page)||1),limit=Math.min(100,Math.max(1,Number(req.query.limit)||25)),vals=[],w=[];
 if(req.query.status){vals.push(clean(req.query.status,40));w.push('status=$'+vals.length);}
 if(req.query.priority){vals.push(clean(req.query.priority,20));w.push('priority=$'+vals.length);}
 if(req.query.q){vals.push('%'+clean(req.query.q,100)+'%');w.push('(reference ILIKE $'+vals.length+' OR advocate_name ILIKE $'+vals.length+' OR firm_name ILIKE $'+vals.length+' OR summary ILIKE $'+vals.length+')');}
 const where=w.length?'WHERE '+w.join(' AND '):'';
 const total=await pool.query('SELECT COUNT(*)::int count FROM cases '+where,vals);
 const sql="SELECT c.id,c.reference,c.category,c.advocate_name,c.firm_name,c.status,c.priority,c.summary,c.received_at,c.updated_at,u.full_name assigned_name,COALESCE(NULLIF(c.ai_analysis->>'triage_score','')::int,CASE c.priority WHEN 'Urgent' THEN 90 WHEN 'High' THEN 70 WHEN 'Normal' THEN 45 ELSE 25 END) triage_score FROM cases c LEFT JOIN staff_users u ON u.id=c.assigned_to "+where+" ORDER BY COALESCE(NULLIF(c.ai_analysis->>'triage_score','')::int,CASE c.priority WHEN 'Urgent' THEN 90 WHEN 'High' THEN 70 WHEN 'Normal' THEN 45 ELSE 25 END) DESC,c.received_at ASC LIMIT $"+(vals.length+1)+" OFFSET $"+(vals.length+2);
 const rows=await pool.query(sql,[...vals,limit,(page-1)*limit]);
 res.json({cases:rows.rows,total:total.rows[0].count,page,limit,pages:Math.ceil(total.rows[0].count/limit)});
});
app.get('/api/staff/cases/:id',auth,async(req,res)=>{
 const r=await pool.query('SELECT c.*,u.full_name assigned_name FROM cases c LEFT JOIN staff_users u ON u.id=c.assigned_to WHERE c.id=$1 OR c.reference=$1',[req.params.id]);
 if(!r.rowCount)return res.status(404).json({error:'Case not found.'});
 const c=r.rows[0],[ev,docs]=await Promise.all([pool.query('SELECT e.*,u.full_name actor_name FROM case_events e LEFT JOIN staff_users u ON u.id=e.actor_id WHERE case_id=$1 ORDER BY created_at DESC',[c.id]),pool.query('SELECT id,filename,mime_type,byte_size,uploaded_at FROM case_documents WHERE case_id=$1 ORDER BY uploaded_at DESC',[c.id])]);
 let complaint={},aiBrief=null;
 try{complaint=dec(c.complaint_data_enc);}catch{complaint={error:'Could not decrypt. Check APP_ENCRYPTION_KEY.'};}
 try{if(c.ai_brief_enc)aiBrief=dec(c.ai_brief_enc);}catch{aiBrief={error:'Saved AI brief could not be decrypted.'};}
 delete c.complaint_data_enc;delete c.ai_brief_enc;
 await audit(req,'case.view','case',c.id);
 res.json({case:{...c,complaint,ai_brief:aiBrief},events:ev.rows,documents:docs.rows});
});
app.get('/api/staff/documents/:id',auth,async(req,res)=>{const r=await pool.query('SELECT filename,mime_type,content,iv,auth_tag FROM case_documents WHERE id=$1',[req.params.id]);if(!r.rowCount)return res.status(404).json({error:'Document not found.'});const row=r.rows[0];if(!row.iv||!row.auth_tag)return res.status(410).json({error:'This legacy document is not encrypted and is unavailable through this endpoint.'});const data=decryptFile(row);res.setHeader('Content-Type',row.mime_type);res.setHeader('Content-Disposition','attachment; filename="'+row.filename.replace(/[^a-zA-Z0-9._-]/g,'_')+'"');res.send(data);});
app.post('/api/staff/cases/:id/documents',auth,upload.array('evidence',5),async(req,res)=>{const c=await pool.query('SELECT id FROM cases WHERE id=$1 OR reference=$1',[req.params.id]);if(!c.rowCount)return res.status(404).json({error:'Case not found.'});const docs=[];for(const f of(req.files||[])){const ef=encryptFile(f.buffer),r=await pool.query('INSERT INTO case_documents(case_id,filename,mime_type,byte_size,content,iv,auth_tag) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,filename,mime_type,byte_size,uploaded_at',[c.rows[0].id,clean(path.basename(f.originalname),180),f.mimetype,f.size,ef.data,ef.iv,ef.tag]);docs.push(r.rows[0]);}await pool.query('INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,$3,$4,$5)',[c.rows[0].id,req.user.id,'Evidence uploaded',docs.length+' evidence file(s) uploaded.',JSON.stringify({document_ids:docs.map(x=>x.id)})]);await audit(req,'case.documents.upload','case',c.rows[0].id,{count:docs.length});res.status(201).json({documents:docs});});
app.patch('/api/staff/cases/:id',auth,async(req,res)=>{const r=await pool.query('SELECT * FROM cases WHERE id=$1 OR reference=$1',[req.params.id]);if(!r.rowCount)return res.status(404).json({error:'Case not found.'});const c=r.rows[0],sets=[],v=[];for(const f of ['status','priority','assigned_to','due_at'])if(req.body[f]!==undefined){if(f==='status'&&!STATUSES.includes(req.body[f]))continue;if(f==='priority'&&!PRIORITIES.includes(req.body[f]))continue;v.push(req.body[f]||null);sets.push(f+'=$'+v.length);}if(!sets.length)return res.status(400).json({error:'No valid updates supplied.'});sets.push('updated_at=NOW()');if(req.body.status==='Resolved'||req.body.status==='Closed')sets.push('resolved_at=NOW()');v.push(c.id);const u=await pool.query('UPDATE cases SET '+sets.join(',')+' WHERE id=$'+v.length+' RETURNING id,reference,status,priority,assigned_to,updated_at,due_at',v);if(req.body.status&&req.body.status!==c.status){await pool.query('INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,$3,$4,$5)',[c.id,req.user.id,'Status changed','Status changed from '+c.status+' to '+req.body.status+'.',JSON.stringify({from:c.status,to:req.body.status})]);try{const payload=dec(c.complaint_data_enc),to=clean(payload.s1_email||payload.complainant_email,180).toLowerCase();await sendCaseEmail(c.id,to,'Complaint update — '+c.reference,'Your complaint '+c.reference+' has a status update.\n\nPrevious status: '+c.status+'\nCurrent status: '+req.body.status+'\n\nUse your reference on the complaints portal to follow progress. This is an administrative update, not a determination on the merits.');}catch(e){console.error('[status email]',e.message);}}if(req.body.priority&&req.body.priority!==c.priority)await pool.query('INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,$3,$4,$5)',[c.id,req.user.id,'Priority changed','Priority changed from '+c.priority+' to '+req.body.priority+'.',JSON.stringify({from:c.priority,to:req.body.priority})]);await audit(req,'case.update','case',c.id,{fields:Object.keys(req.body)});res.json({case:u.rows[0]});});
app.post('/api/staff/cases/:id/events',auth,async(req,res)=>{const c=await pool.query('SELECT id FROM cases WHERE id=$1 OR reference=$1',[req.params.id]);if(!c.rowCount)return res.status(404).json({error:'Case not found.'});const d=clean(req.body.description,1800);if(!d)return res.status(400).json({error:'Description required.'});const e=await pool.query('INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,$3,$4,$5) RETURNING *',[c.rows[0].id,req.user.id,clean(req.body.event_type||'Officer note',80),d,JSON.stringify({visibility:'internal'})]);await audit(req,'case.event.create','case',c.rows[0].id);res.status(201).json({event:e.rows[0]});});
app.post('/api/staff/cases/:id/ai-brief',auth,async(req,res)=>{
 if(!process.env.GROQ_API_KEY)return res.status(503).json({error:'Groq is not configured. Set GROQ_API_KEY in the server environment.'});
 const r=await pool.query('SELECT id,reference,category,complaint_data_enc FROM cases WHERE id=$1 OR reference=$1',[req.params.id]);
 if(!r.rowCount)return res.status(404).json({error:'Case not found.'});
 const c=r.rows[0],d=dec(c.complaint_data_enc);
 const brief=await askGroq([{role:'system',content:'Prepare a neutral administrative case brief for an authorised case officer. Allegations are not findings. Do not decide liability or sanctions. Identify evidence gaps and fairness checks. Cite no law unless provided.'},{role:'user',content:'Case '+c.reference+'. Intake category: '+c.category+'. Respondent: '+clean(d.s2_adv_fullname,180)+'. Complaint narrative: '+clean(d.s5_complaint_details||d.s5_complaint||d.complaint,6000)+'. Matter: '+clean(d.s3_work_type,300)+'. Prepare headings: Allegations; Facts supplied; Issues for investigation; Evidence mentioned; Missing information; Fair process checks; Suggested next administrative steps.'}]);
 const model=process.env.GROQ_MODEL||'openai/gpt-oss-120b',saved={brief,model,generated_at:new Date().toISOString()};
 await pool.query('UPDATE cases SET ai_brief_enc=$1,updated_at=NOW() WHERE id=$2',[enc(saved),c.id]);
 await pool.query('INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,$3,$4,$5)',[c.id,req.user.id,'AI brief generated','Encrypted AI-assisted case brief saved for officer review.',JSON.stringify({model})]);
 await audit(req,'case.ai_brief','case',c.id);
 res.json({brief,model,disclaimer:'AI working aid only. Not a finding, legal opinion or determination; officer verification is required.'});
});
app.get('/api/staff/notifications',auth,roles('admin'),async(req,res)=>{
 const allowed=['queued','sending','failed','sent'],status=allowed.includes(req.query.status)?req.query.status:'failed';
 const r=await pool.query('SELECT id,case_id,recipient,subject,status,attempts,next_attempt_at,last_error,created_at,sent_at FROM notifications WHERE channel=$1 AND status=$2 ORDER BY created_at DESC LIMIT 100',['email',status]);
 res.json({notifications:r.rows});
});
app.post('/api/staff/notifications/:id/retry',auth,roles('admin'),async(req,res)=>{
 const r=await pool.query("UPDATE notifications SET status='queued',attempts=0,next_attempt_at=NOW(),last_error=NULL,updated_at=NOW() WHERE id=$1 AND channel='email' AND status='failed' RETURNING id,case_id,recipient,subject,body",[req.params.id]);
 if(!r.rowCount)return res.status(409).json({error:'Only failed email notifications can be manually retried.'});
 const n=r.rows[0];
 await audit(req,'notification.retry','notification',n.id);
 const result=await sendCaseEmail(n.case_id,n.recipient,n.subject,n.body,n.id);
 res.status(202).json({notification:{id:n.id,status:result.sent?'sent':'queued'},delivery:result});
});
app.get('/api/staff/directory',auth,async(req,res)=>{const r=await pool.query('SELECT id,full_name,role FROM staff_users WHERE active=TRUE ORDER BY full_name');res.json({users:r.rows});});
app.get('/api/staff/users',auth,roles('admin'),async(req,res)=>{const r=await pool.query('SELECT id,full_name,email,role,active,created_at FROM staff_users ORDER BY full_name');res.json({users:r.rows});});
app.post('/api/staff/users',auth,roles('admin'),async(req,res)=>{const n=clean(req.body.name,150),e=clean(req.body.email,180).toLowerCase(),p=String(req.body.password||''),role=req.body.role;if(!n||!e||p.length<12||!['admin','officer','investigator','reviewer'].includes(role))return res.status(400).json({error:'Name, email, role and password (12+ characters) required.'});try{const r=await pool.query('INSERT INTO staff_users(full_name,email,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id,full_name,email,role,active',[n,e,await bcrypt.hash(p,12),role]);await audit(req,'staff.create','user',r.rows[0].id);res.status(201).json({user:r.rows[0]});}catch(x){if(x.code==='23505')return res.status(409).json({error:'Email already exists.'});throw x;}});
app.get('/api/public/statistics',async(req,res)=>{try{const [a,b,c]=await Promise.all([pool.query("SELECT COUNT(*)::int total,COUNT(*) FILTER(WHERE status='Resolved')::int resolved,COUNT(*) FILTER(WHERE status NOT IN ('Resolved','Closed'))::int active FROM cases"),pool.query('SELECT category,COUNT(*)::int count FROM cases GROUP BY category HAVING COUNT(*)>=3 ORDER BY count DESC'),pool.query("SELECT TO_CHAR(date_trunc('month',received_at),'Mon YYYY') month,COUNT(*)::int count FROM cases WHERE received_at>=NOW()-INTERVAL '12 months' GROUP BY 1,date_trunc('month',received_at) ORDER BY date_trunc('month',received_at)")]);res.json({totals:a.rows[0],categories:b.rows,monthly:c.rows,privacy:'Aggregated statistics only; personal identities are not published.'});}catch(e){console.error('[public statistics]',e.message);res.status(503).json({error:'Statistics are temporarily unavailable.'});}});
app.get('/staff',(req,res)=>res.sendFile(path.join(__dirname,'staff.html')));app.get('/api/*',(req,res)=>res.status(404).json({error:'API route not found.'}));app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'index.html')));app.use((err,req,res,next)=>{console.error(err);const invalidFile=err.message?.startsWith('Only PDF')||err.message?.startsWith('ID scans must be');const status=err.code==='LIMIT_FILE_SIZE'?413:err.code==='LIMIT_FILE_COUNT'||invalidFile?400:500;res.status(status).json({error:status===413?'Each evidence or ID image must be within the upload size limit.':status===400?(err.message||'Invalid upload.'): 'Unexpected server error.'});});
init().then(()=>{startEmailQueueWorker();app.listen(process.env.PORT||3000,()=>console.log('Legal Integrity System listening; Groq '+(process.env.GROQ_API_KEY?'enabled':'not configured')+'; email queue '+(process.env.BREVO_API_KEY&&process.env.BREVO_SENDER_EMAIL?'enabled':'waiting for Brevo configuration')));}).catch(e=>{console.error('Startup failed:',e);process.exit(1);});
process.on('SIGTERM',async()=>{await pool.end();process.exit(0);});
