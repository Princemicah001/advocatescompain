module.exports = function registerAgentPortal({app,pool,auth,roles,clean,audit,askGroq,parseModelJson,dec,sendCaseEmail}) {

  async function assignedCase(req,res){
    const found=await pool.query("SELECT id,reference,category,status,priority,summary,complaint_data_enc,is_demo_data FROM cases WHERE (id::text=$1 OR reference=$1) AND assigned_to=$2 LIMIT 1",[req.params.id,req.user.id]);
    if(!found.rowCount)return null;
    const row=found.rows[0];
    let form={};try{form=dec(row.complaint_data_enc)||{};}catch{}
    return {row,form};
  }
  async function assessReconciliation(caseData){
    const {row,form}=caseData;
    const hardStop=["Urgent","High"].includes(row.priority)||row.is_demo_data===true||["Resolved","Closed","Withdrawn","Tribunal referral"].includes(row.status);
    if(hardStop)return {capable:false,confidence:1,complexity:"high_or_restricted",reasons:["The recorded priority, status or demo-data flag makes this matter unsuitable for AI-led reconciliation."],human_review:true};
    const prompt={reference:row.reference,category:row.category,status:row.status,priority:row.priority,summary:clean(row.summary,900),complainant_narrative:clean(form.s5_complaint_details||form.s5_complaint||form.complaint,5000),matter_type:clean(form.s3_work_type,250),matter_status:clean(form.s3_work_status,180)};
    const raw=await askGroq([
      {role:"system",content:"You are a cautious case-capacity assessor for a Kenyan public complaints commission. Decide only whether a narrowly-scoped, voluntary, preliminary administrative reconciliation invitation is suitable for AI assistance. Do not decide merits, credibility, liability, misconduct, legal rights or settlement terms. Treat allegations as unproven. Mark incapable if facts are disputed in a serious way, allegations involve fraud, theft, dishonesty, violence, sexual misconduct, safeguarding, substantial financial loss, complex legal issues, court/tribunal proceedings, urgent deadlines, vulnerable parties, coercion risk, missing essential facts, or anything requiring legal judgment. The AI must never conduct adjudication or negotiate binding terms. Return JSON: capable boolean, confidence number 0..1, complexity low|moderate|high, reasons string array, safeguards string array. Be conservative."},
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
      if(!process.env.GROQ_API_KEY)return res.status(503).json({error:"AI reconciliation support is unavailable."});
      const data=await assignedCase(req,res);if(!data)return res.status(404).json({error:"This case is not assigned to your account."});
      const {row,form}=data,party=req.body?.party==="respondent"?"respondent":"complainant";
      const recipient=clean(party==="respondent"?form.s2_adv_email:form.s1_email,180).toLowerCase();
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient))return res.status(422).json({error:"The selected party has no valid email address recorded."});
      const assessment=await assessReconciliation(data);
      await audit(req,"agent.reconciliation.assess","case",row.id,{capable:assessment.capable,confidence:assessment.confidence,complexity:assessment.complexity,party});
      if(!assessment.capable)return res.json({assessment,draft:null,disclaimer:"This matter is outside the AI's permitted capacity. Refer it to a human officer; no communication has been prepared or sent."});
      const narrative=clean(form.s5_complaint_details||form.s5_complaint||form.complaint,5000);
      const raw=await askGroq([
        {role:"system",content:"Draft a short, neutral, voluntary invitation to participate in a preliminary reconciliation conversation for an Advocates Complaints Commission officer to review. Address only the selected party. Do not disclose the other party's private contact details, assert allegations as facts, pressure anyone, request admissions, promise an outcome, give legal advice, invent statutory deadlines, or negotiate/agree settlement terms. State participation is voluntary and the Commission retains human oversight. Do not claim the AI is a lawyer or officer. Return JSON with subject and body only."},
        {role:"user",content:"Case reference: "+row.reference+". Selected recipient: "+party+". Category: "+clean(row.category,100)+". Allegations/narrative (unproven): "+narrative+". Prepare a first-contact invitation asking the party to indicate whether they are willing to take part in a human-supervised discussion. Do not disclose more detail than necessary."}
      ],true,{maxTokens:900,timeoutMs:22000,temperature:.2});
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
      await audit(req,"agent.reconciliation.send","case",row.id,{party,recipient,human_approved:true,capability_confidence:assessment.confidence,delivery:result.sent?"sent":result.queued?"queued":"not_sent"});
      res.status(202).json({sent:!!result.sent,queued:!!result.queued,delivery:result.sent?"sent":result.queued?"queued":"not_sent",message:result.sent?"The officer-approved message was sent.":result.queued?"The officer-approved message is queued; check the notification status.":(result.reason||"The message was not sent.")});
    }catch(error){console.error("[agent reconciliation send]",error.message);res.status(503).json({error:"The approved communication could not be sent."});}
  });

  app.get("/api/agent/overview",auth,roles("officer","investigator"),async(req,res)=>{
    try {
      const [cases,tasks]=await Promise.all([
        pool.query("SELECT c.id,c.reference,c.category,c.status,c.priority,c.summary,c.received_at,c.updated_at,c.due_at,c.is_demo_data,COALESCE(NULLIF(c.ai_analysis->>'triage_score','')::int,CASE c.priority WHEN 'Urgent' THEN 90 WHEN 'High' THEN 70 WHEN 'Normal' THEN 45 ELSE 25 END) attention_score FROM cases c WHERE c.assigned_to=$1 AND c.status NOT IN ('Resolved','Closed','Withdrawn') ORDER BY CASE c.priority WHEN 'Urgent' THEN 0 WHEN 'High' THEN 1 WHEN 'Normal' THEN 2 ELSE 3 END,c.due_at NULLS LAST,c.received_at ASC LIMIT 100",[req.user.id]),
        pool.query("SELECT t.id,t.case_id,t.title,t.description,t.status,t.priority,t.due_at,c.reference,c.is_demo_data FROM case_tasks t JOIN cases c ON c.id=t.case_id WHERE c.assigned_to=$1 AND t.status NOT IN ('Completed','Cancelled') AND (t.assigned_to=$1 OR t.assigned_to IS NULL) ORDER BY CASE WHEN t.due_at<NOW() THEN 0 ELSE 1 END,t.due_at NULLS LAST,t.created_at DESC LIMIT 150",[req.user.id])
      ]);
      const active=cases.rows.length,overdueCases=cases.rows.filter(c=>c.due_at&&new Date(c.due_at)<new Date()).length;
      res.setHeader("Cache-Control","no-store, private");
      res.json({user:{id:req.user.id,name:req.user.name,role:req.user.role},counts:{active_cases:active,overdue_cases:overdueCases,open_tasks:tasks.rows.length,urgent_cases:cases.rows.filter(c=>c.priority==="Urgent"||c.priority==="High").length},cases:cases.rows,tasks:tasks.rows});
    } catch(e) {console.error("[agent overview]",e.message);res.status(503).json({error:"Your assigned work could not be loaded."});}
  });

  app.post("/api/agent/organise",auth,roles("officer","investigator"),async(req,res)=>{
    try {
      if(req.body?.provider_consent!==true) return res.status(400).json({error:"Confirm authorisation before sending assigned case summaries and task metadata to the configured AI provider."});
      if(!process.env.GROQ_API_KEY) return res.status(503).json({error:"AI workload organisation is unavailable. Configure GROQ_API_KEY."});
      const [cases,tasks]=await Promise.all([
        pool.query("SELECT id,reference,category,status,priority,summary,received_at,due_at FROM cases WHERE assigned_to=$1 AND status NOT IN ('Resolved','Closed','Withdrawn') ORDER BY received_at ASC LIMIT 60",[req.user.id]),
        pool.query("SELECT t.id,t.case_id,t.title,t.description,t.status,t.priority,t.due_at,c.reference,c.is_demo_data FROM case_tasks t JOIN cases c ON c.id=t.case_id WHERE c.assigned_to=$1 AND t.status NOT IN ('Completed','Cancelled') AND (t.assigned_to=$1 OR t.assigned_to IS NULL) ORDER BY t.due_at NULLS LAST LIMIT 120",[req.user.id])
      ]);
      const context={cases:cases.rows.map(c=>({reference:c.reference,category:c.category,status:c.status,recorded_priority:c.priority,summary:clean(c.summary,500),received_at:c.received_at,recorded_due_at:c.due_at})),tasks:tasks.rows.map(t=>({task_id:t.id,case_reference:t.reference,title:t.title,description:clean(t.description,300),status:t.status,priority:t.priority,recorded_due_at:t.due_at}))};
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
