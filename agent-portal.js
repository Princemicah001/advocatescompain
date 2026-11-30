module.exports = function registerAgentPortal({app,pool,auth,roles,clean,audit,askGroq,parseModelJson}) {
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
