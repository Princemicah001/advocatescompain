'use strict';

module.exports=function registerWhatsAppBot({
 app,pool,auth,roles,clean,enc,dec,queueEmailNotification,sendCaseEmail,audit,
 operationalScores,fallback,hashSecret
}){
 const accessToken=process.env.WHATSAPP_ACCESS_TOKEN||process.env.WA_ACCESS_TOKEN||process.env.CLOUD_API_ACCESS_TOKEN||'';
 const phoneNumberId=process.env.WHATSAPP_PHONE_NUMBER_ID||process.env.WA_PHONE_NUMBER_ID||'';
 const verifyToken=process.env.WHATSAPP_VERIFY_TOKEN||process.env.WA_VERIFY_TOKEN||process.env.WEBHOOK_VERIFICATION_TOKEN||'';
 const appSecret=process.env.META_APP_SECRET||process.env.WHATSAPP_APP_SECRET||process.env.WA_APP_SECRET||'';
 const apiVersion=String(process.env.WHATSAPP_API_VERSION||process.env.WA_GRAPH_API_VERSION||'v27.0').trim();
 const pollMs=Math.max(1500,Math.min(30000,Number(process.env.WHATSAPP_WORKER_POLL_MS)||3500));
 const publicUrl=String(process.env.PUBLIC_APP_URL||'https://advocatescomplain.lexshub.xyz').replace(/\/+$/,'');
 const configured=()=>!!(accessToken&&phoneNumberId&&verifyToken&&appSecret&&/^v\d+\.\d+$/.test(apiVersion));
 const supportedStates=new Set(['menu','consent','name','email','county','town','relationship','advocate','firm','work','narrative','remedy','representative','representative_name','representative_authority','confirm','track_reference','handoff_message']);
 const PUBLIC_EVENTS=['Complaint received','Case assigned','Status changed','Public update','Advocate response','Commission response','Next steps','Public request submitted','Public response'];
 const CATEGORIES=['Professional misconduct','Negligence / incompetence','Misappropriation of client funds','Conflict of interest','Failure to communicate','Delay / failure to act','Overcharging / fee dispute','Breach of undertaking','Other'];
 let workerRunning=false,workerTimer=null;

 const crypto=require('node:crypto');
 function safeEqual(left,right){
  const a=Buffer.from(String(left||'')),b=Buffer.from(String(right||''));
  return a.length===b.length&&a.length>0&&crypto.timingSafeEqual(a,b);
 }
 function phoneHash(phone){
  return crypto.createHmac('sha256',String(hashSecret||'')).update('acc-wa-phone:'+String(phone)).digest('hex');
 }
 function normalisePhone(value){
  let digits=String(value||'').replace(/\D/g,'');
  if(digits.startsWith('00'))digits=digits.slice(2);
  if(digits.startsWith('0'))digits='254'+digits.slice(1);
  else if((digits.length===9)&&(digits.startsWith('7')||digits.startsWith('1')))digits='254'+digits;
  return digits;
 }
 function verificationPayloadValid(req){
  if(!appSecret||!req.rawBody)return false;
  const header=String(req.get('X-Hub-Signature-256')||'');
  if(!/^sha256=[a-f0-9]{64}$/i.test(header))return false;
  const expected=crypto.createHmac('sha256',appSecret).update(req.rawBody).digest('hex');
  return safeEqual(header.slice(7).toLowerCase(),expected.toLowerCase());
 }
 function extractMessagePayload(message,profileName){
  const interactive=message.interactive||{};
  let text=message.text?.body||message.button?.text||interactive.button_reply?.title||interactive.list_reply?.title||'';
  let choice=interactive.button_reply?.id||interactive.list_reply?.id||message.button?.payload||'';
  return{
   from:String(message.from||''),
   id:String(message.id||''),
   type:String(message.type||'unknown'),
   text:clean(text,6000),
   choice:clean(choice,80),
   profileName:clean(profileName,120),
   timestamp:Number(message.timestamp)||Math.floor(Date.now()/1000)
  };
 }
 async function graphSend(phone,body,phoneHashValue){
  if(!configured())throw new Error('WhatsApp Cloud API is not configured on the server.');
  const window=await pool.query('SELECT last_inbound_at FROM whatsapp_conversations WHERE phone_hash=$1',[phoneHashValue]);
  if(!window.rowCount||!window.rows[0].last_inbound_at||Date.now()-new Date(window.rows[0].last_inbound_at).getTime()>24*60*60*1000){
   return{sent:false,windowClosed:true,reason:'The 24-hour WhatsApp customer-service window has closed.'};
  }
  const response=await fetch('https://graph.facebook.com/'+apiVersion+'/'+encodeURIComponent(phoneNumberId)+'/messages',{
   method:'POST',
   headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},
   body:JSON.stringify(body),
   signal:AbortSignal.timeout(15000)
  });
  const result=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error('Meta WhatsApp API '+response.status+': '+clean(result.error?.message||'Message delivery failed.',300));
  return{sent:true,messageId:result.messages?.[0]?.id||null,result};
 }
 async function sendText(phone,phoneHashValue,text){
  const message=clean(text,3800);
  return graphSend(phone,{messaging_product:'whatsapp',recipient_type:'individual',to:phone,type:'text',text:{preview_url:false,body:message}},phoneHashValue);
 }
 async function sendButtons(phone,phoneHashValue,body,buttons){
  const selected=buttons.slice(0,3).map(item=>({type:'reply',reply:{id:item.id,title:item.title.slice(0,20)}}));
  try{
   return await graphSend(phone,{messaging_product:'whatsapp',recipient_type:'individual',to:phone,type:'interactive',interactive:{type:'button',body:{text:clean(body,1024)},action:{buttons:selected}}},phoneHashValue);
  }catch(error){
   console.warn('[WhatsApp interactive fallback]',clean(error.message,200));
   const fallbackText=body+'\n\n'+buttons.map((item,index)=>(index+1)+'. '+item.title).join('\n')+'\nReply with the number.';
   return sendText(phone,phoneHashValue,fallbackText);
  }
 }
 async function sendMenu(phone,hash){
  return sendButtons(phone,hash,
   'Welcome to the Advocates Complaints Commission digital assistance service. What would you like to do?',
   [{id:'file',title:'File a complaint'},{id:'track',title:'Track a complaint'},{id:'human',title:'Human assistance'}]
  );
 }
 async function loadConversation(phone,hash,messageId,timestamp){
  const inserted=await pool.query(
   "INSERT INTO whatsapp_conversations(phone_hash,phone_enc,state_enc,last_inbound_at,last_message_id) VALUES($1,$2,$3,to_timestamp($4),$5) ON CONFLICT(phone_hash) DO UPDATE SET phone_enc=EXCLUDED.phone_enc,last_inbound_at=GREATEST(whatsapp_conversations.last_inbound_at,EXCLUDED.last_inbound_at),last_message_id=EXCLUDED.last_message_id,status='active',updated_at=NOW() RETURNING phone_hash,phone_enc,state_enc,last_inbound_at,status",
   [hash,enc({phone}),enc({step:'menu'}),Math.max(1,Number(timestamp)||Math.floor(Date.now()/1000)),messageId]
  );
  const row=inserted.rows[0];
  let state={step:'menu'};
  try{const saved=dec(row.state_enc);if(saved&&supportedStates.has(saved.step))state=saved;}catch{}
  return{row,state};
 }
 async function saveConversation(hash,state,status='active'){
  await pool.query('UPDATE whatsapp_conversations SET state_enc=$2,status=$3,updated_at=NOW() WHERE phone_hash=$1',[hash,enc(state),status]);
 }
 async function findCaseForWhatsApp(reference,phone){
  const ref=String(reference||'').trim().toUpperCase();
  if(!/^(?:ACC-\d{4}-[A-F0-9]{16,32}|DEMO-ACC-\d{4}-\d{4}-[A-F0-9]{24})$/.test(ref))return null;
  const found=await pool.query('SELECT id,reference,status,category,county,complaint_data_enc,is_demo_data FROM cases WHERE reference=$1 AND is_demo_data=FALSE',[ref]);
  if(!found.rowCount)return null;
  let data={};try{data=dec(found.rows[0].complaint_data_enc)||{};}catch{return null;}
  if(!normalisePhone(data.s1_mobile||data.complainant_mobile)||normalisePhone(data.s1_mobile||data.complainant_mobile)!==normalisePhone(phone))return{mismatch:true};
  return{row:found.rows[0],data};
 }
 async function showTrackedCase(phone,hash,reference){
  const match=await findCaseForWhatsApp(reference,phone);
  if(!match){
   await sendText(phone,hash,'I could not find a complaint linked to that reference and this WhatsApp number. For privacy, detailed tracking is available on the portal after email verification: '+publicUrl+'/track');
   return;
  }
  if(match.mismatch){
   await sendText(phone,hash,'For privacy, this WhatsApp number does not match the contact number recorded on that complaint. You can still use the secure tracking portal, which verifies access using the email address on the case: '+publicUrl+'/track');
   return;
  }
  const row=match.row;
  const events=await pool.query('SELECT event_type,description,created_at FROM case_events WHERE case_id=$1 AND event_type=ANY($2::text[]) ORDER BY created_at ASC LIMIT 8',[row.id,PUBLIC_EVENTS]);
  const lines=events.rows.map(item=>'• '+new Date(item.created_at).toLocaleDateString('en-KE')+': '+clean(item.description,220));
  const response='Complaint '+row.reference+'\nCurrent recorded status: '+row.status+'\nCategory: '+row.category+'\nCounty: '+(row.county||'Not recorded')+
   '\n\nPublic case updates:\n'+(lines.join('\n')||'No public case updates have been published yet.')+
   '\n\nThis is a summary of recorded public information only. It is not a finding on the complaint. Keep your reference private.\nDetailed tracking: '+publicUrl+'/track';
  await sendText(phone,hash,response);
 }
 function faqAnswer(text){
  const q=String(text||'').toLowerCase();
  if(/\b(what|which).{0,30}(commission|acc|complaint)|jurisdiction|scope|handle/.test(q)){
   return'The Commission receives and considers complaints relating to advocates. The Commission process may include review, requests for information, investigation, reconciliation or referral where applicable. The Commission decides the appropriate procedural steps; this chatbot does not decide whether an advocate has committed misconduct.';
  }
  if(/how (long|much time)|timeline|deadline|when.*finish/.test(q)){
   return'The time required depends on the issues, records and procedural steps in the particular matter. This service does not invent or promise a completion deadline. Use your reference to check published progress updates.';
  }
  if(/document|evidence|attach|upload|id number|national id|passport/.test(q)){
   return'Please do not send identity-card numbers, passport numbers, bank details or evidence documents in this chat. Use the secure complaint portal to provide identity particulars and upload supporting documents: '+publicUrl+'/';
  }
  if(/legal advice|advise me|what should i do|represent/.test(q)){
   return'This chatbot provides administrative information and filing assistance, not legal advice or legal representation. It cannot assess the merits of a dispute or determine an advocate’s liability. For personal legal advice, consult an independent qualified advocate.';
  }
  if(/fee|cost|charge|payment/.test(q)){
   return'This chatbot does not collect payments or charge a filing fee. Please verify any payment instruction directly with the Commission through its published official contact channels. Do not send money or payment credentials to this bot.';
  }
  if(/privacy|data|secure|personal information/.test(q)){
   return'Information you submit through this WhatsApp service is transmitted through Meta’s WhatsApp Business Platform and saved in the ACC case system where needed to handle your request. The system encrypts saved complaint and conversation details. Do not send ID numbers, passwords, PINs, bank credentials or documents in this chat. You may use the web portal for secure document submission.';
  }
  return null;
 }
 async function queueHandoff(phone,hash,message,profileName,sourceMessageId){
  let caseId=null,reference=null;
  const match=String(message).match(/(?:ACC-\d{4}-[A-F0-9]{16,32}|DEMO-ACC-\d{4}-\d{4}-[A-F0-9]{24})/i);
  if(match){
   const found=await findCaseForWhatsApp(match[0],phone);
   if(found&&!found.mismatch){caseId=found.row.id;reference=found.row.reference;}
  }
  const client=await pool.connect();let mail=null,saved,created=false;
  try{
   await client.query('BEGIN');
   saved=await client.query('INSERT INTO whatsapp_handoffs(phone_hash,phone_enc,request_enc,case_id,status,source_message_id) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(source_message_id) DO NOTHING RETURNING id,created_at',
    [hash,enc({phone}),enc({message,profileName}),caseId,'Open',sourceMessageId]);
   if(saved.rowCount)created=true;
   else saved=await client.query('SELECT id,created_at FROM whatsapp_handoffs WHERE source_message_id=$1',[sourceMessageId]);
   const recipient=clean(process.env.COMMISSION_NOTIFICATION_EMAIL||process.env.ADMIN_EMAIL,180).toLowerCase();
   if(created&&recipient&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)){
    mail=await queueEmailNotification(client,caseId,recipient,'New WhatsApp assistance request',
     'A new human-assistance request has been received through the ACC WhatsApp service.\nRequest ID: '+saved.rows[0].id+(reference?'\nComplaint: '+reference:'')+'\nReview it in the Operations workspace under WhatsApp inbox.');
   }
   await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error;}
  finally{client.release();}
  if(mail){
   try{await sendCaseEmail(caseId,clean(process.env.COMMISSION_NOTIFICATION_EMAIL||process.env.ADMIN_EMAIL,180).toLowerCase(),'New WhatsApp assistance request','A new human-assistance request is available in the Operations workspace. Request ID: '+saved.rows[0].id,mail.rows[0].id);}
   catch(error){console.error('[WhatsApp handoff email]',clean(error.message,200));}
  }
  await sendText(phone,hash,'Your request for human assistance has been recorded. Reference: '+saved.rows[0].id+'. A Commission team member can review it in the staff Operations workspace. This is not an emergency or legal-advice channel. You may type MENU to return to the main options.');
 }
 function nextPrompt(step){
  const prompts={
   name:'Please enter your full legal name as you would on the complaint form.',
   email:'What email address should receive the complaint acknowledgement and future notices?',
   county:'Which county are you filing from? Enter the county name.',
   town:'What town or locality should we record?',
   relationship:'What is your relationship to the advocate? Reply 1 for current client, 2 for former client, 3 for opposing advocate, or 4 for other.',
   advocate:'Enter the advocate’s full name. Include “Adv.” where known.',
   firm:'Enter the law firm name, or reply SKIP if you do not know it.',
   work:'What legal work did you instruct the advocate to handle? (For example: conveyancing, succession, litigation or a commercial matter.)',
   narrative:'Describe what happened, in date order if possible. Include what you instructed, what you expected, what the advocate did or did not do, and what followed. Please provide at least 30 characters. Do not include ID numbers, passwords, bank details or other people’s unnecessary private information.',
   remedy:'What would you like the Commission to consider as a remedy? You may reply SKIP.',
   representative:'Are you filing for yourself or on behalf of another person? Reply 1 for myself or 2 for another person.',
   representative_name:'Enter the full name of the person on whose behalf you are filing.',
   representative_authority:'Briefly state your relationship to that person and the status of their written authority.'
  };
  return prompts[step]||'Please review the complaint summary in the next message. Reply YES to submit, EDIT to restart, or CANCEL to discard this draft.';
 }
 function preview(state){
  const d=state.data||{};
  return'Please review your complaint details:\n\nName: '+d.s1_fullname+'\nEmail: '+d.s1_email+'\nCounty / town: '+d.s1_county+' / '+d.s1_town+
   '\nAdvocate: '+d.s2_adv_fullname+'\nFirm: '+(d.s2_firm_name||'Not supplied')+'\nRelationship: '+(d.s2_relationship||'Not supplied')+ '\nRepresentative: '+(d.s1_on_behalf==='YES'?(d.s1_behalf_name_address||'Name not recorded'):'No')+
   '\nLegal work: '+d.s3_work_type+'\nFiling for another person: '+(d.s1_on_behalf==='YES'?'Yes':'No')+
   '\n\nComplaint summary:\n'+clean(d.s5_complaint_details,700)+
   '\n\nReply YES to submit this complaint to the ACC case system, or CANCEL to discard this draft. Reply EDIT to restart the details.';
 }
 async function createComplaint(phone,hash,state){
  const d=state.data||{},narrative=clean(d.s5_complaint_details,6000);
  const ai=typeof fallback==='function'?fallback(d):{category:'Other',priority:'Normal',summary:clean(narrative,280),confidence:.3,ai_available:false};
  const ref='ACC-'+new Date().getFullYear()+'-'+crypto.randomBytes(16).toString('hex').toUpperCase();
  const submissionKey=state.draftId||crypto.randomUUID();
  const client=await pool.connect();
  let result,complainantNotice=null,adminNotice=null;
  try{
   await client.query('BEGIN');
   const existing=await client.query('SELECT id,reference,status,priority,category,received_at FROM cases WHERE submission_key=$1 FOR UPDATE',[submissionKey]);
   if(existing.rowCount){
    result=existing.rows[0];
   }else{
    const insert=await client.query('INSERT INTO cases(reference,category,county,advocate_name,firm_name,status,priority,summary,complaint_data_enc,ai_analysis,submission_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id,reference,status,priority,category,received_at',
     [ref,ai.category||'Other',clean(d.s1_county,100)||null,clean(d.s2_adv_fullname,180),clean(d.s2_firm_name,180)||null,'Received',ai.priority||'Normal',clean(narrative,280),enc(d),JSON.stringify({...ai,source:'whatsapp',ai_available:false}),submissionKey]);
    result=insert.rows[0];
    await client.query("INSERT INTO case_events(case_id,event_type,description,metadata) VALUES($1,'Complaint received','Complaint submitted through the WhatsApp assistance service.',$2)",
     [result.id,JSON.stringify({source:'whatsapp',channel:'whatsapp',reference:result.reference,consent_recorded:true})]);
    await client.query("INSERT INTO case_tasks(case_id,title,description,task_type,stage,priority) VALUES ($1,'Completeness and jurisdiction review','Review the WhatsApp intake and confirm any missing particulars through the appropriate Commission process.','intake','Intake',$2),($1,'Evidence register review','Check whether the complainant needs to provide supporting documents through the secure portal.','evidence','Intake',$2),($1,'Respondent particulars verification','Verify respondent and firm particulars against reliable records.','verification','Intake',$2)",[result.id,ai.priority||'Normal']);
    const score=operationalScores(result,d,[]);
    await client.query('INSERT INTO case_scores(case_id,urgency_score,complexity_score,completeness_score,evidence_readiness_score,processing_risk_score,overall_score,rationale) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
     [result.id,score.urgency_score,score.complexity_score,score.completeness_score,score.evidence_readiness_score,score.processing_risk_score,score.overall_score,JSON.stringify(score.rationale)]);
    const receipt='Dear '+clean(d.s1_fullname,180)+',\n\nYour complaint has been received through the ACC WhatsApp assistance service.\n\nYour complaint reference is: '+result.reference+'\n\nTrack published updates at: '+publicUrl+'/track\n\nPlease keep this reference private. Submission is not a finding that the allegations are established. You may be contacted if further information is required.';
    const notice=await queueEmailNotification(client,result.id,clean(d.s1_email,180).toLowerCase(),'Complaint received — '+result.reference,receipt);
    complainantNotice={id:notice.rows[0].id,to:clean(d.s1_email,180).toLowerCase(),body:receipt};
    const adminEmail=clean(process.env.COMMISSION_NOTIFICATION_EMAIL||process.env.ADMIN_EMAIL,180).toLowerCase();
    if(adminEmail&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail)&&adminEmail!==clean(d.s1_email,180).toLowerCase()){
     const adminBody='A new complaint was submitted through WhatsApp.\nReference: '+result.reference+'\nCounty: '+clean(d.s1_county,100)+'\nCategory: '+clean(ai.category||'Other',100)+'\nInitial priority: '+clean(ai.priority||'Normal',30)+'\n\nReview and assign the complaint through the staff case-management workspace. Any triage is advisory; allegations are not findings.';
     const notice=await queueEmailNotification(client,result.id,adminEmail,'New WhatsApp complaint — '+result.reference,adminBody);
     adminNotice={id:notice.rows[0].id,to:adminEmail,body:adminBody};
    }
   }
   await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');throw error;}
  finally{client.release();}
  if(complainantNotice){
   try{await sendCaseEmail(result.id,complainantNotice.to,'Complaint received — '+result.reference,complainantNotice.body,complainantNotice.id);}
   catch(error){console.error('[WhatsApp complaint receipt]',clean(error.message,200));}
  }
  if(adminNotice){
   try{await sendCaseEmail(result.id,adminNotice.to,'New WhatsApp complaint — '+result.reference,adminNotice.body,adminNotice.id);}
   catch(error){console.error('[WhatsApp admin notice]',clean(error.message,200));}
  }
  state.step='menu';state.draftId=null;state.data={};state.lastReference=result.reference;
  await saveConversation(hash,state,'active');
  await sendText(phone,hash,'Your complaint has been recorded in the ACC case system.\n\nReference: '+result.reference+'\nStatus: Received\n\nA receipt will be sent to '+clean(d.s1_email,180)+'. Track published progress at '+publicUrl+'/track\n\nKeep your reference private. The submission is recorded for review; it is not a finding that the allegations are proved.\n\nType MENU to see the available services.');
 }
 async function handleMessage(payload){
  const phone=String(payload.from||'').replace(/\D/g,'');
  if(!/^\d{8,20}$/.test(phone)||!payload.id)return;
  const hash=phoneHash(phone),{state}=await loadConversation(phone,hash,payload.id);
  const message=String(payload.text||'').trim(),choice=String(payload.choice||'').trim().toLowerCase(),input=(choice||message).trim(),lower=input.toLowerCase();
  if(!message&&!choice){
   await sendText(phone,hash,'I can currently process text and menu selections only. Please do not send ID images, passports or evidence documents here. Use the secure portal: '+publicUrl+'/');
   return;
  }
  if(lower==='help'){
   const answer=faqAnswer(message)||'I can help you file a complaint, track published progress or request human assistance. Type MENU to see the available options.';
   await sendText(phone,hash,answer+'\\n\\n'+(state.step==='menu'?'Type MENU to see the main options.':nextPrompt(state.step)));
   return;
  }
  if(['menu','start','hi','hello','hey'].includes(lower)){
   state.step='menu';state.data={};state.draftId=null;await saveConversation(hash,state,'active');await sendMenu(phone,hash);return;
  }
  if(['cancel','stop','discard'].includes(lower)){
   state.step='menu';state.data={};state.draftId=null;await saveConversation(hash,state,'active');
   await sendText(phone,hash,'Your unfinished WhatsApp draft has been discarded. Any complaint already submitted remains in the ACC case system. Type MENU to continue.');
   return;
  }
  if(state.step==='menu'){
   const faq=faqAnswer(message);
   if(faq){await sendText(phone,hash,faq+'\n\nType MENU to choose a service.');return;}
   if(['1','file','complaint','submit','file complaint'].includes(lower)){
    state.step='consent';state.data={s1_mobile:'+'+phone,s1_on_behalf:'NO',intake_channel:'whatsapp',whatsapp_consent:false};
    state.draftId=crypto.randomUUID();await saveConversation(hash,state);
    await sendText(phone,hash,'Before we begin: this chat can collect the basic information needed to lodge a complaint. By replying AGREE, you ask the ACC system to store these details for complaint intake. Messages are transmitted through Meta’s WhatsApp Business Platform. Saved complaint and conversation details are encrypted in the ACC system. Do not send ID/passport numbers, passwords, PINs, bank details or evidence documents here. Use the secure portal for identity particulars and attachments: '+publicUrl+'/. This chatbot provides administrative filing support, not legal advice. Reply AGREE to continue or NO to return to the menu.');
    return;
   }
   if(['2','track','status','track complaint'].includes(lower)){
    state.step='track_reference';await saveConversation(hash,state);
    await sendText(phone,hash,'Please enter the complaint reference (for example ACC-2026- followed by the reference code). For privacy, I can only show public progress when this WhatsApp number matches the number recorded on that complaint.');return;
   }
   if(['3','human','person','agent','support','human assistance'].includes(lower)){
    state.step='handoff_message';await saveConversation(hash,state);
    await sendText(phone,hash,'Please briefly describe the assistance you need. Include a complaint reference if you have one. Do not send ID numbers, passwords, payment credentials or documents.');return;
   }
   await sendMenu(phone,hash);return;
  }
  if(state.step==='consent'){
   if(['agree','yes','i agree'].includes(lower)){
    state.data.whatsapp_consent=true;state.data.whatsapp_consent_at=new Date().toISOString();state.step='name';
    await saveConversation(hash,state);await sendText(phone,hash,nextPrompt(state.step));return;
   }
   if(['no','decline'].includes(lower)){
    state.step='menu';state.data={};state.draftId=null;await saveConversation(hash,state);
    await sendText(phone,hash,'No complaint details have been collected. You can use the online portal instead: '+publicUrl+'/ . Type MENU if you want another service.');return;
   }
   await sendText(phone,hash,'Please reply AGREE to continue or NO to return to the menu.');return;
  }
  if(state.step==='track_reference'){
   const ref=message.toUpperCase().replace(/\s+/g,'');
   if(!/^(?:ACC-\d{4}-[A-F0-9]{16,32}|DEMO-ACC-\d{4}-\d{4}-[A-F0-9]{24})$/.test(ref)){
    await sendText(phone,hash,'That reference format does not look right. Please send the full reference or type MENU.');return;
   }
   await showTrackedCase(phone,hash,ref);state.step='menu';await saveConversation(hash,state);return;
  }
  if(state.step==='handoff_message'){
   if(message.length<5){await sendText(phone,hash,'Please add a little more detail (at least five characters), or type CANCEL.');return;}
   await queueHandoff(phone,hash,message,payload.profileName,payload.id);
   state.step='menu';await saveConversation(hash,state);return;
  }
  if(!state.data)state.data={s1_mobile:'+'+phone,s1_on_behalf:'NO',intake_channel:'whatsapp',whatsapp_consent:true};
  if(state.step==='name'){
   if(message.length<3){await sendText(phone,hash,'Please enter your full name (at least three characters).');return;}
   state.data.s1_fullname=clean(message,180);state.step='email';
  }else if(state.step==='email'){
   const email=message.toLowerCase();
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){await sendText(phone,hash,'That email address does not look valid. Please enter a valid email address.');return;}
   state.data.s1_email=clean(email,180);state.step='county';
  }else if(state.step==='county'){
   if(message.length<2){await sendText(phone,hash,'Please enter the county name.');return;}
   state.data.s1_county=clean(message,100);state.step='town';
  }else if(state.step==='town'){
   if(message.length<2){await sendText(phone,hash,'Please enter a town or locality.');return;}
   state.data.s1_town=clean(message,100);state.step='relationship';
  }else if(state.step==='relationship'){
   const mapping={'1':'I AM A CLIENT','client':'I AM A CLIENT','2':'I AM A FORMER CLIENT','former client':'I AM A FORMER CLIENT','3':'I AM AN OPPOSING ADVOCATE','opposing advocate':'I AM AN OPPOSING ADVOCATE','4':'OTHER','other':'OTHER'};
   const relationship=mapping[lower];
   if(!relationship){await sendText(phone,hash,'Reply 1 for current client, 2 for former client, 3 for opposing advocate, or 4 for other.');return;}
   state.data.s2_relationship=relationship;state.step='advocate';
  }else if(state.step==='advocate'){
   if(message.length<3){await sendText(phone,hash,'Please enter the advocate’s full name.');return;}
   state.data.s2_adv_fullname=clean(message,180);state.step='firm';
  }else if(state.step==='firm'){
   state.data.s2_firm_name=['skip','unknown','not known'].includes(lower)?'':clean(message,180);state.step='work';
  }else if(state.step==='work'){
   if(message.length<3){await sendText(phone,hash,'Please describe the legal work (or type “not sure”).');return;}
   state.data.s3_work_type=clean(message,300);state.step='narrative';
  }else if(state.step==='narrative'){
   if(message.length<30){await sendText(phone,hash,'Please provide at least 30 characters so the Commission can understand what happened. Include dates where possible.');return;}
   state.data.s5_complaint_details=clean(message,6000);state.step='remedy';
  }else if(state.step==='remedy'){
   state.data.s6_remedy=['skip','none','not sure'].includes(lower)?[]:[clean(message,800)];
   state.data.s1_on_behalf='NO';state.step='representative';
  }else if(state.step==='representative'){
   if(['1','myself','me'].includes(lower)){state.data.s1_on_behalf='NO';state.step='confirm';}
   else if(['2','another person','on behalf'].includes(lower)){state.data.s1_on_behalf='YES';state.step='representative_name';}
   else{await sendText(phone,hash,'Reply 1 if you are filing for yourself or 2 if you are filing on behalf of someone else.');return;}
  }else if(state.step==='representative_name'){
   if(message.length<3){await sendText(phone,hash,'Please enter the other person’s full name.');return;}
   state.data.s1_behalf_name_address=clean(message,250);state.step='representative_authority';
  }else if(state.step==='representative_authority'){
   if(message.length<5){await sendText(phone,hash,'Please describe your relationship and the status of written authority.');return;}
   state.data.s1_behalf_reason=clean(message,500);state.step='confirm';
  }else if(state.step==='confirm'){
   if(['edit','restart'].includes(lower)){
    state.data={s1_mobile:'+'+phone,s1_on_behalf:'NO',intake_channel:'whatsapp',whatsapp_consent:true,whatsapp_consent_at:state.data.whatsapp_consent_at};
    state.step='name';state.draftId=crypto.randomUUID();await saveConversation(hash,state);
    await sendText(phone,hash,'Let us restart the details. '+nextPrompt('name'));return;
   }
   if(['yes','submit','confirm'].includes(lower)){await createComplaint(phone,hash,state);return;}
   await sendText(phone,hash,'Reply YES to lodge the complaint, EDIT to restart the details, or CANCEL to discard this unfinished draft.');return;
  }else{
   state.step='menu';state.data={};state.draftId=null;await saveConversation(hash,state);await sendMenu(phone,hash);return;
  }
  await saveConversation(hash,state);
  await sendText(phone,hash,nextPrompt(state.step));
  if(state.step==='confirm')await sendText(phone,hash,preview(state));
 }
 async function processInboxMessage(row){
  const payload=dec(row.payload_enc);
  await handleMessage(payload);
  await pool.query("UPDATE whatsapp_inbox SET status='processed',payload_enc=NULL,processed_at=NOW(),updated_at=NOW(),last_error=NULL WHERE message_id=$1",[row.message_id]);
 }
 async function processQueue(){
  if(workerRunning||!configured())return;
  workerRunning=true;let lockClient=null,locked=false;
  try{
   lockClient=await pool.connect();
   const lock=await lockClient.query("SELECT pg_try_advisory_lock(hashtext('acc-whatsapp-bot-worker')::bigint) locked");
   locked=!!lock.rows[0]?.locked;
   if(!locked)return;
   await lockClient.query("UPDATE whatsapp_inbox SET status=CASE WHEN attempts>=5 THEN 'failed' ELSE 'queued' END,updated_at=NOW(),last_error=COALESCE(last_error,'Previous processing interrupted.') WHERE status='processing' AND updated_at<NOW()-INTERVAL '5 minutes'");
   for(let i=0;i<10;i++){
    const result=await lockClient.query("SELECT message_id,payload_enc,attempts FROM whatsapp_inbox WHERE status='queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED");
    if(!result.rowCount)break;
    const row=result.rows[0];
    await lockClient.query("UPDATE whatsapp_inbox SET status='processing',attempts=attempts+1,updated_at=NOW() WHERE message_id=$1",[row.message_id]);
    try{
     await processInboxMessage(row);
    }catch(error){
     const attempts=Number(row.attempts||0)+1;
     await lockClient.query("UPDATE whatsapp_inbox SET status=$2,last_error=$3,updated_at=NOW(),payload_enc=CASE WHEN $2='failed' THEN NULL ELSE payload_enc END WHERE message_id=$1",
      [row.message_id,attempts>=5?'failed':'queued',clean(error.message,300)]);
     console.error('[WhatsApp bot message]',clean(error.message,220));
    }
   }
  }catch(error){console.error('[WhatsApp queue worker]',clean(error.message,220));}
  finally{
   if(lockClient&&locked){try{await lockClient.query("SELECT pg_advisory_unlock(hashtext('acc-whatsapp-bot-worker')::bigint)");}catch{}}
   if(lockClient)lockClient.release();
   workerRunning=false;
  }
 }
 function startWorker(){
  if(!configured()){console.log('[WhatsApp bot] Not started: required Meta credentials are missing.');return null;}
  if(workerTimer)return workerTimer;
  processQueue().catch(error=>console.error('[WhatsApp queue startup]',clean(error.message,220)));
  workerTimer=setInterval(()=>processQueue().catch(error=>console.error('[WhatsApp queue poll]',clean(error.message,220))),pollMs);
  if(typeof workerTimer.unref==='function')workerTimer.unref();
  console.log('[WhatsApp bot] Cloud API webhook and conversation worker configured.');
  return workerTimer;
 }

 app.get('/api/whatsapp/webhook',(req,res)=>{
  if(!verifyToken)return res.status(503).type('text/plain').send('WhatsApp webhook verification is not configured.');
  const mode=String(req.query['hub.mode']||''),token=String(req.query['hub.verify_token']||''),challenge=String(req.query['hub.challenge']||'');
  if(mode==='subscribe'&&safeEqual(token,verifyToken))return res.status(200).type('text/plain').send(challenge);
  return res.sendStatus(403);
 });
 app.post('/api/whatsapp/webhook',async(req,res)=>{
  if(!configured())return res.sendStatus(503);
  if(!verificationPayloadValid(req))return res.sendStatus(401);
  if(req.body?.object!=='whatsapp_business_account')return res.sendStatus(200);
  try{
   const entries=Array.isArray(req.body.entry)?req.body.entry:[];
   for(const entry of entries){
    for(const change of (entry.changes||[])){
     const value=change.value||{},metaId=String(value.metadata?.phone_number_id||'');
     if(metaId&&metaId!==phoneNumberId)continue;
     for(const message of (value.messages||[])){
      const payload=extractMessagePayload(message,value.contacts?.find(c=>c.wa_id===message.from)?.profile?.name||'');
      if(!payload.from||!payload.id)continue;
      const hash=phoneHash(payload.from);
      await pool.query('INSERT INTO whatsapp_inbox(message_id,phone_hash,payload_enc,status) VALUES($1,$2,$3,$4) ON CONFLICT(message_id) DO NOTHING',
       [payload.id,hash,enc(payload),'queued']);
     }
    }
   }
   res.sendStatus(200);
   setImmediate(()=>processQueue().catch(error=>console.error('[WhatsApp webhook queue]',clean(error.message,200))));
  }catch(error){
   console.error('[WhatsApp webhook]',clean(error.message,220));
   res.sendStatus(500);
  }
 });

 app.get('/api/staff/whatsapp/handoffs',auth,roles('admin','reviewer'),async(req,res)=>{
  try{
   const status=clean(req.query.status||'',20),values=[],where=[];
   if(['Open','In progress','Resolved','Closed'].includes(status)){values.push(status);where.push('h.status=$'+values.length);}
   const result=await pool.query(
    'SELECT h.id,h.phone_hash,h.phone_enc,h.request_enc,h.case_id,h.status,h.created_at,h.updated_at,c.reference FROM whatsapp_handoffs h LEFT JOIN cases c ON c.id=h.case_id '+(where.length?'WHERE '+where.join(' AND '):'')+' ORDER BY CASE h.status WHEN \\'Open\\' THEN 0 WHEN \\'In progress\\' THEN 1 ELSE 2 END,h.created_at DESC LIMIT 100',values);
   const handoffs=result.rows.map(row=>{
    let contact={},request={};try{contact=dec(row.phone_enc)||{};}catch{}try{request=dec(row.request_enc)||{};}catch{}
    return{id:row.id,phone:contact.phone||'Unavailable',message:request.message||'Message unavailable',profile_name:request.profileName||'',case_reference:row.reference||null,status:row.status,created_at:row.created_at,updated_at:row.updated_at};
   });
   res.setHeader('Cache-Control','no-store, private');res.json({handoffs});
  }catch(error){console.error('[WhatsApp handoffs list]',clean(error.message,200));res.status(503).json({error:'WhatsApp assistance requests are temporarily unavailable.'});}
 });
 app.patch('/api/staff/whatsapp/handoffs/:id',auth,roles('admin','reviewer'),async(req,res)=>{
  try{
   const status=clean(req.body?.status||'In progress',20),reply=clean(req.body?.reply||'',1500);
   if(!['Open','In progress','Resolved','Closed'].includes(status))return res.status(400).json({error:'Choose a valid request status.'});
   const found=await pool.query('SELECT id,phone_hash,phone_enc,status FROM whatsapp_handoffs WHERE id=$1',[req.params.id]);
   if(!found.rowCount)return res.status(404).json({error:'WhatsApp request not found.'});
   let contact={};try{contact=dec(found.rows[0].phone_enc)||{};}catch{}
   let sent=false;
   if(reply){
    if(!contact.phone)return res.status(409).json({error:'The WhatsApp contact number could not be recovered.'});
    const result=await sendText(contact.phone,found.rows[0].phone_hash,reply);
    if(!result.sent){
     const closed=await pool.query('SELECT last_inbound_at FROM whatsapp_conversations WHERE phone_hash=$1',[found.rows[0].phone_hash]);
     if(!closed.rowCount||!closed.rows[0].last_inbound_at||Date.now()-new Date(closed.rows[0].last_inbound_at).getTime()>24*60*60*1000)return res.status(409).json({error:'The 24-hour WhatsApp reply window has closed. Contact the person through the Commission’s approved contact route or an approved Meta template.'});
     return res.status(502).json({error:'Meta could not deliver the WhatsApp reply. The request was not marked resolved.'});
    }
    sent=true;
   }
   const saved=await pool.query('UPDATE whatsapp_handoffs SET status=$2,response_enc=CASE WHEN $3<>\\'\\' THEN $4 ELSE response_enc END,updated_by=$5,updated_at=NOW(),resolved_at=CASE WHEN $2 IN (\\'Resolved\\',\\'Closed\\') THEN NOW() ELSE NULL END WHERE id=$1 RETURNING id,status,updated_at,resolved_at',
    [req.params.id,status,reply,reply?enc({reply}):null,req.user.id]);
   await audit(req,'whatsapp.handoff.update','whatsapp_handoff',req.params.id,{status,reply_sent:sent});
   res.json({handoff:saved.rows[0],reply_sent:sent,message:sent?'Reply sent and request updated.':'Request status updated.'});
  }catch(error){console.error('[WhatsApp handoff update]',clean(error.message,220));res.status(error.name==='TimeoutError'?504:502).json({error:'The WhatsApp request could not be updated.'});}
 });
 return{startWorker,processQueue,isConfigured:configured};
};
