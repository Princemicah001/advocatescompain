module.exports = function registerAgentPortal({app,pool,auth,roles,clean,audit,askGroq,parseModelJson,dec,sendCaseEmail,aiProcessingAllowed=()=>true}) {

  async function assignedCase(req,res){
    const found=await pool.query("SELECT id,reference,category,status,priority,summary,complaint_data_enc,is_demo_data,handling_office FROM cases WHERE (id::text=$1 OR reference=$1) AND assigned_to=$2 AND handling_office=$3 LIMIT 1",[req.params.id,req.user.id,req.user.office]);
    if(!found.rowCount)return null;
    const row=found.rows[0];
    let form={};try{form=dec(row.complaint_data_enc)||{};}catch{}
    return {row,form};
  }
  async function assessReconciliation(caseData){
    const {row,form}=caseData;
    const hardStop=row.status!=="ADR review"||row.handling_office!=="IHADR"||row.is_demo_data===true||row.priority!=="Low";
    if(hardStop)return {capable:false,confidence:1,complexity:"restricted",reasons:["AI-assisted invitation drafting is available only for a low-priority, non-demo complaint already referred by an authorised supervisor to the IHADR Division."],human_review:true};
    const approval=await pool.query("SELECT suitability_status,ai_drafting_approved FROM case_adr_assessments WHERE case_id=$1",[row.id]);
    if(!approval.rowCount||approval.rows[0].suitability_status!=="approved"||approval.rows[0].ai_drafting_approved!==true)return {capable:false,confidence:1,complexity:"not_approved",reasons:["A supervisor must approve both the IHADR referral and limited AI-assisted administrative drafting before this feature can be used."],human_review:true};
    const prompt={reference:row.reference,category:row.category,status:row.status,priority:row.priority,summary:clean(row.summary,500),matter_type:clean(form.s3_work_type,120)};
    const raw=await askGroq([
      {role:"system",content:"You are an administrative drafting assistant for the IHADR Division of the Advocates Complaints Commission. Do not decide whether a complaint is legally suitable for IHADR; that decision has already been made and approved by a human supervisor. Assess only whether the supplied minimal administrative summary is sufficient to draft a neutral invitation to an IHADR session. Never assess merits, credibility, liability, misconduct, rights, settlement terms or whether a party should accept an agreement. Do not negotiate or mediate. If the supplied summary is insufficient, return capable false. Return JSON: capable boolean, confidence number 0..1, complexity low|moderate|high, reasons string array, safeguards string array."},
      {role:"user",content:"Assess capacity for this case only. Matter data: "+JSON.stringify(prompt)}
    ],true,{maxTokens:700,timeoutMs:22000,temperature:.1});
    const value=parseModelJson(raw||"{}");
    const confidence=Math.max(0,Math.min(1,Number(value.confidence)||0));
    const capable=value.capable===true&&confidence>=0.82&&value.complexity==="low";
    return {capable,confidence,complexity:clean(value.complexity||"uncertain",30),reasons:Array.isArray(value.reasons)?value.reasons.slice(0,6).map(x=>clean(x,260)):["The AI could not establish that the matter is within its limited capacity."],safeguards:Array.isArray(value.safeguards)?value.safeguards.slice(0,6).map(x=>clean(x,260)):[],human_review:true};
  }
  app.post("/api/agent/cases/:id/reconciliation-draft",auth,roles("officer","investigator"),async(req,res)=>{
    try{
      if(req.body?.provider_consent!==true)return res.status(400).json({error:"Confirm that you are authorised to submit this assigned case to the configured AI provider."});
      if(!aiProcessingAllowed())return res.status(503).json({error:"External AI processing is disabled until the production DPIA, processor terms, transfer safeguards and institutional approval are complete."});
      if(!process.env.GROQ_API_KEY)return res.status(503).json({error:"AI reconciliation support is unavailable."});
      const data=await assignedCase(req,res);if(!data)return res.status(404).json({error:"This case is not assigned to your account."});
      const {row,form}=data,party=req.body?.party==="respondent"?"respondent":"complainant";
      const recipient=clean(party==="respondent"?form.s2_adv_email:form.s1_email,180).toLowerCase();
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient))return res.status(422).json({error:"The selected party has no valid email address recorded."});
      const assessment=await assessReconciliation(data);
      await audit(req,"agent.reconciliation.assess","case",row.id,{capable:assessment.capable,confidence:assessment.confidence,complexity:assessment.complexity,party});
      if(!assessment.capable)return res.json({assessment,draft:null,disclaimer:"This matter is outside the AI's permitted capacity. Refer it to a human officer; no communication has been prepared or sent."});
      const raw=await askGroq([
        {role:"system",content:"Draft a neutral administrative invitation for the IHADR Division's authorised officer to review. Do not disclose details of allegations or evidence, assert allegations as facts, pressure a party, request admissions, promise outcomes, give legal advice, invent deadlines, suggest settlement terms or imply participation has already been agreed. Refer the party to the official Commission communication for date, attendance arrangements and any required information. Return JSON with subject and body only."},
        {role:"user",content:"Case reference: "+row.reference+". Selected recipient: "+party+". Complaint category: "+clean(row.category,100)+". Prepare a minimal administrative invitation to contact the IHADR officer about a proposed session. Do not include complaint narrative, evidence or personal details."}
      ],true,{maxTokens:700,timeoutMs:22000,temperature:.1});
      const draft=parseModelJson(raw||"{}");
      const subject=clean(draft.subject||("Voluntary discussion invitation — "+row.reference),180);
      const body=clean(draft.body||"",5000);
      if(body.length<80)throw new Error("The AI did not produce a usable correspondence draft.");
      await audit(req,"agent.reconciliation.draft","case",row.id,{party,recipient,provider_consent:true});
      res.json({assessment,draft:{party,recipient,subject,body},disclaimer:"Draft only. It has not been sent. An authorised human officer must review the recipient, wording and procedural fairness, then expressly approve sending."});
    }catch(error){console.error("[agent reconciliation draft]",error.message);res.status(error.name==="TimeoutError"?504:502).json({error:"The reconciliation assessment or draft could not be completed."});}
  });
  app.post("/api/agent/cases/:id/reconciliation-send",auth,roles("officer","investigator"),async(req,res)=>{
    try{
      if(req.body?.human_approved!==true)return res.status(400).json({error:"A human officer must expressly approve the final message before sending."});
      if(req.body?.provider_consent!==true)return res.status(400).json({error:"Confirm AI provider consent for the capability re-check."});
      if(!aiProcessingAllowed())return res.status(503).json({error:"External AI processing is disabled until the production DPIA, processor terms, transfer safeguards and institutional approval are complete."});
      if(!process.env.GROQ_API_KEY)return res.status(503).json({error:"AI capability verification is unavailable."});
      const data=await assignedCase(req,res);if(!data)return res.status(404).json({error:"This case is not assigned to your account."});
      const {row,form}=data,party=req.body?.party==="respondent"?"respondent":"complainant";
      const expected=clean(party==="respondent"?form.s2_adv_email:form.s1_email,180).toLowerCase();
      const recipient=clean(req.body.recipient,180).toLowerCase(),subject=clean(req.body.subject,180),body=clean(req.body.body,5000);
      if(!expected||recipient!==expected||!/^\S+@\S+\.\S+$/.test(recipient))return res.status(400).json({error:"The recipient must match the selected party's email address on the assigned case record."});
      if(subject.length<4||body.length<80)return res.status(400).json({error:"Review and provide a complete subject and message before sending."});
      const assessment=await assessReconciliation(data);
      if(!assessment.capable)return res.status(409).json({error:"The latest AI capacity check no longer permits this matter for AI-assisted reconciliation. Refer it to a human officer.",assessment});
      const result=await sendCaseEmail(row.id,recipient,subject,body);
      await pool.query("INSERT INTO case_events(case_id,actor_id,event_type,description,metadata) VALUES($1,$2,'IHADR invitation sent',$3,$4)",[row.id,req.user.id,"An officer-approved IHADR administrative invitation was sent to the selected party.",JSON.stringify({party,recipient,delivery:result.sent?"sent":result.queued?"queued":"not_sent",visibility:"internal"})]);
      await audit(req,"agent.reconciliation.send","case",row.id,{party,recipient,human_approved:true,capability_confidence:assessment.confidence,delivery:result.sent?"sent":result.queued?"queued":"not_sent"});
      res.status(202).json({sent:!!result.sent,queued:!!result.queued,delivery:result.sent?"sent":result.queued?"queued":"not_sent",message:result.sent?"The officer-approved message was sent.":result.queued?"The officer-approved message is queued; check the notification status.":(result.reason||"The message was not sent.")});
    }catch(error){console.error("[agent reconciliation send]",error.message);res.status(503).json({error:"The approved communication could not be sent."});}
  });

  app.get("/api/agent/overview",auth,roles("officer","investigator"),async(req,res)=>{
    try {
      const [cases,tasks]=await Promise.all([
        pool.query("SELECT c.id,c.reference,c.category,c.status,c.priority,c.summary,c.received_at,c.updated_at,c.due_at,c.is_demo_data,c.handling_office,COALESCE(NULLIF(c.ai_analysis->>'triage_score','')::int,CASE c.priority WHEN 'Urgent' THEN 90 WHEN 'High' THEN 70 WHEN 'Normal' THEN 45 ELSE 25 END) attention_score FROM cases c WHERE c.assigned_to=$1 AND c.handling_office=$2 AND c.status NOT IN ('Resolved','Closed','Withdrawn') ORDER BY CASE c.priority WHEN 'Urgent' THEN 0 WHEN 'High' THEN 1 WHEN 'Normal' THEN 2 ELSE 3 END,c.due_at NULLS LAST,c.received_at ASC LIMIT 100",[req.user.id,req.user.office]),
        pool.query("SELECT t.id,t.case_id,t.title,t.description,t.status,t.priority,t.due_at,c.reference,c.is_demo_data FROM case_tasks t JOIN cases c ON c.id=t.case_id WHERE c.assigned_to=$1 AND c.handling_office=$2 AND t.status NOT IN ('Completed','Cancelled') AND (t.assigned_to=$1 OR t.assigned_to IS NULL) ORDER BY CASE WHEN t.due_at<NOW() THEN 0 ELSE 1 END,t.due_at NULLS LAST,t.created_at DESC LIMIT 150",[req.user.id,req.user.office])
      ]);
      const active=cases.rows.length,overdueCases=cases.rows.filter(c=>c.due_at&&new Date(c.due_at)<new Date()).length;
      res.setHeader("Cache-Control","no-store, private");
      res.json({user:{id:req.user.id,name:req.user.name,role:req.user.role},counts:{active_cases:active,overdue_cases:overdueCases,open_tasks:tasks.rows.length,urgent_cases:cases.rows.filter(c=>c.priority==="Urgent"||c.priority==="High").length},cases:cases.rows,tasks:tasks.rows});
    } catch(e) {console.error("[agent overview]",e.message);res.status(503).json({error:"Your assigned work could not be loaded."});}
  });

  app.post("/api/agent/organise",auth,roles("officer","investigator"),async(req,res)=>{
    try {
      if(req.body?.provider_consent!==true) return res.status(400).json({error:"Confirm authorisation before sending assigned case summaries and task metadata to the configured AI provider."});
      if(!aiProcessingAllowed())return res.status(503).json({error:"External AI workload organisation is disabled until the production DPIA, processor terms, transfer safeguards and institutional approval are complete."});
      if(!process.env.GROQ_API_KEY) return res.status(503).json({error:"AI workload organisation is unavailable. Configure GROQ_API_KEY."});
      const [cases,tasks]=await Promise.all([
        pool.query("SELECT id,reference,category,status,priority,summary,received_at,due_at FROM cases WHERE assigned_to=$1 AND handling_office=$2 AND status NOT IN ('Resolved','Closed','Withdrawn') ORDER BY received_at ASC LIMIT 60",[req.user.id,req.user.office]),
        pool.query("SELECT t.id,t.case_id,t.title,t.description,t.status,t.priority,t.due_at,c.reference,c.is_demo_data FROM case_tasks t JOIN cases c ON c.id=t.case_id WHERE c.assigned_to=$1 AND c.handling_office=$2 AND t.status NOT IN ('Completed','Cancelled') AND (t.assigned_to=$1 OR t.assigned_to IS NULL) ORDER BY t.due_at NULLS LAST LIMIT 120",[req.user.id,req.user.office])
      ]);
      const context={cases:cases.rows.map(c=>({reference:c.reference,category:c.category,status:c.status,recorded_priority:c.priority,received_at:c.received_at,recorded_due_at:c.due_at})),tasks:tasks.rows.map(t=>({task_id:t.id,case_reference:t.reference,title:t.title,description:clean(t.description,300),status:t.status,priority:t.priority,recorded_due_at:t.due_at}))};
      const raw=await askGroq([
        {role:"system",content:"You are an administrative work-organising assistant for an officer of the Advocates Complaints Commission in Kenya. Organise only the supplied assigned cases and tasks. Treat all case summaries as allegations, not findings. Never decide credibility, liability, professional misconduct or legal outcome. Do not invent deadlines or statutory periods; prioritise only recorded due dates, status and priorities. Flag missing information and blockers neutrally. Distinguish urgent recorded deadlines from suggested work order. Return valid JSON only."},
        {role:"user",content:"Prepare an actionable work plan for this officer. Group work into: immediate_attention, next_actions, waiting_or_blocked, and reminders. Each action must reference an actual case_reference or task_id supplied. Give short reasons based on supplied data only. Include workload_notes and limitations. Data: "+JSON.stringify(context)}
      ],true,{maxTokens:1600,timeoutMs:25000,temperature:.1});
      const value=parseModelJson(raw||"{}"),allow=new Set([...cases.rows.map(x=>x.reference),...tasks.rows.map(x=>x.id)]);
      const list=key=>Array.isArray(value[key])?value[key].slice(0,12).map(item=>({
        case_reference:clean(item.case_reference,60),
        task_id:clean(item.task_id,60),
        title:clean(item.title,180),
        reason:clean(item.reason,500),
        suggested_action:clean(item.suggested_action,500)
      })).filter(item=>(item.case_reference&&cases.rows.some(c=>c.reference===item.case_reference))||(item.task_id&&allow.has(item.task_id))):[];
      const plan={
        immediate_attention:list("immediate_attention"),
        next_actions:list("next_actions"),
        waiting_or_blocked:list("waiting_or_blocked"),
        reminders:list("reminders"),
        workload_notes:clean(value.workload_notes||"",1200),
        limitations:clean(value.limitations||"This plan is AI-generated from the assigned cases and tasks supplied. Verify it before acting.",1000),
        generated_at:new Date().toISOString(),
        model:process.env.GROQ_MODEL||"openai/gpt-oss-120b"
      };
      await audit(req,"agent.workload.organise","staff_user",req.user.id,{case_count:cases.rowCount,task_count:tasks.rowCount,provider_consent:true});
      res.json({plan,disclaimer:"AI work organisation is advisory. It does not set statutory deadlines, determine complaint merits or replace officer judgment."});
    } catch(e) {console.error("[agent organise]",e.message);res.status(e.name==="TimeoutError"?504:502).json({error:"Your workload could not be organised. Retry with a shorter queue."});}
  });
};
