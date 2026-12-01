'use strict';

require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {Pool} = require('pg');
const {generateDemoCases} = require('./demo-case-fixtures');

const DEMO_BATCH_ID = process.env.DEMO_BATCH_ID || 'ACC-DEMO-300-V1';
const CATEGORIES = [
  'Professional misconduct','Negligence / incompetence','Misappropriation of client funds',
  'Conflict of interest','Failure to communicate','Delay / failure to act',
  'Overcharging / fee dispute','Breach of undertaking','Other'
];
const DAY = 86400000;

function arg(name){const i=process.argv.indexOf(name);return i>=0?process.argv[i+1]:null;}
function has(name){return process.argv.includes(name);}
function key(){
  const value=process.env.APP_ENCRYPTION_KEY||'';
  if(/^[a-f0-9]{64}$/i.test(value))return Buffer.from(value,'hex');
  if(value.length>=32)return crypto.createHash('sha256').update(value).digest();
  if(process.env.NODE_ENV!=='production'&&process.env.JWT_SECRET)return crypto.createHash('sha256').update(process.env.JWT_SECRET).digest();
  throw new Error('APP_ENCRYPTION_KEY must be set to the same 64-character hexadecimal key used by the application.');
}
function enc(value){
  const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key(),iv);
  const encrypted=Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()]);
  return [iv.toString('base64'),cipher.getAuthTag().toString('base64'),encrypted.toString('base64')].join('.');
}
function clean(value,max=600){
  return String(value===undefined||value===null?'':value).replace(/\u0000/g,'').trim().slice(0,max);
}
function pause(ms){return new Promise(resolve=>setTimeout(resolve,ms));}
let groqRateState=null;
function durationMs(value){
  if(value===null||value===undefined||value==='')return 0;
  const raw=String(value).trim();
  if(/^\d+(?:\.\d+)?$/.test(raw))return Math.max(0,Number(raw)*1000);
  let total=0,matched=false;
  const pattern=/(\d+(?:\.\d+)?)(ms|s|m|h)/g;
  let part;
  while((part=pattern.exec(raw))!==null){
    matched=true;
    total+=Number(part[1])*({ms:1,s:1000,m:60000,h:3600000}[part[2]]);
  }
  return matched?Math.max(0,total):0;
}
function updateGroqRateState(response){
  const remainingHeader=response.headers.get('x-ratelimit-remaining-tokens');
  const remaining=remainingHeader===null?NaN:Number(remainingHeader);
  const reset=durationMs(response.headers.get('x-ratelimit-reset-tokens'));
  groqRateState={
    remainingTokens:Number.isFinite(remaining)?remaining:null,
    resetMs:reset
  };
}
function estimateGroqTokens(batch,maxTokens){
  const serialized=JSON.stringify(batch.map(report=>({
    county:report.county,court:report.court.name,advocate_level:report.advocateLevel,
    practice_area:report.scenario.work,narrative:report.narrative,remedies:report.data.s6_remedy
  })));
  return Math.ceil((serialized.length+2200)/3.2)+maxTokens;
}
async function waitForGroqBudget(estimatedTokens){
  if(!groqRateState||groqRateState.remainingTokens===null||groqRateState.remainingTokens>=estimatedTokens)return;
  const wait=Math.max(1000,groqRateState.resetMs||60000)+350;
  console.log('[demo AI] Waiting '+Math.ceil(wait/1000)+'s for Groq token budget to reset.');
  await pause(wait);
  groqRateState=null;
}
function triageScore(data,priority){
  const base={Low:25,Normal:45,High:70,Urgent:90}[priority]||45;
  const text=JSON.stringify(data).toLowerCase();
  const extra=/(imminent|deadline|limitation|detained|eviction|custody|court date|execution)/.test(text)?8:0;
  return Math.min(100,base+extra);
}
function fallbackAnalysis(report){
  const text=report.narrative.toLowerCase();
  let priority='Normal';
  if(/detained|execution|eviction|urgent|court date|imminent|custody|limitation/.test(text))priority='High';
  if(/within 48 hours|tomorrow|released from custody|scheduled for execution today/.test(text))priority='Urgent';
  if(/historical|completed|resolved|closed|no active hearing/.test(text))priority='Low';
  return {
    category:report.scenario.category,
    priority:priority,
    triage_score:triageScore(report.data,priority),
    summary:'Synthetic '+report.scenario.work.toLowerCase()+' complaint. Human officer review is required.',
    rationale:'Rule-based demonstration classification using the supplied synthetic narrative. This is not a finding on credibility, misconduct or liability.',
    confidence:0.3,
    recommended_department:'Complaints Intake',
    next_steps:['Verify the complainant and respondent particulars','Review the supplied chronology and evidence register','Check current court or tribunal records before deciding next steps'],
    ai_available:false,
    demo_ai_mode:'rules'
  };
}
function parseJson(text){
  let value=String(text||'').trim();
  const fence=String.fromCharCode(96).repeat(3);
  value=value.replace(new RegExp('^'+fence+'(?:json)?\\s*','i'),'').replace(new RegExp('\\s*'+fence+'$'),'');
  return JSON.parse(value);
}
function validateAiResult(item,report){
  if(!item||!CATEGORIES.includes(item.category)||!['Low','Normal','High','Urgent'].includes(item.priority))return null;
  if(typeof item.summary!=='string'||typeof item.rationale!=='string')return null;
  const generatedDetails=clean(item.complaint_details,9000);
  const facts=Array.isArray(item.facts)?item.facts.slice(0,6).map(x=>clean(x,350)).filter(Boolean):[];
  const chronology=Array.isArray(item.chronology)?item.chronology.slice(0,5).map(x=>clean(x,350)).filter(Boolean):[];
  if(generatedDetails.length<750||facts.length<4||chronology.length<3)return null;
  report.data.s5_complaint_details='SYNTHETIC TRAINING SAMPLE ONLY. '+generatedDetails;
  report.narrative=report.data.s5_complaint_details;
  report.data.demo_generated_facts=facts;
  report.data.demo_chronology=chronology;
  report.data.demo_evidence_summary=clean(item.evidence_summary,900);
  return {
    category:item.category,
    priority:item.priority,
    triage_score:triageScore(report.data,item.priority),
    summary:clean(item.summary,600)||'Synthetic complaint classified; officer review required.',
    rationale:clean(item.rationale,600)||'AI intake summary; verify all allegations and source records.',
    confidence:Math.max(0,Math.min(1,Number(item.confidence)||0)),
    recommended_department:clean(item.recommended_department||'Complaints Intake',100),
    next_steps:Array.isArray(item.next_steps)?item.next_steps.slice(0,5).map(x=>clean(x,160)):[],
    demo_generated_facts:facts,
    demo_chronology:chronology,
    demo_evidence_summary:clean(item.evidence_summary,900),
    ai_available:true,
    demo_ai_mode:'groq'
  };
}
async function classifyBatch(batch){
  if(batch.length!==1)throw new Error('Groq classifier accepts one synthetic report per request.');
  const report=batch[0];
  const model=process.env.GROQ_MODEL||'openai/gpt-oss-120b';
  const input={
    county:report.county,
    court:report.court.name,
    court_level:report.court.level,
    advocate_level:report.advocateLevel,
    practice_area:report.scenario.work,
    narrative:report.narrative,
    remedies:report.data.s6_remedy
  };
  const maxTokens=1250;
  const responseSchema={
    type:'object',
    properties:{
      category:{type:'string',enum:CATEGORIES},
      priority:{type:'string',enum:['Low','Normal','High','Urgent']},
      summary:{type:'string'},
      rationale:{type:'string'},
      confidence:{type:'number'},
      recommended_department:{type:'string'},
      next_steps:{type:'array',items:{type:'string'}},
      complaint_details:{type:'string'},
      facts:{type:'array',items:{type:'string'}},
      chronology:{type:'array',items:{type:'string'}},
      evidence_summary:{type:'string'}
    },
    required:['category','priority','summary','rationale','confidence','recommended_department','next_steps','complaint_details','facts','chronology','evidence_summary'],
    additionalProperties:false
  };
  await waitForGroqBudget(estimateGroqTokens(batch,maxTokens));
  const messages=[
    {role:'system',content:'Create one detailed fictional Kenyan advocates-complaint training record and classify it for administrative intake. Every person, advocate, firm, transaction, date, amount, file and proceeding is invented. Allegations are not findings. Never infer guilt, credibility, liability or outcome, and never invent legal rules or claim a statutory deadline. Expand only the supplied scenario into a coherent 180–260 word first-person complaint narrative with concrete, internally consistent facts and dates. Return 4–6 concise factual points, a 3–5 item chronological sequence, and an evidence summary. Keep every detail explicitly synthetic. Where the same fictional advocate appears in several reports, do not assume misconduct or causation from repetition; describe only the individual allegation. Keep summary and rationale under 25 words each. Return only the requested JSON object.'},
    {role:'user',content:'Write the synthetic narrative, facts, chronology and evidence summary, then classify this one record. Preserve supplied names, scenario, dates, amount, court and references exactly. Do not add a real-world person or a real legal citation. Output concise JSON only. Record:\n'+JSON.stringify(input)}
  ];
  const response=await fetch('https://api.groq.com/openai/v1/chat/completions',{
    method:'POST',
    headers:{Authorization:'Bearer '+process.env.GROQ_API_KEY,'Content-Type':'application/json'},
    body:JSON.stringify({
      model,
      messages,
      temperature:0,
      reasoning_effort:'low',
      max_completion_tokens:maxTokens,
      response_format:{
        type:'json_schema',
        json_schema:{name:'acc_demo_case_classification',strict:true,schema:responseSchema}
      }
    }),
    signal:AbortSignal.timeout(45000)
  });
  updateGroqRateState(response);
  if(!response.ok){
    const body=await response.text();
    const error=new Error('Groq API returned HTTP '+response.status+': '+body.slice(0,240));
    error.status=response.status;
    error.retryableJson=response.status===400&&/json_validate_failed|Failed to generate JSON|Failed to validate JSON/i.test(body);
    const providerWait=Math.max(
      durationMs(response.headers.get('retry-after')),
      durationMs(response.headers.get('x-ratelimit-reset-tokens'))
    );
    error.retryMs=response.status===429?(providerWait||60000):providerWait;
    throw error;
  }
  const payload=await response.json();
  let parsed;
  try{
    parsed=parseJson(payload.choices&&payload.choices[0]&&payload.choices[0].message&&payload.choices[0].message.content);
  }catch(error){
    error.retryableJson=true;
    throw error;
  }
  const validated=validateAiResult(parsed,report);
  return new Map([[report.sequence,validated]]);
}
async function buildAnalyses(reports,useAi){
  const results=new Map();
  let groqCount=0, fallbackCount=0, failedBatches=0;
  if(!useAi){
    for(const report of reports){results.set(report.sequence,fallbackAnalysis(report));fallbackCount++;}
    return {results,groqCount,fallbackCount,failedBatches};
  }
  if(!process.env.GROQ_API_KEY)throw new Error('GROQ_API_KEY is required when --ai is selected.');
  const batchSize=1;
  for(let offset=0;offset<reports.length;offset+=batchSize){
    const originalBatch=reports.slice(offset,offset+batchSize);
    const pending=[originalBatch];
    while(pending.length){
      const batch=pending.shift();
      let attempt=0;
      while(true){
        try{
          const classified=await classifyBatch(batch);
          for(const report of batch){
            const value=classified.get(report.sequence);
            if(value){results.set(report.sequence,value);groqCount++;}
            else{results.set(report.sequence,fallbackAnalysis(report));fallbackCount++;}
          }
          await pause(900);
          break;
        }catch(error){
          if(error.status===413&&batch.length>1){
            const midpoint=Math.ceil(batch.length/2);
            pending.unshift(batch.slice(midpoint));
            pending.unshift(batch.slice(0,midpoint));
            console.warn('[demo AI] Splitting an oversized batch of '+batch.length+' reports.');
            break;
          }
          if(error.retryableJson&&attempt<2){
            const wait=1500*(attempt+1);
            console.warn('[demo AI] Incomplete/invalid JSON for report '+batch[0].sequence+'; retrying after '+Math.ceil(wait/1000)+'s (attempt '+(attempt+1)+'/2).');
            await pause(wait);
            groqRateState=null;
            attempt++;
            continue;
          }
          if(error.status===429&&attempt<3){
            const wait=Math.max(error.retryMs||0,1000)+350;
            console.warn('[demo AI] Rate limit reached; retrying batch after '+Math.ceil(wait/1000)+'s (attempt '+(attempt+1)+'/3).');
            await pause(wait);
            groqRateState=null;
            attempt++;
            continue;
          }
          failedBatches++;
          console.error('[demo AI batch '+batch.map(x=>x.sequence).join(',')+'] '+clean(error.message,240));
          for(const report of batch){results.set(report.sequence,fallbackAnalysis(report));fallbackCount++;}
          break;
        }
      }
    }
  }
  return {results,groqCount,fallbackCount,failedBatches};
}
function pdfEscape(value){
  return clean(value,180).normalize('NFKD').replace(/[^\x20-\x7E]/g,' ').replace(/\\/g,'\\\\').replace(/\(/g,'\\(').replace(/\)/g,'\\)');
}
function makeSyntheticPdf(lines){
  const expanded=[];
  for(const line of lines){
    const text=String(line||'').replace(/[^\x20-\x7E]/g,' ');
    for(let i=0;i<text.length;i+=82)expanded.push(text.slice(i,i+82));
  }
  const stream=expanded.slice(0,34).map((line,index)=>{
    const y=748-index*20;
    return 'BT /F1 10 Tf 48 '+y+' Td ('+pdfEscape(line)+') Tj ET';
  }).join('\n');
  const objects=[
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    '<< /Length '+Buffer.byteLength(stream,'binary')+' >>\nstream\n'+stream+'\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ];
  let pdf='%PDF-1.4\n';
  const offsets=[0];
  objects.forEach((object,index)=>{
    offsets.push(Buffer.byteLength(pdf,'binary'));
    pdf+=(index+1)+' 0 obj\n'+object+'\nendobj\n';
  });
  const xref=Buffer.byteLength(pdf,'binary');
  pdf+='xref\n0 6\n0000000000 65535 f \n';
  for(let i=1;i<offsets.length;i++)pdf+=String(offsets[i]).padStart(10,'0')+' 00000 n \n';
  pdf+='trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
  return Buffer.from(pdf,'binary');
}
function pathForStatus(status){
  const paths={
    'Received':[],
    'Under review':[['Received','Under review']],
    'Awaiting response':[['Received','Under review'],['Under review','Awaiting response']],
    'Investigation':[['Received','Under review'],['Under review','Investigation']],
    'ADR review':[['Received','Under review'],['Under review','ADR review']],
    'Tribunal referral':[['Received','Under review'],['Under review','Tribunal referral']],
    'Resolved':[['Received','Under review'],['Under review','Resolved']],
    'Closed':[['Received','Under review'],['Under review','Resolved'],['Resolved','Closed']]
  };
  if(status==='Withdrawn')return [];
  return paths[status]||[];
}
function scores(report,analysis,documentCount){
  const data=report.data,priority=analysis.priority;
  const formText=JSON.stringify(data).toLowerCase();
  const urgencyBase={Low:20,Normal:40,High:70,Urgent:90}[priority]||40;
  const urgency=Math.min(100,urgencyBase+(/limitation|court date|execution|eviction|custody|detained|urgent deadline|funds at risk/.test(formText)?10:0));
  const complexity=Math.min(100,20+Math.floor(report.narrative.length/180)+Math.min(25,documentCount*7)+(/multiple|several|complex|appeal|litigation|property|trust|estate/.test(formText)?12:0));
  const required=[data.s1_fullname,data.s1_email,data.s2_adv_fullname,data.s3_work_type,data.s5_complaint_details,data.s6_remedy];
  const complete=Math.round(required.filter(value=>Array.isArray(value)?value.length>0:String(value||'').trim().length>0).length/required.length*100);
  const evidence=0;
  const ageDays=Math.max(0,(Date.now()-report.receivedAt.getTime())/DAY);
  const overdue=report.dueAt&&report.dueAt.getTime()<Date.now()&&!['Resolved','Closed','Withdrawn'].includes(report.status);
  const processing=Math.min(100,Math.round((overdue?65:0)+Math.min(35,ageDays/3)));
  const overall=Math.round(urgency*.30+complexity*.15+(100-complete)*.15+(100-evidence)*.15+processing*.25);
  return {
    urgency_score:urgency,complexity_score:complexity,completeness_score:complete,
    evidence_readiness_score:evidence,processing_risk_score:processing,overall_score:overall,
    rationale:{
      urgency:'Synthetic test priority and explicit time-sensitive language only.',
      complexity:'Synthetic workload estimate based on narrative length, issue indicators and attached test documents.',
      completeness:'Presence of key test intake fields; not a judgment about truth or merits.',
      evidence_readiness:'Test evidence files are queued for extraction; 0% is recorded until extraction succeeds.',
      processing_risk:'Synthetic case age and test due date only. No statutory deadline is asserted.'
    }
  };
}
function statusForTask(report,index){
  if(report.status==='Resolved'||report.status==='Closed'||report.status==='Withdrawn')return 'Completed';
  if(index===0)return 'Open';
  if(index===1)return report.sequence%9===0?'Blocked':'In progress';
  return 'Open';
}
async function insertCase(client,report,analysis,officers,index,batchId=DEMO_BATCH_ID){
  // Use the same reference format as live submissions so the public tracking endpoint accepts demo cases.
  const reference='ACC-'+new Date().getUTCFullYear()+'-'+crypto.randomBytes(16).toString('hex').toUpperCase();
  const assignedTo=officers.length?officers[index%officers.length].id:null;
  const updatedAt=new Date(Math.min(Date.now(),report.receivedAt.getTime()+Math.min(30,report.sequence%47)*DAY));
  const dueAt=report.dueAt;
  const resolvedAt=report.status==='Resolved'||report.status==='Closed'||report.status==='Withdrawn'?updatedAt:null;
  const docCount=report.sequence%15===0?2:(report.sequence%4===0?1:0);
  const dbCase=await client.query(
    'INSERT INTO cases(reference,category,county,advocate_name,firm_name,status,priority,summary,complaint_data_enc,ai_analysis,assigned_to,received_at,updated_at,due_at,resolved_at,is_demo_data,demo_batch_id,demo_sequence) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,TRUE,$16,$17) RETURNING id,reference',
    [reference,analysis.category,report.county,report.advocate,report.firm,report.status,analysis.priority,'[SYNTHETIC DEMO] '+clean(analysis.summary,550),enc(report.data),JSON.stringify({...analysis,demo_data:true,demo_batch_id:batchId,demo_sequence:report.sequence,demo_advocate_level:report.advocateLevel,demo_court_level:report.court.level,demo_court_name:report.court.name,notice:'Synthetic test record; allegations, people, advocates, firms and proceedings are fictional.'}),assignedTo,report.receivedAt,updatedAt,dueAt,resolvedAt,batchId,report.sequence]
  );
  const caseId=dbCase.rows[0].id;
  await client.query(
    "INSERT INTO case_events(case_id,event_type,description,metadata,created_at) VALUES($1,'Complaint received',$2,$3,$4)",
    [caseId,'Synthetic test report imported; not a real complaint.',JSON.stringify({source:'demo_seed',demo_batch_id:batchId,sequence:report.sequence}),report.receivedAt]
  );
  const transitions=pathForStatus(report.status);
  for(let step=0;step<transitions.length;step++){
    const transition=transitions[step];
    const at=new Date(Math.min(updatedAt.getTime(),report.receivedAt.getTime()+(step+1)*Math.max(1,Math.floor((updatedAt.getTime()-report.receivedAt.getTime())/Math.max(1,transitions.length)))));
    await client.query(
      'INSERT INTO case_workflow_transitions(case_id,from_status,to_status,reason,created_at) VALUES($1,$2,$3,$4,$5)',
      [caseId,transition[0],transition[1],'Synthetic workflow placement for dashboard testing only; not a real procedural decision or statutory step.',at]
    );
    await client.query(
      'INSERT INTO case_events(case_id,event_type,description,metadata,created_at) VALUES($1,$2,$3,$4,$5)',
      [caseId,'Synthetic stage: '+transition[1],'Demo workflow state inserted to exercise case-management views.',JSON.stringify({source:'demo_seed',from_status:transition[0],to_status:transition[1]}),at]
    );
  }
  if(report.status==='Withdrawn'){
    const createdAt=new Date(Math.min(updatedAt.getTime(),report.receivedAt.getTime()+5*DAY));
    await client.query(
      "INSERT INTO case_public_requests(case_id,request_type,recipient_scope,message_enc,status,response_enc,created_at,updated_at,resolved_at) VALUES($1,'withdrawal','committee',$2,'Approved',$3,$4,$5,$5)",
      [caseId,enc({body:'SYNTHETIC DEMO WITHDRAWAL REQUEST. The fictional complainant asks to discontinue this test complaint.'}),enc({body:'SYNTHETIC DEMO RESPONSE. This sample request is marked approved solely to exercise the workflow; it is not a real Commission decision.'}),createdAt,updatedAt]
    );
    await client.query(
      "INSERT INTO case_events(case_id,event_type,description,metadata,created_at) VALUES($1,'Synthetic withdrawal request','Demo withdrawal request and outcome inserted for workflow testing only.',$2,$3)",
      [caseId,JSON.stringify({source:'demo_seed',status:'Approved',demo_batch_id:batchId}),createdAt]
    );
  }else if(report.sequence%10===0){
    const publicStatuses=['Submitted','Acknowledged','Under review','Action taken','Declined'];
    const requestStatus=publicStatuses[report.sequence%publicStatuses.length];
    const createdAt=new Date(Math.min(updatedAt.getTime(),report.receivedAt.getTime()+4*DAY));
    const resolvedRequest=['Action taken','Declined'].includes(requestStatus);
    const responseEnc=resolvedRequest?enc({body:'SYNTHETIC DEMO RESPONSE. This text exists only to exercise the public follow-up workflow.'}):null;
    await client.query(
      'INSERT INTO case_public_requests(case_id,request_type,recipient_scope,message_enc,status,response_enc,created_at,updated_at,resolved_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [caseId,'concern','committee',enc({body:'SYNTHETIC DEMO CONCERN. The fictional complainant requests a neutral progress update and records the following concern for workflow testing.'}),requestStatus,responseEnc,createdAt,updatedAt,resolvedRequest?updatedAt:null]
    );
    await client.query(
      "INSERT INTO case_events(case_id,event_type,description,metadata,created_at) VALUES($1,'Synthetic public concern','Demo follow-up request inserted for tracking workflow tests.',$2,$3)",
      [caseId,JSON.stringify({source:'demo_seed',request_status:requestStatus}),createdAt]
    );
  }
  const taskDefinitions=[
    ['Verify intake particulars','verification','Intake','Compare the synthetic complainant and respondent particulars; record missing items.'],
    ['Review evidence register','evidence','Intake','Review the synthetic evidence descriptions and confirm whether uploaded demo files extract correctly.'],
    ['Prepare neutral case chronology','assessment','Preliminary review','Build a chronology from the synthetic dates; do not infer legal deadlines or findings.']
  ];
  for(let taskIndex=0;taskIndex<taskDefinitions.length;taskIndex++){
    const task=taskDefinitions[taskIndex],taskStatus=statusForTask(report,taskIndex);
    const taskDue=new Date(Date.now()+((report.sequence*3+taskIndex*7)%39-10)*DAY);
    await client.query(
      'INSERT INTO case_tasks(case_id,title,description,task_type,stage,status,priority,assigned_to,created_at,updated_at,due_at,completed_at) VALUES($1,$2,$3,$4,$5,$6,$7,NULL,$8,NOW(),$9,$10)',
      [caseId,'[DEMO] '+task[0],task[3]+' TEST SCHEDULE ONLY — not a statutory deadline.',task[1],task[2],taskStatus,analysis.priority,report.receivedAt,taskDue,taskStatus==='Completed'?updatedAt:null]
    );
  }
  const documentLines=[
    'ADVOCATES COMPLAINTS COMMISSION — SYNTHETIC TEST EVIDENCE',
    'NOT A REAL COURT DOCUMENT. NOT ISSUED BY ANY COURT OR ADVOCATE.',
    'Demo batch: '+DEMO_BATCH_ID,
    'Demo case reference: '+reference,
    'Demo court / forum: '+report.court.name,
    'Demo case number: '+report.caseNumber,
    'Demo complainant: '+report.complainant,
    'Demo respondent: '+report.advocate,
    'Document label: '+report.evidenceTitle,
    'Synthetic narrative excerpt: '+report.narrative.slice(0,380),
    'This file is fabricated only to test local PDF text extraction and evidence review.',
    'No real person, firm, transaction, case number or judicial record is represented.'
  ];
  for(let docIndex=0;docIndex<docCount;docIndex++){
    const pdf=makeSyntheticPdf(documentLines.concat(['Synthetic exhibit number: '+(docIndex+1)]));
    const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key(),iv);
    const encrypted=Buffer.concat([cipher.update(pdf),cipher.final()]);
    await client.query(
      "INSERT INTO case_documents(case_id,filename,mime_type,byte_size,content,iv,auth_tag,extraction_status,extraction_method,next_extraction_at) VALUES($1,$2,'application/pdf',$3,$4,$5,$6,'queued',NULL,NOW())",
      [caseId,'DEMO-'+String(report.sequence).padStart(4,'0')+'-EXHIBIT-'+(docIndex+1)+'.pdf',pdf.length,encrypted,iv,cipher.getAuthTag()]
    );
  }
  const score=scores(report,analysis,docCount);
  await client.query(
    'INSERT INTO case_scores(case_id,urgency_score,complexity_score,completeness_score,evidence_readiness_score,processing_risk_score,overall_score,rationale) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
    [caseId,score.urgency_score,score.complexity_score,score.completeness_score,score.evidence_readiness_score,score.processing_risk_score,score.overall_score,JSON.stringify(score.rationale)]
  );
  return {reference:reference,caseId:caseId,assigned:!!assignedTo,documents:docCount,score:score.overall_score};
}
function usage(){
  console.log('Usage: node scripts/seed-demo-cases.js --confirm-demo-seed [--count 300] [--ai] [--export-only] [--reset]');
  console.log('--ai          Classify synthetic reports one at a time using GROQ_API_KEY; invalid JSON falls back safely.');
  console.log('--export-only Write a JSON fixture without connecting to PostgreSQL.');
  console.log('--reset       Delete only this script batch (requires --confirm-demo-seed).');
  console.log('The seeder creates synthetic cases, tasks, events, workflow history and encrypted sample PDFs. It sends no email.');
}
async function main(){
  if(has('--help')||has('-h')){usage();return;}
  if(!has('--confirm-demo-seed')&&process.env.ALLOW_DEMO_SEED!=='YES')throw new Error('Explicit confirmation required. Add --confirm-demo-seed or set ALLOW_DEMO_SEED=YES.');
  const count=Number(arg('--count')||300);
  const exportOnly=has('--export-only');
  const useAi=has('--ai');
  if(!exportOnly&&!process.env.DATABASE_URL){
    throw new Error('DATABASE_URL is required for database seeding. No Groq requests were sent and no records were inserted. Set DATABASE_URL in your local .env to your target PostgreSQL database, or use --export-only.');
  }
  if(!exportOnly&&!has('--reset'))key();
  if(useAi&&!process.env.GROQ_API_KEY)throw new Error('--ai requires GROQ_API_KEY.');
  if(has('--reset')){
    if(exportOnly)throw new Error('--reset cannot be combined with --export-only.');
    const resetPool=new Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.NODE_ENV==='production'?{rejectUnauthorized:false}:undefined,max:1});
    const resetClient=await resetPool.connect();
    try{
      await resetClient.query('BEGIN');
      const deleted=await resetClient.query('DELETE FROM cases WHERE is_demo_data=TRUE AND demo_batch_id=$1 RETURNING id',[DEMO_BATCH_ID]);
      await resetClient.query('COMMIT');
      console.log('Deleted '+deleted.rowCount+' synthetic demo cases from batch '+DEMO_BATCH_ID+'.');
    }catch(error){
      try{await resetClient.query('ROLLBACK');}catch{}
      throw error;
    }finally{
      resetClient.release();
      await resetPool.end();
    }
    return;
  }
  if(!exportOnly){
    const probePool=new Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.NODE_ENV==='production'?{rejectUnauthorized:false}:undefined,max:1});
    try{
      await probePool.query('SELECT is_demo_data,demo_batch_id FROM cases LIMIT 0');
    }catch(error){
      throw new Error('PostgreSQL connection/schema check failed before any AI calls: '+error.message);
    }finally{
      await probePool.end();
    }
  }
  const reports=generateDemoCases(count);
  const analyses=await buildAnalyses(reports,useAi);
  if(exportOnly){
    const output=path.resolve(arg('--output')||('demo-cases-'+count+'.json'));
    const json=reports.map(report=>({...report,analysis:analyses.results.get(report.sequence)}));
    fs.writeFileSync(output,JSON.stringify({notice:'SYNTHETIC TEST DATA ONLY. Not real complaints or court records.',demo_batch_id:DEMO_BATCH_ID,cases:json},null,2));
    console.log(JSON.stringify({exported:json.length,file:output,groq_classified:analyses.groqCount,rule_fallback:analyses.fallbackCount,ai_batch_failures:analyses.failedBatches},null,2));
    return;
  }
  if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL is required unless --export-only is used.');
  key();
  const pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.NODE_ENV==='production'?{rejectUnauthorized:false}:undefined,max:4});
  const client=await pool.connect();
  try{
    const existing=await client.query('SELECT COUNT(*)::int count FROM cases WHERE is_demo_data=TRUE AND demo_batch_id=$1',[DEMO_BATCH_ID]);
    if(existing.rows[0].count>0)throw new Error('Batch '+DEMO_BATCH_ID+' already exists with '+existing.rows[0].count+' cases. Use --reset before reseeding this batch.');
    const staff=await client.query("SELECT id,role FROM staff_users WHERE active=TRUE AND role IN ('officer','investigator') ORDER BY created_at,id");
    const officers=staff.rows;
    console.log('Preparing '+count+' synthetic reports. Active assignment targets: '+officers.length+'.');
    await client.query('BEGIN');
    for(let i=0;i<reports.length;i++){
      const report=reports[i],analysis=analyses.results.get(report.sequence)||fallbackAnalysis(report);
      await insertCase(client,report,analysis,officers,i);
      if((i+1)%50===0)console.log('Inserted '+(i+1)+' / '+count+' demo cases.');
    }
    await client.query('COMMIT');
    const summary=await client.query(
      "SELECT COUNT(*)::int cases,COUNT(*) FILTER(WHERE assigned_to IS NOT NULL)::int assigned,COUNT(*) FILTER(WHERE status='Awaiting response')::int awaiting_response,COUNT(*) FILTER(WHERE priority IN ('Urgent','High'))::int urgent_or_high,COUNT(*) FILTER(WHERE category='Misappropriation of client funds')::int funds_reports FROM cases WHERE is_demo_data=TRUE AND demo_batch_id=$1",
      [DEMO_BATCH_ID]
    );
    const docs=await pool.query('SELECT COUNT(*)::int count FROM case_documents d JOIN cases c ON c.id=d.case_id WHERE c.is_demo_data=TRUE AND c.demo_batch_id=$1',[DEMO_BATCH_ID]);
    console.log(JSON.stringify({
      demo_batch_id:DEMO_BATCH_ID,
      ...summary.rows[0],
      sample_documents:docs.rows[0].count,
      groq_classified:analyses.groqCount,
      rule_fallback:analyses.fallbackCount,
      ai_batch_failures:analyses.failedBatches,
      emails_sent:0,
      note:'All records are synthetic. No email notifications were created. Sample task dates are test dates, not statutory deadlines.',
      agent_portal:'Cases are assigned across existing active officers/investigators. Unassigned tasks remain visible within each assigned case.'
    },null,2));
  }catch(error){
    try{await client.query('ROLLBACK');}catch{}
    throw error;
  }finally{
    client.release();
    await pool.end();
  }
}
if(require.main===module){
  main().catch(error=>{console.error('[demo data seeder]',error.message);process.exitCode=1;});
}
module.exports={DEMO_BATCH_ID,buildAnalyses,classifyBatch,fallbackAnalysis,insertCase,key,enc,makeSyntheticPdf};
