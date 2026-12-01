'use strict';

const path=require('node:path');
const {buildDemoCase}=require('./scripts/demo-case-fixtures');
const demo=require('./scripts/seed-demo-cases');
const TEST_BATCH_ID='ACC-TEST-GENERATOR-V1';
const state={running:false,target:0,completed:0,aiEnabled:true,startedAt:null,stoppedAt:null,currentSequence:null,lastCase:null,lastError:null,lastMode:null,stopRequested:false,loop:null};
function snapshot(extra={}){return{enabled:true,batch_id:TEST_BATCH_ID,running:state.running,target:state.target,completed:state.completed,remaining:Math.max(0,state.target-state.completed),progress:state.target?Math.min(100,Math.round(state.completed/state.target*100)):0,ai_enabled:state.aiEnabled,started_at:state.startedAt,stopped_at:state.stoppedAt,current_sequence:state.currentSequence,stop_requested:state.stopRequested,last_case:state.lastCase,last_error:state.lastError,last_mode:state.lastMode,...extra};}
module.exports=function registerTestGenerator({app,pool,auth,roles,audit}){
 app.get('/test',(req,res)=>res.sendFile(path.join(__dirname,'test.html')));
 app.get('/api/test/status',auth,roles('admin'),async(req,res)=>{
  try{const result=await pool.query('SELECT COUNT(*)::int count,COALESCE(MAX(demo_sequence),0)::int last_sequence FROM cases WHERE is_demo_data=TRUE AND demo_batch_id=$1',[TEST_BATCH_ID]);state.completed=Math.max(state.completed,Number(result.rows[0].last_sequence)||Number(result.rows[0].count)||0);res.setHeader('Cache-Control','no-store, private');res.json(snapshot({database_count:Number(result.rows[0].count)||0}));}
  catch(error){console.error('[test generator status]',error.message);res.status(503).json({error:'Generator status is temporarily unavailable.'});}
 });
 app.post('/api/test/start',auth,roles('admin'),async(req,res)=>{
  const target=Number(req.body?.count??300),useAi=req.body?.ai!==false;
  if(!Number.isInteger(target)||target<1||target>300)return res.status(400).json({error:'Choose a total between 1 and 300 synthetic complaints.'});
  if(useAi&&!process.env.GROQ_API_KEY)return res.status(503).json({error:'AI generation is selected but GROQ_API_KEY is not configured. Turn off AI generation to use the synthetic fixture narratives.'});
  if(state.running)return res.status(409).json({error:'A generation job is already running.'});
  try{
   const existing=await pool.query('SELECT COUNT(*)::int count,COALESCE(MAX(demo_sequence),0)::int last_sequence FROM cases WHERE is_demo_data=TRUE AND demo_batch_id=$1',[TEST_BATCH_ID]);
   const completed=Math.max(Number(existing.rows[0].last_sequence)||0,Number(existing.rows[0].count)||0);
   if(completed>=target)return res.status(409).json({error:'The requested total has already been generated. Choose a higher total or reset this test batch first.'});
   state.target=target;state.completed=completed;state.aiEnabled=useAi;state.running=true;state.stopRequested=false;state.startedAt=new Date().toISOString();state.stoppedAt=null;state.currentSequence=null;state.lastError=null;state.lastMode=null;
   await audit(req,'test.generator.start','demo_batch',TEST_BATCH_ID,{target,completed,ai_enabled:useAi});
   state.loop=runSequentially(pool).catch(error=>{state.lastError=String(error.message||'Generation failed').slice(0,500);state.running=false;state.stopRequested=false;state.currentSequence=null;state.stoppedAt=new Date().toISOString();console.error('[test generator]',state.lastError);});
   res.json(snapshot({message:'Generation started. Each complaint is committed before the next is generated.'}));
  }catch(error){state.running=false;res.status(503).json({error:'The generator could not start: '+String(error.message||'Database error').slice(0,180)});}
 });
 app.post('/api/test/stop',auth,roles('admin'),async(req,res)=>{
  if(!state.running)return res.json(snapshot({message:'No generation job is running.'}));
  state.stopRequested=true;await audit(req,'test.generator.stop','demo_batch',TEST_BATCH_ID,{completed:state.completed,target:state.target});
  res.json(snapshot({message:'Stop requested. The current complaint will finish its database transaction before generation stops.'}));
 });
 app.post('/api/test/reset',auth,roles('admin'),async(req,res)=>{
  if(state.running)return res.status(409).json({error:'Stop generation and wait for it to finish before resetting the batch.'});
  if(req.body?.confirm!==TEST_BATCH_ID)return res.status(400).json({error:'Confirmation does not match the test batch identifier.'});
  const client=await pool.connect();
  try{await client.query('BEGIN');const removed=await client.query('DELETE FROM cases WHERE is_demo_data=TRUE AND demo_batch_id=$1 RETURNING id',[TEST_BATCH_ID]);await client.query('COMMIT');state.completed=0;state.target=0;state.lastCase=null;state.lastError=null;state.currentSequence=null;state.lastMode=null;try{await audit(req,'test.generator.reset','demo_batch',TEST_BATCH_ID,{deleted:removed.rowCount});}catch(auditError){console.error('[test generator audit]',auditError.message);}res.json(snapshot({deleted:removed.rowCount,message:'Only this test-generator batch was deleted.'}));}
  catch(error){try{await client.query('ROLLBACK');}catch{}res.status(503).json({error:'The test batch could not be reset.'});}
  finally{client.release();}
 });
};
async function runSequentially(pool){
 const staff=await pool.query("SELECT id,role FROM staff_users WHERE active=TRUE AND role IN ('officer','investigator') ORDER BY created_at,id");
 while(state.running&&!state.stopRequested&&state.completed<state.target){
  const sequence=state.completed+1;state.currentSequence=sequence;state.lastError=null;
  const report=buildDemoCase(sequence-1);
  const analyses=await demo.buildAnalyses([report],state.aiEnabled);
  const analysis=analyses.results.get(sequence)||demo.fallbackAnalysis(report);
  const client=await pool.connect();let inserted;
  try{await client.query('BEGIN');inserted=await demo.insertCase(client,report,analysis,staff.rows,sequence-1,TEST_BATCH_ID);await client.query('COMMIT');}
  catch(error){try{await client.query('ROLLBACK');}catch{}throw error;}
  finally{client.release();}
  state.completed=sequence;state.lastCase={sequence,reference:inserted.reference,category:analysis.category,advocate:report.advocate,firm:report.firm,status:report.status,ai_generated:!!analysis.ai_available,documents:inserted.documents};
  state.lastMode=analysis.ai_available?'AI generated':'Fixture fallback';state.currentSequence=null;
  console.log('[test generator] committed '+sequence+'/'+state.target+' '+inserted.reference+' ('+state.lastMode+')');
  if(state.completed<state.target&&state.running&&!state.stopRequested)await new Promise(resolve=>setTimeout(resolve,450));
 }
 state.running=false;state.stopRequested=false;state.currentSequence=null;state.stoppedAt=new Date().toISOString();if(state.completed>=state.target)state.lastError=null;
}
