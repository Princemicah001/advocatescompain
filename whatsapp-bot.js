'use strict';

module.exports=function registerWhatsAppBot({
 app,pool,auth,roles,clean,enc,dec,queueEmailNotification,sendCaseEmail,audit,askGroq,aiProcessingAllowed=()=>false,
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
 const supportedStates=new Set(['menu','consent','name','email','county','town','relationship','advocate','advocate_p105','advocate_firm','advocate_status','advocate_court','advocate_confirm','firm','work','narrative','remedy','representative','representative_name','representative_authority','confirm','track_reference','handoff_message','chat','ai_consent']);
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
 async function sendMenu(phone,hash,language='en'){
  const sw=language==='sw';
  return sendButtons(phone,hash,
   sw?'Karibu kwenye huduma ya kidijitali ya Tume ya Malalamiko dhidi ya Mawakili. Ungependa kufanya nini?':'Welcome to the Advocates Complaints Commission digital assistance service. What would you like to do?',
   [{id:'file',title:sw?'Wasilisha malalamiko':'File a complaint'},{id:'track',title:sw?'Fuatilia kesi':'Track a complaint'},{id:'human',title:sw?'Ongea na afisa':'Human assistance'}]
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
 function detectLanguage(value,current='en'){
  const input=String(value||'').toLowerCase();
  if(/\b(kiswahili|swahili|kisw|swa)\b/.test(input))return'sw';
  if(/\b(english|ingereza)\b/.test(input))return'en';
  if(/\b(habari|tafadhali|naomba|nisaidie|malalamiko|wakili|gharama|bure|ninaweza|imepokelewa|fuatilia|sheria|tume|nimefungua|nifanye|asante|ndiyo|hapana|sijui|kwani|kwa nini|lini|wapi)\b/.test(input))return'sw';
  return current==='sw'?'sw':'en';
 }
 function detectTone(value,current='standard'){
  const input=String(value||'').toLowerCase();
  if(/\b(brief|short|quick|fupi|kwa kifupi)\b/.test(input))return'brief';
  if(/\b(detail|detailed|explain|explain more|kwa undani|fafanua)\b/.test(input))return'detailed';
  return current;
 }
 const OFFICIAL_LINKS={
  faqs:'https://acc.go.ke/faqs',
  procedure:'https://acc.go.ke/complaints-procedure',
  law:'https://kenyalaw.org/akn/ke/act/1989/18/eng@2024-04-26',
  lsk:'https://online.lsk.or.ke/',
  jams:'https://jams.court.go.ke/verify-certificate',
  ekrl:'https://new.kenyalaw.org/'
 };
 function faqAnswer(text,language='en',tone='standard'){
  const q=String(text||'').toLowerCase();
  const entries=[
   {re:/\b(who|what).{0,30}(acc|commission)|mandate|jurisdiction|tume|majukumu|kazi ya tume|acc ni nini/,
    en:'The Advocates Complaints Commission is a department under the Office of the Attorney General and Department of Justice. Under section 53 of the Advocates Act, it receives and considers complaints about the conduct of an advocate, an advocates’ firm, or their members or employees. It assesses the complaint and evidence, then determines the appropriate next process. A complaint is an allegation, not proof of misconduct.',
    sw:'Tume ya Malalamiko dhidi ya Mawakili (ACC) ni idara chini ya Ofisi ya Mwanasheria Mkuu wa Serikali. Chini ya kifungu cha 53 cha Advocates Act, hupokea na kuzingatia malalamiko kuhusu mwenendo wa wakili, kampuni ya mawakili au wafanyakazi wake. Tume huchunguza taarifa na ushahidi na kuamua hatua inayofaa. Malalamiko ni madai, si uthibitisho kwamba kosa limetendeka.',
    url:OFFICIAL_LINKS.law},
   {re:/\b(fee|fees|cost|charge|pay|payment|how much|gharama|malipo|bei|ni bure|bure)\b/,
    en:'ACC says its complaint services are free of charge. Do not pay anyone claiming to sell an ACC filing or tracking service. Advocate-client fees are a separate issue and may be governed by the Advocates Remuneration Order, a written retainer or taxation by a court.',
    sw:'Huduma za kuwasilisha malalamiko katika ACC ni za bure. Usimlipe mtu yeyote anayesema anauza huduma ya kufungua au kufuatilia malalamiko ya ACC. Ada ambazo wakili alimtoza mteja ni suala tofauti na zinaweza kusimamiwa na Advocates Remuneration Order, mkataba wa maandishi au taxation ya mahakama.',
    url:OFFICIAL_LINKS.faqs},
   {re:/who can|who may|any person|authori[sz]ed person|nani anaweza|ni nani.*malalamiko|kwa niaba/,
    en:'Any person may lodge a complaint against an advocate. An authorised person may lodge it on another person’s behalf; the ACC procedure says an authorisation letter should accompany that filing. Special estate cases may require the appropriate letters of administration.',
    sw:'Mtu yeyote anaweza kuwasilisha malalamiko dhidi ya wakili. Mtu aliyeidhinishwa anaweza kuwasilisha kwa niaba ya mwingine; utaratibu wa ACC unasema barua ya idhini iambatishwe. Katika masuala ya mirathi, nyaraka husika za usimamizi wa mirathi zinaweza kuhitajika.',
    url:OFFICIAL_LINKS.procedure},
   {re:/misconduct|examples|what can i complain|types of complaint|malconduct|makosa|mifano|malalamiko gani|kosa gani/,
    en:'Examples listed by ACC include withholding or failing to account for client funds, overcharging or undercutting, failing to keep a client informed, ignoring correspondence, dishonouring a professional undertaking, conflicts of interest, mixing client money with office or personal funds, and failing to release a client’s file after instructions are withdrawn and required payments are made. The Commission assesses each complaint on its facts and evidence.',
    sw:'Mifano iliyoorodheshwa na ACC ni pamoja na kushikilia au kutotoa hesabu ya fedha za mteja, kutoza ada kupita kiasi, kutomjulisha mteja maendeleo ya kesi, kutokujibu mawasiliano, kutotimiza undertaking ya kitaaluma, mgongano wa maslahi, kuchanganya fedha za mteja na fedha za ofisi au binafsi, na kushindwa kutoa jalada la mteja baada ya maelekezo kuondolewa na malipo husika kufanywa. ACC hutathmini kila malalamiko kulingana na ukweli na ushahidi wake.',
    url:OFFICIAL_LINKS.faqs},
   {re:/document|evidence|attach|supporting|what should i submit|nyaraka|ushahidi|viambatisho|niambatishe/,
    en:'Useful supporting records may include identification documents, an authorisation letter where relevant, instruction notes, payment receipts or statements, correspondence with the advocate, contracts, title documents and court records. Submit identity documents and files through the secure web portal, not this WhatsApp chat. Keep originals and send copies only.',
    sw:'Nyaraka zinazoweza kusaidia ni pamoja na kitambulisho, barua ya idhini inapohitajika, maelekezo uliyompa wakili, risiti au taarifa za malipo, mawasiliano na wakili, mikataba, hati za umiliki na nyaraka za mahakama. Tuma vitambulisho na mafaili kupitia tovuti salama ya ACC, si kwenye WhatsApp hii. Hifadhi nyaraka asili na utume nakala.',
    url:OFFICIAL_LINKS.procedure},
   {re:/timeline|how long|when.*handled|days|time.*complaint|muda|siku ngapi|itachukua muda gani|lini.*malalamiko/,
    en:'ACC’s published FAQ lists service-charter periods of 7 days for file opening, 30 days for preliminary inquiry and 90 days for forwarding a complaint to the Disciplinary Committee where appropriate. Investigation, IHADR and prosecution stages are described as continuous because they involve other parties and scheduling. These are service-charter guide periods, not a promise of an outcome date for an individual case.',
    sw:'FAQ rasmi ya ACC inaonyesha muda wa mwongozo wa huduma: siku 7 za kufungua jalada, siku 30 za uchunguzi wa awali na siku 90 za kupeleka malalamiko kwa Kamati ya Nidhamu inapofaa. Uchunguzi, IHADR na uendeshaji wa shauri vinaelezwa kuwa endelevu kwa sababu vinahusisha wahusika wengine na ratiba. Haya ni makadirio ya mwongozo wa huduma, si ahadi ya tarehe ya kumalizika kwa kesi yako.',
    url:OFFICIAL_LINKS.faqs},
   {re:/process|procedure|what happens|next step|how does.*work|hatua|utaratibu|mchakato|baada ya kufungua/,
    en:'The published ACC process starts with Registry receiving and opening the complaint. Review and Investigation examines the complaint and supporting records. Where appropriate, the advocate is asked for an explanation and investigations continue. The matter may then be referred to IHADR for a possible settlement process or to the Prosecution Division. The actual route depends on the complaint and evidence; the chatbot cannot decide it.',
    sw:'Utaratibu uliochapishwa wa ACC huanza na Registry kupokea na kufungua jalada. Idara ya Review and Investigation huchunguza malalamiko na nyaraka. Inapofaa, wakili huombwa kutoa maelezo na uchunguzi huendelea. Baadaye suala linaweza kupelekwa IHADR kwa uwezekano wa suluhu au Prosecution Division. Njia halisi hutegemea malalamiko na ushahidi; chatbot haiwezi kuamua njia hiyo.',
    url:OFFICIAL_LINKS.procedure},
   {re:/fee.*advocate|advocate.*fee|overcharg|remuneration|bill of costs|taxation|ada ya wakili|wakili.*ada/,
    en:'The ACC FAQ says advocates’ fees may be regulated by the Advocates Remuneration Order, a written fee agreement or a court’s taxation of a bill of costs. Whether a particular bill is excessive depends on the work, agreement and applicable scale; the chatbot cannot determine that from a short message.',
    sw:'FAQ ya ACC inaeleza kuwa ada za mawakili zinaweza kusimamiwa na Advocates Remuneration Order, makubaliano ya ada yaliyoandikwa au taxation ya bill of costs na mahakama. Ikiwa bili fulani ni kubwa kupita kiasi hutegemea kazi iliyofanywa, makubaliano na kiwango kinachotumika; chatbot haiwezi kuamua hilo kwa ujumbe mfupi.',
    url:OFFICIAL_LINKS.faqs},
   {re:/proof.*relationship|client.*relationship|retainer|instruction notes|how.*prove.*client|uthibitisho.*uhusiano|nilikuwa mteja/,
    en:'If there is no instruction note or receipt, ACC’s FAQ says documents or pleadings prepared and filed by the advocate, and evidence that the advocate represented the client in court, may also help show an advocate-client relationship. The Commission assesses the material submitted.',
    sw:'Ikiwa hakuna instruction note au risiti, FAQ ya ACC inaeleza kuwa nyaraka au pleadings zilizoandaliwa na kuwasilishwa na wakili, pamoja na ushahidi wa uwakilishi wake mahakamani, zinaweza kusaidia kuonyesha uhusiano wa wakili na mteja. Tume hutathmini nyaraka zilizowasilishwa.',
    url:OFFICIAL_LINKS.faqs},
   {re:/dismiss|reject|rejected|why.*complaint|malalamiko.*kataliwa|kukataliwa|imekataliwa/,
    en:'ACC’s FAQ says a complaint may be rejected if it lacks substance or does not disclose professional misconduct, does not establish an advocate-client relationship, is not about an advocate/firm/employee, lacks essential supporting evidence, falls outside ACC’s mandate, or is better remedied through the courts. The Commission makes that assessment, not this chatbot.',
    sw:'FAQ ya ACC inaeleza kuwa malalamiko yanaweza kukataliwa ikiwa hayana msingi au hayaonyeshi utovu wa nidhamu wa kitaaluma, hayathibitishi uhusiano wa wakili na mteja, hayamhusu wakili/kampuni/wafanyakazi wake, hayana ushahidi muhimu, yako nje ya mamlaka ya ACC au suluhu sahihi zaidi ni mahakamani. Tathmini hiyo hufanywa na Tume, si chatbot.',
    url:OFFICIAL_LINKS.faqs},
   {re:/i?had?r|mediation|reconciliation|settlement|must.*attend|represent.*ihadr|suluhu|upatanishi|kupatanishwa/,
    en:'ACC’s published IHADR information says parties are invited when a matter is referred to that division. The session identifies issues and may lead to a settlement agreement. ACC’s FAQ says the complainant and advocate must attend the IHADR session personally; either may also be represented by an advocate, but representation is not compulsory.',
    sw:'Taarifa za IHADR za ACC zinaeleza kuwa wahusika hualikwa baada ya suala kupelekwa katika idara hiyo. Kikao hutambua masuala yanayohusika na kinaweza kuzaa makubaliano ya suluhu. FAQ ya ACC inasema mlalamikaji na wakili wanapaswa kuhudhuria kikao wenyewe; wanaweza pia kuwa na mawakili wa kuwawakilisha, lakini uwakilishi si lazima.',
    url:'https://acc.go.ke/alternative-dispute-resolution'},
   {re:/appeal|review.*decision|dissatisfied|ruling|decision.*tribunal|rufaa|sijaridhika/,
    en:'ACC’s FAQ states that a person dissatisfied with a Disciplinary Committee/Tribunal decision may apply for review of the judgment or sentence, or appeal to the High Court. Time limits and procedure depend on the applicable law and decision; obtain independent legal advice on a specific deadline.',
    sw:'FAQ ya ACC inaeleza kuwa mtu asiyeridhika na uamuzi wa Disciplinary Committee/Tribunal anaweza kuomba mapitio ya hukumu au adhabu, au kukata rufaa katika High Court. Muda na utaratibu hutegemea sheria na uamuzi husika; pata ushauri huru wa kisheria kuhusu tarehe ya mwisho.',
    url:OFFICIAL_LINKS.faqs},
   {re:/state counsel|judge|magistrate|court staff|police|not handled|haihusiki|mahakama|hakimu|jaji/,
    en:'ACC’s published Complaints Procedure says it does not handle complaints about State Counsel, court staff, judges or magistrates. The appropriate complaint route depends on the person and conduct involved; ACC’s official procedure page explains this limitation.',
    sw:'Utaratibu rasmi wa ACC unasema kuwa haishughulikii malalamiko kuhusu State Counsel, wafanyakazi wa mahakama, majaji au mahakimu. Njia sahihi ya malalamiko hutegemea mtu na mwenendo unaolalamikiwa; ukurasa rasmi wa utaratibu wa ACC unaeleza mipaka hii.',
    url:OFFICIAL_LINKS.procedure},
   {re:/legal advice|advise me|what should i do|recommend.*lawyer|ushauri wa kisheria|niambie nifanye nini/,
    en:'I can explain ACC’s published process and legislation, help you prepare a complaint and show official verification routes. I cannot act as your lawyer, assess your full legal position or recommend a legal strategy. For advice on your specific rights or deadlines, speak to an independent qualified advocate.',
    sw:'Naweza kueleza utaratibu na sheria zilizochapishwa za ACC, kukusaidia kuandaa malalamiko na kukuonyesha njia rasmi za kuthibitisha wakili. Siwezi kuwa wakili wako, kutathmini hali yako yote ya kisheria au kupendekeza mkakati wa kesi. Kwa ushauri kuhusu haki au muda maalum, zungumza na wakili huru aliyehitimu.',
    url:OFFICIAL_LINKS.faqs},
   {re:/law|section|act|statute|kifungu|sheria|advocates act/,
    en:'The principal statutory foundation is section 53 of the Advocates Act (Cap. 16), which establishes the Complaints Commission and sets out its role in receiving and considering complaints. Section 60(1) addresses professional misconduct for disciplinary complaints. The exact application depends on the facts and the current legislation.',
    sw:'Msingi mkuu wa kisheria ni kifungu cha 53 cha Advocates Act (Cap. 16), kinachoanzisha Complaints Commission na kueleza jukumu lake la kupokea na kuzingatia malalamiko. Kifungu cha 60(1) kinahusu utovu wa nidhamu wa kitaaluma kwa malalamiko ya kinidhamu. Matumizi halisi hutegemea ukweli wa suala na sheria inayotumika sasa.',
    url:OFFICIAL_LINKS.law}
  ];
  const match=entries.find(item=>item.re.test(q));
  if(!match)return null;
  const answer=language==='sw'?match.sw:match.en;
  return answer+(tone==='brief'?'':'\nOfficial source: '+match.url);
 }
 async function searchVerifiedLaw(question){
  const terms=clean(question,300).replace(/[^\p{L}\p{N}\s]/gu,' ').split(/\s+/).filter(x=>x.length>2&&!/^(the|and|for|from|what|which|does|about|with|that|have|this|kwa|gani|nipe|nini|yake|hiyo|hili)$/i.test(x)).slice(0,9);
  if(!terms.length)return[];
  try{
   const query=terms.join(' ');
   const found=await pool.query(
    "SELECT title,citation,source_url,source_text,version_label FROM legal_sources WHERE verification_status='Verified' AND (effective_from IS NULL OR effective_from<=CURRENT_DATE) AND (effective_to IS NULL OR effective_to>=CURRENT_DATE) AND to_tsvector('english',COALESCE(search_text,'')) @@ plainto_tsquery('english',$1) ORDER BY ts_rank(to_tsvector('english',COALESCE(search_text,'')),plainto_tsquery('english',$1)) DESC,verified_at DESC LIMIT 2",
    [query]
   );
   return found.rows;
  }catch(error){console.error('[WhatsApp legal search]',clean(error.message,180));return[];}
 }
 function extractSourceSnippet(source,question){
  const text=String(source.source_text||'').replace(/\s+/g,' ').trim();
  const terms=clean(question,300).toLowerCase().split(/\s+/).filter(x=>x.length>3);
  let pos=-1;for(const term of terms){pos=text.toLowerCase().indexOf(term);if(pos>=0)break;}
  const start=Math.max(0,(pos>=0?pos:0)-180);
  return (start? '…':'')+text.slice(start,start+850)+(start+850<text.length?'…':'');
 }
 async function answerQuestion(question,state){
  const language=state.language||'en',tone=state.tone||'standard';
  const faq=faqAnswer(question,language,tone);
  if(faq)return faq;
  const sources=await searchVerifiedLaw(question);
  if(sources.length){
   return (language==='sw'?'Nimepata chanzo cha kisheria kilichothibitishwa katika mfumo:':'I found these verified legal sources in the ACC knowledge base:')+
    '\n\n'+sources.map(source=>source.title+' — '+source.citation+'\n'+extractSourceSnippet(source,question)+'\n'+source.source_url).join('\n\n')+
    '\n\n'+(language==='sw'?'Dondoo hili ni la taarifa tu; soma chanzo kizima na pata ushauri huru kwa matumizi ya kesi yako.':'These are source excerpts for information only. Read the full authority and obtain independent advice for your particular case.');
  }
  const enabled=process.env.WHATSAPP_AI_ENABLED==='true'&&!!process.env.GROQ_API_KEY&&typeof askGroq==='function'&&aiProcessingAllowed();
  if(enabled&&state.ai_consent===true){
   const safeQuestion=clean(question,1200)
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'[email redacted]')
    .replace(/\b(?:\+?254|0)[17]\d{8}\b/g,'[phone redacted]')
    .replace(/\b\d{7,9}\b/g,'[number redacted]');
   const response=await askGroq([
    {role:'system',content:'You are the ACC public information assistant. Be professional, respectful, empathetic and adapt to the user’s language and requested level of detail. You are not a lawyer and must not give personalised legal advice, determine liability, predict outcomes or invent deadlines. Answer only from the verified source material supplied in the user message. If it does not answer the question, say that the official source material available to you does not establish the answer and offer the official ACC contact route. Preserve the source citations and distinguish statutory text from ACC service-charter guidance. Allegations are not findings.'},
    {role:'user',content:'Question: '+safeQuestion+'\nPreferred language: '+language+'\nPreferred answer style: '+tone+'\nVerified source material:\n'+sources.map(item=>item.title+' — '+item.citation+'\n'+String(item.source_text||'').slice(0,6000)+'\n'+item.source_url).join('\n\n')}
   ],false,{maxTokens:450,temperature:.15,timeoutMs:9000});
   if(response)return clean(response,2600);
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
 function nextPrompt(step,language='en'){
  const sw=language==='sw';
  const prompts={
   name:['Please enter your full legal name as you would on the complaint form.','Tafadhali andika majina yako kamili kama yalivyo kwenye kitambulisho.'],
   email:['What email address should receive the complaint acknowledgement and future notices?','Ni anwani gani ya barua pepe itumike kukutumia uthibitisho wa malalamiko na taarifa za baadaye?'],
   county:['Which county are you filing from? Enter the county name.','Unaishi au unawasilisha malalamiko kutoka kaunti gani? Andika jina la kaunti.'],
   town:['What town or locality should we record?','Turekodi mji au eneo gani?'],
   relationship:['What is your relationship to the advocate? Reply 1 for current client, 2 for former client, 3 for opposing advocate, or 4 for other.','Uhusiano wako na wakili ni upi? Jibu 1 ikiwa ni mteja wa sasa, 2 mteja wa zamani, 3 wakili wa upande mwingine, au 4 mwingine.'],
   advocate:['Enter the advocate’s full name as shown on the letter, receipt, court document or LSK search result.','Andika majina kamili ya wakili kama yalivyo kwenye barua, risiti, nyaraka za mahakama au matokeo ya utafutaji wa LSK.'],
   advocate_p105:['If you know the advocate’s practising/admission number, enter it (for example P.105/1234/12). Otherwise reply SKIP.','Ikiwa unajua nambari ya usajili/cheti cha kufanya kazi ya wakili, iandike (kwa mfano P.105/1234/12). Ikiwa huijui, jibu SKIP.'],
   advocate_firm:['What is the advocate’s law firm name? Reply SKIP if unknown.','Jina la kampuni ya uwakili ni lipi? Jibu SKIP ikiwa hulijui.'],
   advocate_status:['Please check the advocate using the official LSK search: https://online.lsk.or.ke/ . For a digital practising certificate, use JAMS: https://jams.court.go.ke/verify-certificate . Then reply ACTIVE, INACTIVE, NOT FOUND or NOT CHECKED. This chatbot does not query or certify the LSK register.','Tafadhali hakiki wakili kupitia utafutaji rasmi wa LSK: https://online.lsk.or.ke/ . Kwa cheti cha kidijitali, tumia JAMS: https://jams.court.go.ke/verify-certificate . Kisha jibu ACTIVE, INACTIVE, NOT FOUND au NOT CHECKED. Chatbot hii haiunganishwi moja kwa moja na rejesta ya LSK na haiwezi kuthibitisha hali hiyo.'],
   advocate_court:['Do you know a court case number, court name or eKLR citation connected to this advocate? Enter it if known, or reply SKIP. It is optional; many cases are not reported on eKLR.','Je, unajua nambari ya kesi, jina la mahakama au rejea ya eKLR inayohusishwa na wakili huyu? Iandike ikiwa unaijua, au jibu SKIP. Si lazima; kesi nyingi hazichapishwi kwenye eKLR.'],
   advocate_confirm:['Please confirm this is the exact advocate you are reporting. Reply YES to confirm, RESTART to re-enter the advocate’s details, or HUMAN if you need help. A missing P.105 number or unchecked status will be marked for Registry verification.','Tafadhali thibitisha kuwa huyu ndiye wakili hasa unayemlalamikia. Jibu YES kuthibitisha, RESTART kuingiza taarifa upya, au HUMAN kuomba msaada. Kukosekana kwa nambari ya P.105 au hali ambayo haijahakikiwa kutawekewa alama ya kuhakikiwa na Registry.'],
   work:['What legal work did you instruct the advocate to handle? (For example: conveyancing, succession, litigation or a commercial matter.)','Ulimpa wakili maelekezo ya kushughulikia kazi gani ya kisheria? (Kwa mfano uhamishaji wa mali, mirathi, kesi au biashara.)'],
   narrative:['Describe what happened, in date order if possible. Include what you instructed, what you expected, what the advocate did or did not do, and what followed. Please provide at least 30 characters. Do not include ID numbers, passwords, bank details or other people’s unnecessary private information.','Eleza kilichotokea, ikiwezekana kwa mpangilio wa tarehe. Eleza maelekezo uliyotoa, ulichotarajia, kile ambacho wakili alifanya au hakufanya na matokeo yake. Andika angalau herufi 30. Usiweke nambari za kitambulisho, nywila, taarifa za benki au taarifa binafsi zisizohitajika za watu wengine.'],
   remedy:['What would you like the Commission to consider as a remedy? You may reply SKIP.','Ungependa Tume izingatie suluhu gani? Unaweza kujibu SKIP.'],
   representative:['Are you filing for yourself or on behalf of another person? Reply 1 for myself or 2 for another person.','Unawasilisha malalamiko yako mwenyewe au kwa niaba ya mtu mwingine? Jibu 1 kwa ajili yako au 2 kwa niaba ya mtu mwingine.'],
   representative_name:['Enter the full name of the person on whose behalf you are filing.','Andika majina kamili ya mtu ambaye unamwasilishia malalamiko.'],
   representative_authority:['Briefly state your relationship to that person and the status of their written authority.','Eleza kwa ufupi uhusiano wako na mtu huyo na hali ya barua yake ya idhini.']
  };
  const entry=prompts[step];
  return entry?(sw?entry[1]:entry[0]):(sw?'Tafadhali endelea au andika MENU kurudi kwenye chaguo kuu.':'Please continue or type MENU to return to the main options.');
 }
 function preview(state){
  const d=state.data||{},sw=state.language==='sw';
  return (sw?'Tafadhali kagua taarifa za malalamiko yako:':'Please review your complaint details:')+
   '\n\n'+(sw?'Jina':'Name')+': '+d.s1_fullname+'\n'+(sw?'Barua pepe':'Email')+': '+d.s1_email+'\n'+(sw?'Kaunti / mji':'County / town')+': '+d.s1_county+' / '+d.s1_town+
   '\n'+(sw?'Wakili':'Advocate')+': '+d.s2_adv_fullname+'\nP.105: '+(d.s2_adv_p105||'Not provided')+'\n'+(sw?'Kampuni':'Firm')+': '+(d.s2_firm_name||'Not supplied')+
   '\n'+(sw?'Hali ya LSK iliyoripotiwa':'LSK status reported')+': '+(d.s2_adv_lsk_status||'Not checked')+'\n'+(sw?'Rejea ya kesi':'Court/eKLR reference')+': '+(d.s2_adv_court_reference||'Not supplied')+
   '\n'+(sw?'Uhusiano':'Relationship')+': '+(d.s2_relationship||'Not supplied')+'\n'+(sw?'Kazi ya kisheria':'Legal work')+': '+(d.s3_work_type||'Not supplied')+
   '\n\n'+(sw?'Muhtasari wa malalamiko':'Complaint summary')+':\n'+clean(d.s5_complaint_details,700)+
   '\n\n'+(sw?'Jibu YES kuwasilisha malalamiko katika mfumo wa ACC, EDIT kuanza upya, au CANCEL kufuta rasimu.':'Reply YES to submit this complaint to the ACC case system, EDIT to restart, or CANCEL to discard this draft.');
 }
 async function createComplaint(phone,hash,state,sourceMessageId){
  const d=state.data||{},narrative=clean(d.s5_complaint_details,6000);
  d.s1_mobile=normalisePhone(phone);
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
    const identityStatus=d.s2_adv_lsk_status==='Active'&&d.s2_adv_p105
     ?'Complainant reports Active on LSK; Registry verification pending'
     :d.s2_adv_lsk_status==='Inactive'?'Complainant reports Inactive on LSK; Registry verification required'
     :d.s2_adv_lsk_status==='Not found'?'Complainant reports no LSK match; Registry verification required'
     :'Not checked; Registry verification required';
    const insert=await client.query('INSERT INTO cases(reference,category,county,advocate_name,firm_name,status,priority,summary,complaint_data_enc,ai_analysis,submission_key,advocate_p105_number,advocate_identity_status,advocate_identity_source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id,reference,status,priority,category,received_at',
     [ref,ai.category||'Other',clean(d.s1_county,100)||null,clean(d.s2_adv_fullname,180),clean(d.s2_firm_name,180)||null,'Received',ai.priority||'Normal',clean(narrative,280),enc(d),JSON.stringify({...ai,source:'whatsapp',ai_available:false}),submissionKey,clean(d.s2_adv_p105,60)||null,identityStatus,'Complainant self-report; no direct LSK API connection']);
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
  state.step='menu';state.draftId=null;state.data={};state.lastReference=result.reference;state.lastSubmissionMessageId=sourceMessageId||null;
  await saveConversation(hash,state,'active');
  await sendText(phone,hash,'Your complaint has been recorded in the ACC case system.\n\nReference: '+result.reference+'\nStatus: Received\n\nA receipt will be sent to '+clean(d.s1_email,180)+'. Track published progress at '+publicUrl+'/track\n\nKeep your reference private. The submission is recorded for review; it is not a finding that the allegations are proved.\n\nType MENU to see the available services.');
 }
 async function handleMessage(payload){
  const phone=String(payload.from||'').replace(/\D/g,'');
  if(!/^\d{8,20}$/.test(phone)||!payload.id)return;
  const hash=phoneHash(phone),{state}=await loadConversation(phone,hash,payload.id,payload.timestamp);
  if(state.lastSubmissionMessageId===payload.id&&state.lastReference){
   await sendText(phone,hash,'Your complaint has already been recorded. Reference: '+state.lastReference+'. Track published progress at '+publicUrl+'/track. Keep the reference private.');return;
  }
  const message=String(payload.text||'').trim(),choice=String(payload.choice||'').trim().toLowerCase(),input=(choice||message).trim(),lower=input.toLowerCase();
  state.language=detectLanguage(message,state.language||'en');
  state.tone=detectTone(message,state.tone||'standard');
  const sw=state.language==='sw',aiEnabled=process.env.WHATSAPP_AI_ENABLED==='true'&&!!process.env.GROQ_API_KEY&&typeof askGroq==='function'&&aiProcessingAllowed();
  const send=body=>sendText(phone,hash,body);
  const askQuestion=async question=>{
   const previousStep=state.step,answer=await answerQuestion(question,state);
   if(answer){await send(answer);return true;}
   if(aiEnabled&&!state.ai_consent){
    if(previousStep!=='menu'&&previousStep!=='chat')state.resumeStep=previousStep;
    else if(previousStep==='chat')state.resumeStep='chat';
    state.pendingQuestion=clean(question,1200);state.step='ai_consent';await saveConversation(hash,state);
    await send(sw
     ?'Sina jibu katika vyanzo vilivyothibitishwa nilivyonavyo. Naweza kutumia AI kujibu kwa lugha na mtindo unaokufaa. Swali lako litatumwa kwa mtoa huduma wa AI baada ya kufichwa taarifa za kawaida za mawasiliano. Jibu AGREE AI kuruhusu, au SOURCES kupata majibu kutoka vyanzo rasmi pekee.'
     :'I could not find an answer in the verified sources available to me. I can use the optional AI assistant to prepare a more conversational response. Your question will be redacted for common contact details before it is sent to the AI provider. Reply AGREE AI to opt in, or SOURCES to use official-source answers only.');
    return true;
   }
   await send(sw
    ?'Sina chanzo rasmi kilichothibitishwa cha kujibu swali hilo. Unaweza kusoma FAQ ya ACC: '+OFFICIAL_LINKS.faqs+' au kuandika HUMAN kuomba msaada wa afisa.'
    :'I do not have a verified source to answer that reliably. Please check the ACC FAQ at '+OFFICIAL_LINKS.faqs+' or type HUMAN to request assistance from an officer.');
   return true;
  };

  if(!message&&!choice){
   await send(sw
    ?'Kwa sasa ninaweza kuchakata maandishi na chaguo za menyu pekee. Usitume picha za kitambulisho au nyaraka za ushahidi hapa. Tumia tovuti salama: '+publicUrl+'/'
    :'I can currently process text and menu selections only. Please do not send ID images, passports or evidence documents here. Use the secure portal: '+publicUrl+'/');
   return;
  }
  if(['kiswahili','swahili','swa','english','ingereza'].includes(lower)){
   state.language=['kiswahili','swahili','swa'].includes(lower)?'sw':'en';
   await saveConversation(hash,state);
   await send(state.language==='sw'?'Sawa. Nitaendelea kwa Kiswahili. Andika MENU kwa chaguo kuu.':'Understood. I will continue in English. Type MENU for the main options.');
   return;
  }
  if(lower==='help'||lower==='msaada'){
   const answer=await answerQuestion(sw?'Naomba maelezo kuhusu ACC na utaratibu wake':'Tell me about ACC and its procedure',state);
   await send((answer||'I can help with ACC information, law, complaint filing, tracking or human assistance.')+'\n\n'+(state.step==='menu'?(sw?'Andika MENU kwa chaguo kuu.':'Type MENU for the main options.'):(nextPrompt(state.step,state.language))));
   return;
  }
  if(['cancel','stop','discard','futa'].includes(lower)){
   state.step='menu';state.data={};state.draftId=null;state.resumeStep=null;state.pendingQuestion=null;
   await saveConversation(hash,state,'active');
   await send(sw?'Rasimu ambayo haikuwasilishwa imefutwa. Malalamiko ambayo tayari yamewasilishwa hayafutwi. Andika MENU kuendelea.':'Your unfinished WhatsApp draft has been discarded. Any complaint already submitted remains in the ACC case system. Type MENU to continue.');
   return;
  }
  if(['menu','start','hi','hello','hey','habari'].includes(lower)){
   if(state.step!=='menu')state.resumeStep=state.step;
   state.step='menu';await saveConversation(hash,state,'active');await sendMenu(phone,hash,state.language);return;
  }
  if(lower==='ai off'||lower==='ai stop'){
   state.ai_consent=false;state.ai_consent_revoked_at=new Date().toISOString();await saveConversation(hash,state);
   await send(sw?'Matumizi ya AI yamezimwa kwa mazungumzo haya.':'AI assistance has been turned off for this conversation.');return;
  }
  if(state.step==='ai_consent'){
   if(['menu','cancel','stop'].includes(lower)){
    const resume=state.resumeStep;state.step=resume||'menu';state.resumeStep=null;state.pendingQuestion=null;await saveConversation(hash,state);
    await send(state.step==='menu'?(sw?'Nimerudi kwenye menyu.':'Returned to the menu.'):nextPrompt(state.step,state.language));return;
   }
   if(['agree ai','ai yes','agree','ndiyo'].includes(lower)){
    state.ai_consent=true;state.ai_consent_at=new Date().toISOString();
    const pending=state.pendingQuestion,resume=state.resumeStep||'chat';state.pendingQuestion=null;state.resumeStep=null;state.step=resume;await saveConversation(hash,state);
    if(pending){
     const answer=await answerQuestion(pending,state);
     await send(answer||(sw?'Sina jibu lililothibitishwa kwa swali hilo.':'I do not have a verified answer for that question.'));
    }else await send(sw?'Idhini imerekodiwa. Uliza swali lako.':'Consent recorded. Ask your question.');
    return;
   }
   if(['sources','no','hapana'].includes(lower)){
    state.ai_consent=false;const pending=state.pendingQuestion,resume=state.resumeStep||'chat';state.pendingQuestion=null;state.resumeStep=null;state.step=resume;await saveConversation(hash,state);
    if(pending){
     const staticAnswer=faqAnswer(pending,state.language,state.tone),sources=staticAnswer?null:await searchVerifiedLaw(pending);
     const answer=staticAnswer||(sources&&sources.length?sources.map(x=>x.title+' — '+x.citation+'\n'+extractSourceSnippet(x,pending)+'\n'+x.source_url).join('\n\n'):(sw?'Hakuna chanzo kilichothibitishwa cha jibu hilo.':'No verified source is available for that question.'));
     await send(answer);
    }else await send(sw?'Sawa. Nitatumia vyanzo rasmi pekee.':'Understood. I will use official sources only.');
    return;
   }
   await send(sw?'Jibu AGREE AI kuruhusu majibu ya AI, au SOURCES kutumia vyanzo rasmi pekee.':'Reply AGREE AI to opt in, or SOURCES to use official-source answers only.');return;
  }
  if(['menu','chat','info','information','question','ask','swali','taarifa'].includes(lower)&&state.step==='menu'){
   if(['chat','info','information','question','ask','swali','taarifa'].includes(lower)){
    state.step='chat';await saveConversation(hash,state);
    await send(sw?'Uliza swali lako kuhusu ACC, utaratibu au sheria. Unaweza kuandika kwa Kiswahili au Kiingereza. Andika END CHAT kurudi kwenye menyu.':'Ask me about ACC, its process or the law. You can use English or Kiswahili. Type END CHAT to return to the menu.');
    return;
   }
  }
  if(state.step==='chat'){
   if(['end chat','done','exit'].includes(lower)){state.step='menu';await saveConversation(hash,state);await sendMenu(phone,hash,state.language);return;}
   await askQuestion(message);return;
  }
  if(state.step==='menu'){
   if(['continue','continue draft','endelea'].includes(lower)&&state.resumeStep&&state.data&&Object.keys(state.data).length){
    state.step=state.resumeStep;state.resumeStep=null;await saveConversation(hash,state);
    await send(sw?'Tunaendelea na rasimu yako. ':'Continuing your saved draft. '+nextPrompt(state.step,state.language));return;
   }
   if(['1','file','complaint','submit','file complaint'].includes(lower)){
    if(state.resumeStep&&state.data&&Object.keys(state.data).length){
     state.step=state.resumeStep;state.resumeStep=null;await saveConversation(hash,state);await send(nextPrompt(state.step,state.language));return;
    }
    state.step='consent';state.data={s1_mobile:'+'+phone,s1_on_behalf:'NO',intake_channel:'whatsapp',whatsapp_consent:false,whatsapp_language:state.language};
    state.draftId=crypto.randomUUID();await saveConversation(hash,state);
    await send(sw
     ?'Kabla ya kuanza: maelezo utakayotoa yatahifadhiwa katika mfumo wa ACC kwa madhumuni ya kupokea malalamiko. Ujumbe hupitia Meta WhatsApp Business Platform na taarifa zilizohifadhiwa katika mfumo wa ACC husimbwa kwa njia fiche. Usitume nambari za kitambulisho/pasipoti, PIN, nywila, taarifa za benki au nyaraka hapa. Tumia tovuti salama kuwasilisha vitambulisho na ushahidi: '+publicUrl+'/. Huduma hii ni ya kusaidia uwasilishaji tu, si ushauri wa kisheria. Jibu AGREE kuendelea au NO kurudi.'
     :'Before we begin: the details you provide will be stored in the ACC system to receive your complaint. Messages pass through Meta WhatsApp Business Platform; complaint and conversation details stored in ACC are encrypted. Do not send ID/passport numbers, PINs, passwords, bank details or evidence documents here. Use the secure portal for identity particulars and attachments: '+publicUrl+'/. This service provides filing assistance, not legal advice. Reply AGREE to continue or NO to return.');
    return;
   }
   if(['2','track','status','track complaint','fuatilia'].includes(lower)){
    state.step='track_reference';await saveConversation(hash,state);
    await send(sw?'Andika rejea kamili ya malalamiko. Kwa faragha, nitaonyesha taarifa za umma tu ikiwa nambari hii ya WhatsApp inalingana na nambari iliyorekodiwa kwenye malalamiko.':'Please enter the full complaint reference. For privacy, I will show public information only if this WhatsApp number matches the number recorded on that complaint.');return;
   }
   if(['3','human','person','agent','support','human assistance','afisa','mtu'].includes(lower)){
    state.step='handoff_message';await saveConversation(hash,state);
    await send(sw?'Eleza kwa ufupi msaada unaohitaji. Weka rejea ya malalamiko ikiwa unayo. Usitume nambari za kitambulisho, PIN, nywila, taarifa za malipo au nyaraka.':'Please briefly describe the assistance you need. Include a complaint reference if you have one. Do not send ID numbers, passwords, payment credentials or documents.');return;
   }
   await askQuestion(message);return;
  }

  const questionLike=/\?/.test(message)||/\b(what|why|how|who|when|where|can i|does|is it|what is|explain|sheria|kwa nini|nini|lini|wapi|inawezekana|naweza|je)\b/i.test(message);
  if(questionLike){
   await askQuestion(message);
   if(state.step!=='ai_consent'&&state.step!=='menu'&&state.step!=='chat')await send(nextPrompt(state.step,state.language));
   return;
  }
  if(!state.data)state.data={s1_mobile:'+'+phone,s1_on_behalf:'NO',intake_channel:'whatsapp',whatsapp_consent:true,whatsapp_language:state.language};
  if(state.step==='consent'){
   if(['agree','yes','i agree','ndiyo'].includes(lower)){
    state.data.whatsapp_consent=true;state.data.whatsapp_consent_at=new Date().toISOString();state.step='name';
    await saveConversation(hash,state);await send(nextPrompt(state.step,state.language));return;
   }
   if(['no','decline','hapana'].includes(lower)){
    state.step='menu';state.data={};state.draftId=null;await saveConversation(hash,state);
    await send(sw?'Hakuna maelezo yaliyokusanywa. Unaweza kutumia tovuti ya ACC: '+publicUrl+'/ . Andika MENU kwa chaguo nyingine.':'No complaint details have been collected. You can use the online portal instead: '+publicUrl+'/ . Type MENU for another service.');return;
   }
   await send(sw?'Jibu AGREE kuendelea au NO kurudi kwenye menyu.':'Please reply AGREE to continue or NO to return to the menu.');return;
  }
  if(state.step==='track_reference'){
   const ref=message.toUpperCase().replace(/\s+/g,'');
   if(!/^(?:ACC-\d{4}-[A-F0-9]{16,32}|DEMO-ACC-\d{4}-\d{4}-[A-F0-9]{24})$/.test(ref)){
    await send(sw?'Muundo wa rejea si sahihi. Tuma rejea kamili au andika MENU.':'That reference format does not look right. Please send the full reference or type MENU.');return;
   }
   await showTrackedCase(phone,hash,ref);state.step='menu';await saveConversation(hash,state);return;
  }
  if(state.step==='handoff_message'){
   if(message.length<5){await send(sw?'Ongeza maelezo kidogo (angalau herufi tano), au andika CANCEL.':'Please add a little more detail (at least five characters), or type CANCEL.');return;}
   await queueHandoff(phone,hash,message,payload.profileName,payload.id);
   state.step='menu';await saveConversation(hash,state);return;
  }
  if(state.step==='name'){
   if(message.length<3){await send(nextPrompt('name',state.language));return;}
   state.data.s1_fullname=clean(message,180);state.step='email';
  }else if(state.step==='email'){
   const email=message.toLowerCase();
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){await send(sw?'Tafadhali weka anwani sahihi ya barua pepe.':'That email address does not look valid. Please enter a valid email address.');return;}
   state.data.s1_email=clean(email,180);state.step='county';
  }else if(state.step==='county'){
   if(message.length<2){await send(nextPrompt('county',state.language));return;}
   state.data.s1_county=clean(message,100);state.step='town';
  }else if(state.step==='town'){
   if(message.length<2){await send(nextPrompt('town',state.language));return;}
   state.data.s1_town=clean(message,100);state.step='relationship';
  }else if(state.step==='relationship'){
   const mapping={'1':'I AM A CLIENT','client':'I AM A CLIENT','2':'I AM A FORMER CLIENT','former client':'I AM A FORMER CLIENT','3':'I AM AN OPPOSING ADVOCATE','opposing advocate':'I AM AN OPPOSING ADVOCATE','4':'OTHER','other':'OTHER'};
   const relationship=mapping[lower];
   if(!relationship){await send(nextPrompt('relationship',state.language));return;}
   state.data.s2_relationship=relationship;state.step='advocate';
  }else if(state.step==='advocate'){
   if(message.length<3){await send(nextPrompt('advocate',state.language));return;}
   state.data.s2_adv_fullname=clean(message,180);state.step='advocate_p105';
  }else if(state.step==='advocate_p105'){
   const p105=message.replace(/\s+/g,'').toUpperCase();
   if(!['skip','unknown','not known','sijui'].includes(lower)&&!/^P?\.?105[\/-]\d{2,8}(?:[\/-]\d{2,4})?$/.test(p105)){
    await send(sw?'Nambari hiyo haionekani kama P.105. Jaribu tena au jibu SKIP ikiwa huijui.':'That does not look like a P.105 number. Try again or reply SKIP if you do not know it.');return;
   }
   state.data.s2_adv_p105=['skip','unknown','not known','sijui'].includes(lower)?'':p105;state.step='advocate_firm';
  }else if(state.step==='advocate_firm'){
   state.data.s2_firm_name=['skip','unknown','not known','sijui'].includes(lower)?'':clean(message,180);state.step='advocate_status';
  }else if(state.step==='advocate_status'){
   const statusMap={active:'Active',inactive:'Inactive','not found':'Not found','notfound':'Not found','not checked':'Not checked','notchecked':'Not checked','sijakagua':'Not checked','sijapata':'Not found'};
   const status=statusMap[lower];
   if(!status){await send(nextPrompt('advocate_status',state.language));return;}
   state.data.s2_adv_lsk_status=status;state.data.s2_adv_identity_source='Complainant self-report; not connected to LSK API';
   state.step='advocate_court';
  }else if(state.step==='advocate_court'){
   state.data.s2_adv_court_reference=['skip','none','not known','unknown','sijui'].includes(lower)?'':clean(message,220);state.step='advocate_confirm';
  }else if(state.step==='advocate_confirm'){
   if(['restart','edit','no'].includes(lower)){
    state.data.s2_adv_fullname='';state.data.s2_adv_p105='';state.data.s2_firm_name='';state.data.s2_adv_lsk_status='Not checked';state.data.s2_adv_court_reference='';
    state.step='advocate';await saveConversation(hash,state);await send(nextPrompt('advocate',state.language));return;
   }
   if(['human','agent','afisa'].includes(lower)){state.step='handoff_message';await saveConversation(hash,state);await send(sw?'Eleza kwa ufupi msaada unaohitaji.':'Please briefly describe the assistance you need.');return;}
   if(!['yes','confirm','ndiyo','sawa'].includes(lower)){await send(nextPrompt('advocate_confirm',state.language));return;}
   state.data.s2_adv_identity_match_confirmed=true;
   state.data.advocate_identity_status=state.data.s2_adv_lsk_status==='Active'&&state.data.s2_adv_p105
    ?'Complainant reports Active on LSK; pending Registry verification'
    :'Registry verification required';
   state.step='work';
  }else if(state.step==='work'){
   if(message.length<3){await send(nextPrompt('work',state.language));return;}
   state.data.s3_work_type=clean(message,300);state.step='narrative';
  }else if(state.step==='narrative'){
   if(message.length<30){await send(sw?'Tafadhali eleza kilichotokea kwa angalau herufi 30.':'Please provide at least 30 characters so the Commission can understand what happened.');return;}
   state.data.s5_complaint_details=clean(message,6000);state.step='remedy';
  }else if(state.step==='remedy'){
   state.data.s6_remedy=['skip','none','not sure','sijui'].includes(lower)?[]:[clean(message,800)];
   state.data.s1_on_behalf='NO';state.step='representative';
  }else if(state.step==='representative'){
   if(['1','myself','me','mimi'].includes(lower)){state.data.s1_on_behalf='NO';state.step='confirm';}
   else if(['2','another person','on behalf','mtu mwingine'].includes(lower)){state.data.s1_on_behalf='YES';state.step='representative_name';}
   else{await send(nextPrompt('representative',state.language));return;}
  }else if(state.step==='representative_name'){
   if(message.length<3){await send(nextPrompt('representative_name',state.language));return;}
   state.data.s1_behalf_name_address=clean(message,250);state.step='representative_authority';
  }else if(state.step==='representative_authority'){
   if(message.length<5){await send(nextPrompt('representative_authority',state.language));return;}
   state.data.s1_behalf_reason=clean(message,500);state.step='confirm';
  }else if(state.step==='confirm'){
   if(['edit','restart'].includes(lower)){
    state.data={s1_mobile:'+'+phone,s1_on_behalf:'NO',intake_channel:'whatsapp',whatsapp_consent:true,whatsapp_consent_at:state.data.whatsapp_consent_at,whatsapp_language:state.language};
    state.step='name';state.draftId=crypto.randomUUID();await saveConversation(hash,state);
    await send(sw?'Tuanze upya. '+nextPrompt('name',state.language):'Let us restart the details. '+nextPrompt('name',state.language));return;
   }
   if(['yes','submit','confirm','ndiyo','wasilisha'].includes(lower)){await createComplaint(phone,hash,state,payload.id);return;}
   await send(sw?'Jibu YES kuwasilisha, EDIT kuanza upya au CANCEL kufuta rasimu.':'Reply YES to lodge the complaint, EDIT to restart the details, or CANCEL to discard this unfinished draft.');return;
  }else{
   state.step='menu';state.data={};state.draftId=null;await saveConversation(hash,state);await sendMenu(phone,hash,state.language);return;
  }
  await saveConversation(hash,state);
  await send(nextPrompt(state.step,state.language));
  if(state.step==='confirm')await send(preview(state));
  if(state.step==='advocate_status'&&state.language==='en'){
   await send('Please do not rely on the bot’s records. The LSK lookup is here: '+OFFICIAL_LINKS.lsk+' . For digital certificate verification use: '+OFFICIAL_LINKS.jams+' . eKLR can be a supplementary reference only: '+OFFICIAL_LINKS.ekrl);
  }
 } async function processInboxMessage(row){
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
    "SELECT h.id,h.phone_hash,h.phone_enc,h.request_enc,h.case_id,h.status,h.created_at,h.updated_at,c.reference FROM whatsapp_handoffs h LEFT JOIN cases c ON c.id=h.case_id "+(where.length?"WHERE "+where.join(" AND "):"")+" ORDER BY CASE h.status WHEN 'Open' THEN 0 WHEN 'In progress' THEN 1 ELSE 2 END,h.created_at DESC LIMIT 100",values);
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
   const saved=await pool.query("UPDATE whatsapp_handoffs SET status=$2,response_enc=CASE WHEN $3<>'' THEN $4 ELSE response_enc END,updated_by=$5,updated_at=NOW(),resolved_at=CASE WHEN $2 IN ('Resolved','Closed') THEN NOW() ELSE NULL END WHERE id=$1 RETURNING id,status,updated_at,resolved_at",
    [req.params.id,status,reply,reply?enc({reply}):null,req.user.id]);
   await audit(req,'whatsapp.handoff.update','whatsapp_handoff',req.params.id,{status,reply_sent:sent});
   res.json({handoff:saved.rows[0],reply_sent:sent,message:sent?'Reply sent and request updated.':'Request status updated.'});
  }catch(error){console.error('[WhatsApp handoff update]',clean(error.message,220));res.status(error.name==='TimeoutError'?504:502).json({error:'The WhatsApp request could not be updated.'});}
 });
 return{startWorker,processQueue,isConfigured:configured};
};
