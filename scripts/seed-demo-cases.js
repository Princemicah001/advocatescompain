'use strict';

require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {createCanvas}=require('@napi-rs/canvas');
const {Pool} = require('pg');
const {generateDemoCases} = require('./demo-case-fixtures');

const DEMO_BATCH_ID = process.env.DEMO_BATCH_ID || 'ACC-DEMO-300-V1';
const CATEGORIES = [
  'Professional misconduct','Negligence / incompetence','Misappropriation of client funds',
  'Conflict of interest','Failure to communicate','Delay / failure to act',
  'Overcharging / fee dispute','Breach of undertaking','Other'
];
const DAY = 86400000;

function pad(value,size){return String(value).padStart(size,'0');}
function dateString(date){return date.toISOString().slice(0,10);}
function money(value){return 'KES '+Number(value||0).toLocaleString('en-KE');}
function shortDate(value){return value.toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'});}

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
function evidencePdf(report,reference,title,lines){
  return makeSyntheticPdf([
    'ADVOCATES COMPLAINTS COMMISSION — SYNTHETIC TEST EXHIBIT',
    'FICTIONAL TRAINING MATERIAL — NOT AN AUTHENTIC RECORD OR COURT DOCUMENT',
    'Case reference: '+reference,
    'Complainant: '+report.complainant,
    'Respondent: '+report.advocate,
    'Firm: '+report.firm,
    'Matter: '+report.scenario.work,
    'Exhibit: '+title,
    'Prepared only for software testing. Every person, date, amount, communication and transaction is invented.',
    '',
    ...lines,
    '',
    'Verification note: This exhibit is not proof of any real event, payment, instruction, agreement or misconduct.'
  ]);
}
function evidencePhoto(report,reference){
  const canvas=createCanvas(1200,850),ctx=canvas.getContext('2d');
  const gradient=ctx.createLinearGradient(0,0,1200,850);
  gradient.addColorStop(0,'#d9e2e8');gradient.addColorStop(1,'#8c9da8');
  ctx.fillStyle=gradient;ctx.fillRect(0,0,1200,850);
  // A photo-style synthetic scene, deliberately watermarked so it cannot be mistaken for real evidence.
  ctx.fillStyle='#c8c1ad';ctx.fillRect(80,190,1040,540);
  ctx.fillStyle='#8b9b8d';ctx.fillRect(80,190,1040,160);
  ctx.fillStyle='#a8b4b8';ctx.fillRect(140,370,920,360);
  ctx.fillStyle='#5f6d75';ctx.fillRect(205,440,280,210);
  ctx.fillStyle='#d6dce0';ctx.fillRect(540,430,430,24);
  ctx.fillStyle='#59666d';ctx.fillRect(540,475,360,18);
  ctx.fillStyle='#59666d';ctx.fillRect(540,515,390,18);
  ctx.fillStyle='#59666d';ctx.fillRect(540,555,300,18);
  ctx.fillStyle='rgba(255,255,255,.88)';ctx.fillRect(45,35,1110,110);
  ctx.fillStyle='#17232b';ctx.font='bold 34px Arial';ctx.fillText('SYNTHETIC PHOTO-STYLE EXHIBIT',75,82);
  ctx.font='22px Arial';ctx.fillText(report.scenario.work.slice(0,90),75,119);
  ctx.save();ctx.translate(600,500);ctx.rotate(-0.22);ctx.fillStyle='rgba(130,25,25,.28)';ctx.font='bold 78px Arial';ctx.textAlign='center';ctx.fillText('NOT A REAL PHOTOGRAPH',0,0);ctx.restore();
  ctx.fillStyle='#17232b';ctx.font='20px Arial';ctx.fillText('Case '+reference+'  |  '+report.county+'  |  '+report.sequence,65,795);
  return canvas.toBuffer('image/png');
}
function buildEvidenceArtifacts(report,reference){
  const n=report.sequence,amount=money(report.amount),date1=shortDate(report.receivedAt);
  const date2=shortDate(new Date(report.receivedAt.getTime()+9*DAY));
  const fileRef=report.data.s2_file_ref||'DEMO-FILE-'+String(n).padStart(5,'0');
  const caseNo=report.caseNumber;
  const story=clean(report.narrative,1300);
  const email=[
    'From: '+report.complainant+' <demo-client-'+n+'@example.invalid>',
    'To: '+report.advocate+' <demo-advocate-'+n+'@example.invalid>',
    'Date: '+date2,
    'Subject: Request for an update — '+fileRef,
    '',
    'Dear Counsel,',
    'I refer to our instructions concerning '+report.scenario.work+'. Please confirm the work completed, provide copies of the relevant documents and explain the outstanding item described in my complaint.',
    'For reference, the matter is '+caseNo+' and the amount discussed in the file is '+amount+'.',
    'Regards,',
    report.complainant,
    '',
    'Reply (synthetic): We acknowledge receipt. We are checking the file and will provide a written update with the supporting record.'
  ];
  const whatsapp=[
    'SYNTHETIC WHATSAPP EXPORT — DEMO CHAT',
    'Chat: '+report.complainant+' ↔ '+report.advocate,
    'Date range: '+date1+' to '+date2,
    '',
    date1+' 09:14 — '+report.complainant+': I am following up on '+report.scenario.work+'. Please send the current position and copies of the supporting records.',
    date1+' 11:32 — '+report.advocate+': I have noted your message. I will check with the office and revert.',
    date2+' 08:51 — '+report.complainant+': I still need the written reconciliation / filing confirmation / signed terms relevant to this matter.',
    date2+' 16:07 — '+report.advocate+': The file is being reviewed. I will respond after checking the documents.',
    '',
    'These messages are fabricated for interface and evidence-extraction testing; they are not a genuine chat or admission.'
  ];
  const agreement=[
    'SYNTHETIC CLIENT RETAINER / SERVICE AGREEMENT',
    'Date: '+date1,
    'Client: '+report.complainant,
    'Advocate: '+report.advocate,
    'Practice: '+report.firm,
    'Matter: '+report.scenario.work,
    'File reference: '+fileRef,
    'Related forum reference: '+caseNo,
    'Agreed professional fee / funds handled: '+amount,
    '',
    'Scope recorded for this fictional exercise:',
    '1. Receive and review the client instructions and source documents.',
    '2. Keep the client informed of material steps and provide copies of filed or executed documents.',
    '3. Maintain an itemised record of client funds, fees and disbursements where applicable.',
    '4. Return the client file and originals on request, subject to a proper record.',
    '',
    'Issue reflected in the synthetic complaint: '+report.scenario.category+'.',
    'This mock agreement is deliberately unsigned and is not a real retainer.'
  ];
  const payment=[
    'SYNTHETIC PAYMENT / ACCOUNTING RECORD',
    'Payer: '+report.complainant,
    'Payee / receiving office: '+report.firm,
    'Reference: '+fileRef,
    'Amount: '+amount,
    'Date recorded: '+date1,
    'Narrative link: '+report.scenario.work,
    'Purpose: Professional fees, completion funds or settlement accounting as described in the synthetic complaint.',
    'Status: DEMO RECORD — no actual money moved.',
    'Reconciliation note: The fictional complainant requests an itemised statement showing amount received, deductions, disbursements and balance.'
  ];
  const registry=[
    'SYNTHETIC REGISTRY / FILING COMMUNICATION',
    'Forum shown in test record: '+report.court.name,
    'Reference shown in test record: '+caseNo,
    'Party / client: '+report.complainant,
    'Advocate: '+report.advocate,
    'Date of fictional query: '+date2,
    'Subject: Request for filing status / stamped copy / registry presentation receipt',
    'This mock notice records that the complainant requested confirmation of the filing or registry step. It does not represent an actual court registry record or judicial direction.'
  ];
  const undertaking=[
    'SYNTHETIC COMPLETION UNDERTAKING / TRANSACTION NOTE',
    'Transaction: '+report.scenario.work,
    'Client: '+report.complainant,
    'Advocate: '+report.advocate,
    'File: '+fileRef,
    'Date: '+date1,
    'Funds / consideration referred to in instructions: '+amount,
    'The fictional note records that completion documents and funds were to be exchanged against the stated transaction steps. The complainant says the completion position and outstanding conditions were not clearly explained.',
    'This is not a genuine undertaking and creates no legal obligation.'
  ];
  const correspondence=[
    'SYNTHETIC CORRESPONDENCE BUNDLE',
    'Matter: '+report.scenario.work,
    'File: '+fileRef,
    'Related reference: '+caseNo,
    'Complainant: '+report.complainant,
    'Respondent: '+report.advocate,
    'First request ('+date1+'): Please provide a status update and copies of the relevant records.',
    'Follow-up ('+date2+'): Please identify the outstanding item, the action taken and the expected next update.',
    'Office response (synthetic): The request has been received and the file is being checked.',
    'Context: '+story.slice(0,700)
  ];
  let choices=[];
  switch(report.scenario.id){
    case 1: choices=[['Client retainer agreement',agreement],['Client-account / completion reconciliation',payment],['Email correspondence',email]];break;
    case 2: case 13: choices=[['Settlement agreement and disbursement schedule',agreement],['Settlement payment record',payment],['WhatsApp messages',whatsapp]];break;
    case 3: case 15: choices=[['Completion / settlement agreement',undertaking],['Email correspondence',email],['WhatsApp messages',whatsapp]];break;
    case 4: case 14: choices=[['Client instructions and service agreement',agreement],['Registry / filing correspondence',registry],['Email correspondence',email]];break;
    case 5: case 6: case 7: case 8: choices=[['Client retainer agreement',agreement],['Registry / court filing communication',registry],['WhatsApp messages',whatsapp]];break;
    case 9: case 10: case 16: case 17: choices=[['Consultation / engagement correspondence',correspondence],['Email correspondence',email],['WhatsApp messages',whatsapp]];break;
    case 11: case 12: choices=[['Estate administration engagement and records',agreement],['Beneficiary correspondence',email],['Supporting records request',correspondence]];break;
    default: choices=[['Client retainer agreement',agreement],['Email correspondence',email],['Supporting correspondence',correspondence]];
  }
  const artifacts=[];
  // Roughly one in seven records intentionally has no attachments; the rest receive 1–3 relevant exhibits.
  if(n%7===0)return artifacts;
  const count=n%5===0?3:(n%3===0?2:1);
  for(let i=0;i<count;i++){
    const [title,lines]=choices[(n+i)%choices.length];
    const slug=title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
    artifacts.push({filename:'DEMO-'+String(n).padStart(4,'0')+'-'+slug+'.pdf',mimeType:'application/pdf',buffer:evidencePdf(report,reference,title,lines)});
  }
  if(n%4===0&&artifacts.length<5){
    artifacts.push({filename:'DEMO-'+String(n).padStart(4,'0')+'-supporting-photo.png',mimeType:'image/png',buffer:evidencePhoto(report,reference)});
  }
  return artifacts;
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
  if(status==='Withdrawn')return [['Received','Under review'],['Under review','Withdrawn']];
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
      evidence_readiness:'Synthetic exhibits are attached where present; extraction remains pending until the evidence worker processes them.',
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
  // Insert the parent case first so every dependent row has a real, transaction-local UUID.
  const reference='ACC-'+new Date().getUTCFullYear()+'-'+crypto.randomBytes(16).toString('hex').toUpperCase();
  const assignedTo=officers.length?officers[index%officers.length].id:null;
  const updatedAt=new Date(Math.min(Date.now(),report.receivedAt.getTime()+Math.min(30,report.sequence%47)*DAY));
  const dueAt=report.dueAt;
  const resolvedAt=['Resolved','Closed','Withdrawn'].includes(report.status)?updatedAt:null;
  const caseResult=await client.query(
    'INSERT INTO cases(reference,category,county,advocate_name,firm_name,status,priority,summary,complaint_data_enc,ai_analysis,assigned_to,received_at,updated_at,due_at,resolved_at,is_demo_data,demo_batch_id,demo_sequence) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,TRUE,$16,$17) RETURNING id,reference',
    [reference,analysis.category||report.scenario.category,report.county,report.advocate,report.firm,report.status,analysis.priority||'Normal',clean(analysis.summary||'Synthetic complaint; human review required.',600),enc(report.data),JSON.stringify(analysis),assignedTo,report.receivedAt,updatedAt,dueAt,resolvedAt,batchId,report.sequence]
  );
  const caseId=caseResult.rows[0].id;
  await client.query(
    "INSERT INTO case_events(case_id,event_type,description,metadata,created_at) VALUES($1,'Complaint received','Synthetic complaint created by the administrator test generator. No email was sent.',$2,$3)",
    [caseId,JSON.stringify({source:'admin_test_generator',synthetic:true,sequence:report.sequence,batch_id:batchId}),report.receivedAt]
  );

  const taskDefinitions=[
    {title:'Completeness and jurisdiction review',description:'Check the synthetic intake particulars and identify jurisdictional questions.',type:'intake',stage:'Intake'},
    {title:'Evidence register review',description:'Review the synthetic exhibits and identify missing or unreadable material.',type:'evidence',stage:'Evidence'},
    {title:'Respondent particulars verification',description:'Verify the fictional respondent and firm particulars within this test record.',type:'verification',stage:'Verification'}
  ];
  for(let taskIndex=0;taskIndex<taskDefinitions.length;taskIndex++){
    const task=taskDefinitions[taskIndex],taskStatus=statusForTask(report,taskIndex);
    const taskDue=dueAt?new Date(dueAt.getTime()+taskIndex*2*DAY):null;
    await client.query(
      'INSERT INTO case_tasks(case_id,title,description,task_type,stage,status,priority,assigned_to,due_at,completed_at,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
      [caseId,task.title,task.description,task.type,task.stage,taskStatus,analysis.priority||'Normal',assignedTo,taskDue,taskStatus==='Completed'?updatedAt:null,report.receivedAt,updatedAt]
    );
  }

  const transitions=pathForStatus(report.status);
  for(let transitionIndex=0;transitionIndex<transitions.length;transitionIndex++){
    const [fromStatus,toStatus]=transitions[transitionIndex];
    const fraction=(transitionIndex+1)/(transitions.length+1);
    const occurredAt=new Date(report.receivedAt.getTime()+(updatedAt.getTime()-report.receivedAt.getTime())*fraction);
    await client.query(
      'INSERT INTO case_workflow_transitions(case_id,actor_id,from_status,to_status,reason,created_at) VALUES($1,NULL,$2,$3,$4,$5)',
      [caseId,fromStatus,toStatus,'Synthetic workflow history for administrator testing; not a real Commission decision.',occurredAt]
    );
    await client.query(
      "INSERT INTO case_events(case_id,event_type,description,metadata,created_at) VALUES($1,'Case status changed',$2,$3,$4)",
      [caseId,'Synthetic status progression: '+fromStatus+' → '+toStatus,JSON.stringify({from_status:fromStatus,to_status:toStatus,synthetic:true}),occurredAt]
    );
  }

  const evidenceArtifacts=buildEvidenceArtifacts(report,reference);
  const docCount=evidenceArtifacts.length;
  for(const artifact of evidenceArtifacts){
    const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key(),iv);
    const encrypted=Buffer.concat([cipher.update(artifact.buffer),cipher.final()]);
    await client.query(
      "INSERT INTO case_documents(case_id,filename,mime_type,byte_size,content,iv,auth_tag,extraction_status,extraction_method,next_extraction_at) VALUES($1,$2,$3,$4,$5,$6,$7,'queued',NULL,NOW())",
      [caseId,artifact.filename,artifact.mimeType,artifact.buffer.length,encrypted,iv,cipher.getAuthTag()]
    );
  }
  const score=scores(report,analysis,docCount);
  await client.query(
    'INSERT INTO case_scores(case_id,urgency_score,complexity_score,completeness_score,evidence_readiness_score,processing_risk_score,overall_score,rationale) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
    [caseId,score.urgency_score,score.complexity_score,score.completeness_score,score.evidence_readiness_score,score.processing_risk_score,score.overall_score,JSON.stringify(score.rationale)]
  );
  return {reference:caseResult.rows[0].reference,caseId:caseId,assigned:!!assignedTo,documents:docCount,score:score.overall_score};
}
function usage(){
  console.log('Usage: node scripts/seed-demo-cases.js --confirm-demo-seed [--count 300] [--ai] [--export-only] [--reset]');
  console.log('--ai          Classify synthetic reports one at a time using GROQ_API_KEY; invalid JSON falls back safely.');
  console.log('--export-only Write a JSON fixture without connecting to PostgreSQL.');
  console.log('--reset       Delete only this script batch (requires --confirm-demo-seed).');
  console.log('The seeder creates synthetic cases, assigned review tasks, case events, workflow transitions, scores and encrypted sample evidence. It sends no email.');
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
module.exports={DEMO_BATCH_ID,buildAnalyses,classifyBatch,fallbackAnalysis,insertCase,key,enc,makeSyntheticPdf,buildEvidenceArtifacts,evidencePhoto};
