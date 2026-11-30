'use strict';
const assert = require('node:assert/strict');
const {generateDemoCases,COUNTIES,COURTS,SCENARIOS} = require('./demo-case-fixtures');
const fs = require('node:fs');

const reports=generateDemoCases(300);
const unique=values=>new Set(values).size;
assert.equal(reports.length,300,'The fixture generator must create 300 cases by default.');
assert.equal(SCENARIOS.length,30,'The dataset must cover 30 distinct complaint patterns.');
const requiredCategories=['Professional misconduct','Negligence / incompetence','Misappropriation of client funds','Conflict of interest','Failure to communicate','Delay / failure to act','Overcharging / fee dispute','Breach of undertaking','Other'];
for(const category of requiredCategories)assert.ok(SCENARIOS.some(item=>item.category===category),'Missing category: '+category);
assert.ok(reports.every(x=>x.narrative.includes(x.advocateLevel)),'Each narrative must identify its fictional advocate seniority profile.');
assert.equal(unique(reports.map(x=>x.complainant)),300,'Every report needs a distinct fictional complainant.');
assert.equal(unique(reports.map(x=>x.advocate)),300,'Every report needs a distinct fictional advocate.');
assert.equal(unique(reports.map(x=>x.narrative)),300,'Every report needs a distinct fact narrative.');
assert.equal(unique(reports.map(x=>x.caseNumber)),300,'Every report needs a unique synthetic court file reference.');
assert.ok(unique(reports.map(x=>x.county))>=35,'The dataset must cover a broad spread of counties.');
assert.ok(unique(reports.map(x=>x.court.name))>=20,'The dataset must cover multiple court levels and forums.');
assert.equal(unique(reports.map(x=>x.status)),9,'The dataset must exercise all eight seeded workflow states.');
assert.ok(reports.every(x=>x.data.demo_data===true),'Every record must be marked synthetic.');
assert.ok(reports.every(x=>x.data.s1_email.endsWith('@example.invalid')),'All test email addresses must use the reserved invalid domain.');
assert.ok(reports.every(x=>!x.data.s2_adv_email),'No advocate test email may be eligible for outbound email.');
assert.ok(reports.every(x=>x.referencePrefix.startsWith('DEMO-ACC-')),'Every tracking reference must be visibly marked as demo data.');
assert.ok(reports.every(x=>x.narrative.length>=300),'Each report must contain substantive facts, not a one-line placeholder.');
assert.ok(COUNTIES.length===47,'The county list must contain 47 entries.');
assert.ok(COURTS.length>=30,'The court/forum list must contain a broad set of venues.');

const seeder=fs.readFileSync('scripts/seed-demo-cases.js','utf8');
const schema=fs.readFileSync('schema.sql','utf8');
assert.match(seeder,/--confirm-demo-seed/,'Seeding must require explicit confirmation.');
assert.match(seeder,/DELETE FROM cases WHERE is_demo_data=TRUE AND demo_batch_id=\$1/,'Reset must be limited to the selected synthetic batch.');
assert.match(seeder,/emails_sent:0/,'Seeding must explicitly report that it sends no emails.');
assert.match(seeder,/case_documents/,'The seeder should create encrypted synthetic evidence documents.');
assert.match(seeder,/case_workflow_transitions/,'The seeder should create synthetic workflow history.');
assert.match(schema,/ADD COLUMN IF NOT EXISTS is_demo_data BOOLEAN NOT NULL DEFAULT FALSE/);
assert.match(schema,/ADD COLUMN IF NOT EXISTS demo_batch_id TEXT/);
assert.doesNotMatch(seeder,/api\.resend\.com|BREVO_API_KEY|RESEND_API_KEY/,'The seeder must not contact an email provider.');

process.stdout.write('Demo fixture checks passed: 300 unique reports, 30 complaint patterns, counties, venues, workflow states, and safe synthetic-data controls.\n');
