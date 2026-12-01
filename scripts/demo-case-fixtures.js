'use strict';

const COUNTIES = [
  'Mombasa','Kwale','Kilifi','Tana River','Lamu','Taita Taveta','Garissa','Wajir','Mandera','Marsabit',
  'Isiolo','Meru','Tharaka Nithi','Embu','Kitui','Machakos','Makueni','Nyandarua','Nyeri','Kirinyaga',
  'Murang’a','Kiambu','Turkana','West Pokot','Samburu','Trans Nzoia','Uasin Gishu','Elgeyo Marakwet',
  'Nandi','Baringo','Laikipia','Nakuru','Narok','Kajiado','Kericho','Bomet','Kakamega','Vihiga',
  'Bungoma','Busia','Siaya','Kisumu','Homa Bay','Migori','Kisii','Nyamira','Nairobi'
];

const COURTS = [
  {name:"Milimani Chief Magistrate's Court — Civil Division",level:'Magistrates Court',county:'Nairobi',code:'MIL-CM'},
  {name:"Milimani Chief Magistrate's Court — Criminal Division",level:'Magistrates Court',county:'Nairobi',code:'MIL-CRM'},
  {name:"Nairobi Children's Court",level:'Specialised Court',county:'Nairobi',code:'NBI-CH'},
  {name:"High Court at Nairobi — Family Division",level:'High Court',county:'Nairobi',code:'NBI-FAM'},
  {name:"High Court at Nairobi — Commercial and Tax Division",level:'High Court',county:'Nairobi',code:'NBI-COM'},
  {name:"High Court at Nairobi — Civil Division",level:'High Court',county:'Nairobi',code:'NBI-CIV'},
  {name:"High Court at Mombasa",level:'High Court',county:'Mombasa',code:'MBA-HC'},
  {name:"High Court at Kisumu",level:'High Court',county:'Kisumu',code:'KSM-HC'},
  {name:"High Court at Kakamega",level:'High Court',county:'Kakamega',code:'KAK-HC'},
  {name:"Environment and Land Court at Nairobi",level:'Environment and Land Court',county:'Nairobi',code:'NBI-ELC'},
  {name:"Environment and Land Court at Nakuru",level:'Environment and Land Court',county:'Nakuru',code:'NKR-ELC'},
  {name:"Environment and Land Court at Kisumu",level:'Environment and Land Court',county:'Kisumu',code:'KSM-ELC'},
  {name:"Employment and Labour Relations Court at Nairobi",level:'Employment and Labour Relations Court',county:'Nairobi',code:'NBI-ELRC'},
  {name:"Employment and Labour Relations Court at Mombasa",level:'Employment and Labour Relations Court',county:'Mombasa',code:'MBA-ELRC'},
  {name:"Court of Appeal at Nairobi",level:'Court of Appeal',county:'Nairobi',code:'NBI-CA'},
  {name:"Court of Appeal at Kisumu",level:'Court of Appeal',county:'Kisumu',code:'KSM-CA'},
  {name:"Supreme Court of Kenya — Nairobi",level:'Supreme Court',county:'Nairobi',code:'SC-NBI'},
  {name:"Kadhi's Court at Mombasa",level:'Kadhi Court',county:'Mombasa',code:'MBA-KAD'},
  {name:"Small Claims Court at Nairobi",level:'Specialised Court',county:'Nairobi',code:'NBI-SCC'},
  {name:"Business Premises Rent Tribunal at Nairobi",level:'Tribunal',county:'Nairobi',code:'NBI-BPRT'},
  {name:"Tax Appeals Tribunal at Nairobi",level:'Tribunal',county:'Nairobi',code:'NBI-TAT'},
  {name:"Co-operative Tribunal at Nairobi",level:'Tribunal',county:'Nairobi',code:'NBI-CT'},
  {name:"Public Procurement Administrative Review Board — Nairobi",level:'Administrative Review Board',county:'Nairobi',code:'NBI-PPRB'},
  {name:"Mombasa Chief Magistrate's Court",level:'Magistrates Court',county:'Mombasa',code:'MBA-CM'},
  {name:"Kisumu Chief Magistrate's Court",level:'Magistrates Court',county:'Kisumu',code:'KSM-CM'},
  {name:"Eldoret Chief Magistrate's Court",level:'Magistrates Court',county:'Uasin Gishu',code:'ELD-CM'},
  {name:"Nakuru Chief Magistrate's Court",level:'Magistrates Court',county:'Nakuru',code:'NKR-CM'},
  {name:"Meru Chief Magistrate's Court",level:'Magistrates Court',county:'Meru',code:'MER-CM'},
  {name:"Garissa High Court",level:'High Court',county:'Garissa',code:'GSA-HC'},
  {name:"Machakos High Court",level:'High Court',county:'Machakos',code:'MKS-HC'},
  {name:"Nyeri High Court",level:'High Court',county:'Nyeri',code:'NYR-HC'},
  {name:"Kisii Chief Magistrate's Court",level:'Magistrates Court',county:'Kisii',code:'KSI-CM'},
  {name:"Kakamega Chief Magistrate's Court",level:'Magistrates Court',county:'Kakamega',code:'KAK-CM'},
  {name:"Bungoma Chief Magistrate's Court",level:'Magistrates Court',county:'Bungoma',code:'BGM-CM'},
  {name:"Kiambu Chief Magistrate's Court",level:'Magistrates Court',county:'Kiambu',code:'KBU-CM'}
];

const SCENARIOS = [
  {id:1,category:'Misappropriation of client funds',work:'Conveyancing and client account',relationship:'I AM A CLIENT',remedies:['HAVE MY DOCUMENTS/FILE RETURNED TO ME','RESOLVE MY DISPUTE WITH THE ADVOCATE'],story:"I instructed the advocate to hold the purchase completion funds pending registration and release of the transfer documents. I transferred {{amount}} in two tranches on {{date1}} and {{date2}}, and I kept the bank confirmations and a client-account acknowledgement. Registration was not completed by the date discussed. On {{date3}} I asked for a client-account reconciliation and copies of the completion statements. I received a short message saying the funds were being checked, but no ledger or proof of disbursement. {{variantFact}} The property transaction is still unresolved and I do not know what balance, if any, remains in the client account. The relevant conveyancing file is {{fileRef}}. I ask for an accounting, preservation of the client ledger and return of any undisputed balance. I understand the advocate should be given an opportunity to explain the transactions."},
  {id:2,category:'Misappropriation of client funds',work:'Personal injury settlement and disbursement',relationship:'I AM A FORMER CLIENT',remedies:['RESOLVE MY DISPUTE WITH THE ADVOCATE','RECEIVE AN APOLOGY'],story:"A settlement of {{amount}} was recorded in my injury claim after negotiations concluded on {{date1}}. I was told that deductions and disbursements would be itemised before the net balance was paid. The advocate later sent a message stating that the insurer had remitted the money, but the amount received by me does not match the figure in the settlement communication. I have requested the bank remittance advice, fee note and disbursement schedule on {{date2}} and {{date3}}. {{variantFact}} I have not been given a complete reconciliation. My file reference is {{fileRef}} and the court record is {{caseNo}} at {{court}}. I ask for the settlement statement and supporting records so the difference can be understood; I am not asking the Commission to assume that a shortfall proves dishonesty."},
  {id:3,category:'Breach of undertaking',work:'Land sale and completion undertaking',relationship:'I AM A CLIENT',remedies:['RESOLVE MY DISPUTE WITH THE ADVOCATE','HAVE MY DOCUMENTS/FILE RETURNED TO ME'],story:"The advocate acted in a land sale involving parcel {{parcel}} and wrote to the other side on {{date1}} confirming that specified completion documents and funds would be exchanged against registration. I relied on that written undertaking when I released the signed transfer and original completion papers. The registration did not proceed by the date indicated, and the other side now says it is awaiting a missing discharge and consent. I asked the advocate for a status report on {{date2}}. {{variantFact}} The transaction has remained incomplete for about {{days}} days. The file is {{fileRef}} and the related proceedings are recorded as {{caseNo}} at {{court}}. I ask for a clear account of the outstanding conditions and preservation or return of the originals."},
  {id:4,category:'Delay / failure to act',work:'Conveyancing and title registration',relationship:'I AM A CLIENT',remedies:['IMPROVE THE SERVICE PROVIDED WITH THE ADVOCATE','HAVE MY DOCUMENTS/FILE RETURNED TO ME'],story:"I paid for a transfer and registration concerning parcel {{parcel}}. The advocate confirmed receiving the signed transfer, identification documents and rates clearance on {{date1}}. I was initially told registration would follow after the registry presentation. When I checked on {{date2}}, I was given a different explanation about a missing document. I supplied that document on {{date3}}, but have not received a presentation receipt, requisition or updated search. {{variantFact}} I have spent about {{days}} days seeking a traceable update. The matter is linked to {{caseNo}} at {{court}} and the conveyancing file is {{fileRef}}. I ask for the registry status, copies of any requisition and a realistic written plan for completing or transferring the work."},
  {id:5,category:'Negligence / incompetence',work:'Civil litigation and filing of pleadings',relationship:'I AM A CLIENT',remedies:['IMPROVE THE SERVICE PROVIDED WITH THE ADVOCATE','RECEIVE AN APOLOGY'],story:"I retained the advocate to prepare and file a response in {{caseNo}} at {{court}}. The instructions and documents were emailed on {{date1}}, and the advocate acknowledged them. I later received a registry notice referring to a missing response or an application that had not been placed on the file. I asked whether anything had been filed and requested a copy of the stamped document. {{variantFact}} I am concerned because the next court date is {{date3}} and the opposing party has raised the issue in writing. I do not know whether an extension or other procedural step is available. The file reference is {{fileRef}}. I ask for the filing record, an explanation of the steps taken and advice on any immediate protective action."},
  {id:6,category:'Negligence / incompetence',work:'Criminal defence representation',relationship:'I AM A CLIENT',remedies:['IMPROVE THE SERVICE PROVIDED WITH THE ADVOCATE','RECEIVE AN APOLOGY'],story:"I instructed the advocate in a criminal matter listed at {{court}} under reference {{caseNo}}. I say I supplied the witness contacts and the documents requested before the mention on {{date1}}. The advocate's office confirmed the date but no one from the firm appeared when the matter was called, according to the note given to me by a relative who attended. The court record appears to show an adjournment and a further direction. {{variantFact}} I have not yet obtained the certified proceedings, so I cannot confirm the full reason recorded by the court. The next listed date is {{date3}}. I ask for the advocate's attendance record, a copy of the proceedings and an explanation, while recognising that the court record and the advocate's response must be checked."},
  {id:7,category:'Delay / failure to act',work:'Criminal appeal and preparation of record',relationship:'I AM A FORMER CLIENT',remedies:['IMPROVE THE SERVICE PROVIDED WITH THE ADVOCATE','HAVE MY DOCUMENTS/FILE RETURNED TO ME'],story:"After the decision in my criminal matter, I paid the advocate {{amount}} to advise on and prepare the next appellate step. I handed over the ruling and requested proceedings on {{date1}}. The advocate advised that the record was being followed up, but I have not received a filed document, registry receipt or written explanation of what remains outstanding. On {{date2}} I asked for the status and was told to wait for a call. {{variantFact}} I am concerned about the time between the decision and the next step, but I do not know the applicable deadline or whether it has been affected by any registry delay. The matter is {{caseNo}} at {{court}}. I request a full chronology, the file and copies of any applications lodged."},
  {id:8,category:'Negligence / incompetence',work:'Civil appeal and stay application',relationship:'I AM A CLIENT',remedies:['IMPROVE THE SERVICE PROVIDED WITH THE ADVOCATE','RESOLVE MY DISPUTE WITH THE ADVOCATE'],story:"I instructed the advocate to advise on an appeal and possible stay after a decree in {{caseNo}} at {{court}}. I delivered the judgment and supporting documents on {{date1}} and paid {{amount}} towards the agreed work. The other party has since issued a notice concerning execution. I asked whether an application had been filed and requested the court-stamped copy. {{variantFact}} The advocate's last message referred to an internal review, but did not identify a filing date or registry reference. I attach the decree notice and payment record in this synthetic exercise. I ask for the work completed to be identified and for an urgent, accurate explanation of any procedural options, without assuming that a particular application must succeed."},
  {id:9,category:'Delay / failure to act',work:'Children proceedings and parental responsibility',relationship:'I AM A CLIENT',remedies:['IMPROVE MY COMMUNICATION WITH THE ADVOCATE','IMPROVE THE SERVICE PROVIDED WITH THE ADVOCATE'],story:"I retained the advocate to represent me in a children matter at {{court}}, reference {{caseNo}}. The dispute concerns the practical arrangements for school holidays, collection times and communication with the other parent. I sent the school calendar and the proposed schedule on {{date1}}. The advocate said the proposal would be placed before the court, but I have not received a draft, filed application or clear update. A review date is shown on the notice for {{date3}}. {{variantFact}} I am concerned that the children are receiving inconsistent arrangements while the adults wait for direction. I ask for the current procedural position and a copy of the documents filed, while keeping the children's privacy protected."},
  {id:10,category:'Conflict of interest',work:'Matrimonial property and separation advice',relationship:'I AM A FORMER CLIENT',remedies:['RESOLVE MY DISPUTE WITH THE ADVOCATE','RECEIVE AN APOLOGY'],story:"I previously consulted the advocate about a property and separation dispute involving business records and family assets. I later learned that the same practice may be advising the other party in related negotiations. My consultation took place on {{date1}} and included private information about ownership, finances and proposed settlement terms. I do not know whether the advocate or another lawyer in the firm has accepted a retainer from the other party. {{variantFact}} The related file is {{fileRef}} and proceedings are recorded as {{caseNo}} at {{court}}. I ask the Commission to verify the retainer history, who had access to my information and what screening arrangements, if any, were put in place. I recognise that the firm should be invited to respond before any conclusion is reached."},
  {id:11,category:'Professional misconduct',work:'Succession proceedings and estate administration',relationship:'OTHER',remedies:['HAVE MY DOCUMENTS/FILE RETURNED TO ME','RESOLVE MY DISPUTE WITH THE ADVOCATE'],story:"I am a beneficiary in an estate matter concerning the late {{deceased}}. The advocate was retained by the personal representative to prepare accounts and progress the succession file at {{court}}. At a family meeting on {{date1}}, beneficiaries were told that a schedule of assets and liabilities would be circulated. I later received a draft distribution that did not identify two rental accounts and did not attach a valuation for parcel {{parcel}}. I asked for the supporting records on {{date2}}. {{variantFact}} I have not been shown a final confirmed account or a document explaining the omissions. The estate file is {{fileRef}} and the court reference is {{caseNo}}. I ask for the source documents and a clear statement of who the advocate represents in this matter."},
  {id:12,category:'Failure to communicate',work:'Probate, will and beneficiary advice',relationship:'OTHER',remedies:['IMPROVE MY COMMUNICATION WITH THE ADVOCATE','HAVE MY DOCUMENTS/FILE RETURNED TO ME'],story:"I approached the advocate for advice about a will and the administration of an estate. I am assisting a beneficiary who lives outside the county and was told that a petition and inventory had been prepared. Since the initial meeting on {{date1}}, I have sent several requests for the filed petition, the inventory and the next mention date. The office has acknowledged two messages but has not sent the documents. {{variantFact}} I cannot tell whether the matter is waiting for a registry step, further instructions or an outstanding document. The file is {{fileRef}} at {{court}}, reference {{caseNo}}. I ask for a copy of the current court record and a named contact for future communication."},
  {id:13,category:'Misappropriation of client funds',work:'Road accident claim settlement',relationship:'I AM A CLIENT',remedies:['RESOLVE MY DISPUTE WITH THE ADVOCATE','RECEIVE AN APOLOGY'],story:"My road accident claim was settled for {{amount}} after the advocate exchanged correspondence with the insurer. I signed the settlement authority on {{date1}} and was informed that funds had been received. The payment made to me was lower than the figure I understood had been agreed, and the fee note does not explain all deductions. I requested a schedule separating legal fees, medical expenses, disbursements and the net payment. {{variantFact}} I have not received the insurer's remittance advice or a complete client ledger. The court file is {{caseNo}} at {{court}} and the advocate's file is {{fileRef}}. I ask for a transparent reconciliation, not an assumption that the difference is automatically a misappropriation."},
  {id:14,category:'Negligence / incompetence',work:'Employment and labour claim',relationship:'I AM A FORMER CLIENT',remedies:['IMPROVE THE SERVICE PROVIDED WITH THE ADVOCATE','RESOLVE MY DISPUTE WITH THE ADVOCATE'],story:"I instructed the advocate to prepare an employment claim arising from termination of my work on {{date1}}. I supplied the contract, payslips and termination letter, and paid {{amount}} towards the agreed work. The advocate advised that the claim had been prepared, but when I requested the filed copy I was given an unsigned draft. A later registry search did not show the case number that I had been expecting. {{variantFact}} I do not know whether filing was delayed by missing instructions or another issue. The intended forum was {{court}} and the proposed reference was {{caseNo}}. I ask for a chronology of work performed, the status of any filing and return of the original documents."},
  {id:15,category:'Breach of undertaking',work:'Employment settlement and payment terms',relationship:'I AM A CLIENT',remedies:['RESOLVE MY DISPUTE WITH THE ADVOCATE','IMPROVE MY COMMUNICATION WITH THE ADVOCATE'],story:"A written settlement proposal in my employment dispute recorded payment of {{amount}} in agreed instalments. The advocate communicated that the first instalment would be held pending confirmation of the consent terms and then accounted for to me. The terms were discussed on {{date1}}, but the payment schedule I later received differs from the dates in the draft consent. I asked for the signed version and proof of the amount received on {{date2}}. {{variantFact}} I have not been given a reconciled schedule or an explanation of whether the discrepancy is due to a variation agreed by the parties. The record is {{caseNo}} at {{court}}. I ask for the signed terms, remittance evidence and a clear account of the advocate's role."},
  {id:16,category:'Conflict of interest',work:'Commercial dispute and prior representation',relationship:'I AM AN OPPOSING PARTY',remedies:['RESOLVE MY DISPUTE WITH THE ADVOCATE','RECEIVE AN APOLOGY'],story:"I am a director of a small business involved in a commercial dispute at {{court}}, reference {{caseNo}}. The advocate now appearing for the other side previously attended a meeting with our business about a related supply contract on {{date1}}. I was present and recall that the discussion included pricing, a proposed settlement range and internal emails. I do not know what engagement, if any, followed that meeting. {{variantFact}} I am concerned that confidential information could be relevant to the present dispute. I ask that the prior attendance and any retainer or conflict checks be verified, and that the advocate be given an opportunity to explain the scope of the earlier contact."},
  {id:17,category:'Professional misconduct',work:'Representation of opposing parties in related proceedings',relationship:'I AM AN OPPOSING PARTY',remedies:['RESOLVE MY DISPUTE WITH THE ADVOCATE'],story:"Two connected proceedings concern the same business transaction and substantially overlapping witnesses. I discovered that a lawyer from the practice had previously sent correspondence on behalf of one party and later appeared in the connected matter for another party. The first letter is dated {{date1}} and the later court notice is dated {{date2}}. {{variantFact}} I have not seen the complete retainer documents and cannot confirm whether the two files were handled by different teams or whether consent was obtained. The proceedings are {{caseNo}} at {{court}}. I ask for the representation history and any documented conflict assessment to be examined before a conclusion is drawn."},
  {id:18,category:'Professional misconduct',work:'Confidential information and file handling',relationship:'I AM A FORMER CLIENT',remedies:['RECEIVE AN APOLOGY','RESOLVE MY DISPUTE WITH THE ADVOCATE'],story:"During a consultation on {{date1}}, I shared private business and family documents with the advocate for the purpose of obtaining advice. A later email chain that I received from another participant appeared to contain an attachment with a similar filename and some of the same figures. I cannot tell whether the document was my original, a public document or a separately prepared copy. {{variantFact}} I preserved the email headers and the consultation receipt. The earlier file was {{fileRef}} and the related proceeding is {{caseNo}} at {{court}}. I ask for a secure review of the file access history and an explanation of how the documents were stored and circulated."},
  {id:19,category:'Failure to communicate',work:'Return of client file and original documents',relationship:'I AM A FORMER CLIENT',remedies:['HAVE MY DOCUMENTS/FILE RETURNED TO ME','IMPROVE MY COMMUNICATION WITH THE ADVOCATE'],story:"I ended the retainer on {{date1}} and requested transfer of my file to a new advocate. The requested material includes the original agreement, title search, pleadings, correspondence and receipts. The previous office acknowledged the request but said the file was being retrieved from storage. On {{date2}} I received only a few scanned pages and no inventory of the remaining originals. {{variantFact}} The new advocate says they cannot complete the next step without the missing documents. The old file reference is {{fileRef}} and the court matter is {{caseNo}} at {{court}}. I ask for an itemised file inventory, a safe handover arrangement and an explanation of any outstanding fee dispute separately from the request for documents."},
  {id:20,category:'Overcharging / fee dispute',work:'Legal fees and retainer scope',relationship:'I AM A CLIENT',remedies:['RESOLVE MY DISPUTE ABOUT FEES','RECEIVE AN APOLOGY'],story:"The advocate quoted {{amount}} for a defined piece of work and I paid an initial amount on {{date1}}. The invoice later included additional attendances, research and administrative charges that were not explained in the quotation I retained. I asked for a detailed bill identifying the work done, the dates and the basis of each disbursement. {{variantFact}} I am not disputing that professional work may attract fees; my concern is whether the additional items were agreed and adequately explained. The file is {{fileRef}} and the matter is {{caseNo}} at {{court}}. I ask for an itemised account and information about the appropriate process for resolving any advocate-client bill dispute."},
  {id:21,category:'Overcharging / fee dispute',work:'Advocate-client bill and disbursements',relationship:'I AM A FORMER CLIENT',remedies:['RESOLVE MY DISPUTE ABOUT FEES','HAVE MY DOCUMENTS/FILE RETURNED TO ME'],story:"After the matter was concluded, the advocate sent a bill for {{amount}}. I had already paid several amounts described as filing fees, service costs and transport, but the final statement does not show whether those amounts were credited. I requested copies of the receipts and a breakdown of professional fees on {{date1}}. {{variantFact}} The advocate's office says the outstanding balance must be settled before the file is released. I have not been given a clear statement that separates fees from disbursements. The file is {{fileRef}} and the matter was handled at {{court}} as {{caseNo}}. I ask for the bill and supporting vouchers to be reconciled through the appropriate fee-resolution process."},
  {id:22,category:'Failure to communicate',work:'General civil representation and client updates',relationship:'I AM A CLIENT',remedies:['IMPROVE MY COMMUNICATION WITH THE ADVOCATE','IMPROVE THE SERVICE PROVIDED WITH THE ADVOCATE'],story:"I retained the advocate for a civil claim and agreed that updates would be sent after each court attendance and filing. The last written update I received was on {{date1}}. Since then I have sent messages on {{date2}} and {{date3}} asking whether pleadings were closed and whether the next date had changed. I received an automated acknowledgement but no substantive response. {{variantFact}} I do not know whether the file is awaiting a registry action, instructions from the other side or a decision by the court. The matter is {{caseNo}} at {{court}} and the firm file is {{fileRef}}. I ask for the current position and a reasonable communication arrangement."},
  {id:23,category:'Professional misconduct',work:'Settlement advice and client authority',relationship:'I AM A FORMER CLIENT',remedies:['RESOLVE MY DISPUTE WITH THE ADVOCATE','RECEIVE AN APOLOGY'],story:"A settlement document was placed before the court in {{caseNo}} at {{court}}. I say I had asked the advocate to obtain clarification of the payment dates and the treatment of costs before confirming any final position. The consent appears to have been recorded on {{date1}}, but I do not recognise one of the terms in the version later sent to me. {{variantFact}} I have requested the attendance note, the instructions relied upon and the final signed document. I have not yet received the complete file. I ask the Commission to examine the retainer and communication record and to allow the advocate to explain what authority was received; I do not ask the Commission to set aside a court order through this complaint."},
  {id:24,category:'Delay / failure to act',work:'Court attendance and case progression',relationship:'I AM A CLIENT',remedies:['IMPROVE THE SERVICE PROVIDED WITH THE ADVOCATE','IMPROVE MY COMMUNICATION WITH THE ADVOCATE'],story:"The advocate was retained to attend mentions and report the directions in {{caseNo}} at {{court}}. My diary contains a mention on {{date1}} and a further date on {{date3}}. After the first date, I was told the matter had been moved, but the message did not include the reason or the next directions. I later obtained a registry note showing a different date from the one in the firm's message. {{variantFact}} I am concerned that my preparation and witness arrangements may be affected. I ask for the attendance notes, copies of the orders and a chronology of the case. I understand the court diary and official record should be checked before deciding whether any failure occurred."},
  {id:25,category:'Negligence / incompetence',work:'Appeal record and appellate directions',relationship:'I AM A CLIENT',remedies:['IMPROVE THE SERVICE PROVIDED WITH THE ADVOCATE','HAVE MY DOCUMENTS/FILE RETURNED TO ME'],story:"I engaged the advocate to prepare an appeal record after receiving the decision on {{date1}}. The advocate said typed proceedings and the lower-court file were being obtained. A registry receipt dated {{date2}} refers to a request, but the record later presented to me appears to omit two exhibits and one ruling. {{variantFact}} I have not been shown a pagination checklist or a note identifying whether the missing items were unavailable from the registry. The appeal is recorded as {{caseNo}} at {{court}}. I ask for the record index, the registry correspondence and an explanation of the steps taken to verify completeness before filing."},
  {id:26,category:'Delay / failure to act',work:'Final appellate proceedings and petition preparation',relationship:'I AM A FORMER CLIENT',remedies:['IMPROVE THE SERVICE PROVIDED WITH THE ADVOCATE','RESOLVE MY DISPUTE ABOUT FEES'],story:"I paid the advocate {{amount}} to advise on a final appellate step after receiving a judgment on {{date1}}. The engagement letter described research, preparation and filing advice. I received a research note but no final draft petition or written opinion on whether the proposed grounds met the applicable threshold. I asked for the work product on {{date2}}. {{variantFact}} I have not received a clear statement of fees incurred or a complete explanation of the options considered. The intended proceeding is a synthetic matter at {{court}}, reference {{caseNo}}. I ask for the file, itemised work record and an explanation of the advice actually given."},
  {id:27,category:'Delay / failure to act',work:'Environmental and land litigation',relationship:'I AM A CLIENT',remedies:['IMPROVE THE SERVICE PROVIDED WITH THE ADVOCATE','RESOLVE MY DISPUTE WITH THE ADVOCATE'],story:"I instructed the advocate to seek advice about a boundary and environmental dispute affecting parcel {{parcel}}. I supplied a survey sketch, photographs and a county notice on {{date1}}. The advocate discussed an interim application, but I have not received a filed copy or a written account of whether the application was recommended. The site has since been affected by additional works, according to photographs taken on {{date3}}. {{variantFact}} The matter is listed as {{caseNo}} at {{court}}. I ask for a record of the advice, the documents lodged and the current status. I understand that urgency and the merits of any injunction are matters for the proper legal process."},
  {id:28,category:'Professional misconduct',work:'Landlord and tenant tribunal proceedings',relationship:'I AM A CLIENT',remedies:['IMPROVE MY COMMUNICATION WITH THE ADVOCATE','RESOLVE MY DISPUTE ABOUT FEES'],story:"I instructed the advocate in a commercial tenancy dispute concerning premises in {{county}}. The landlord issued a notice and the advocate advised that an objection and supporting rent records should be prepared for {{court}}, reference {{caseNo}}. I supplied the tenancy agreement and payment schedule on {{date1}}. The document later sent to me referred to a different rental period and did not include the latest receipts. {{variantFact}} I do not know whether the draft was corrected before it was lodged. I ask for the final filed version, the instructions relied upon and an itemised explanation of the work charged."},
  {id:29,category:'Negligence / incompetence',work:'Tax appeal and administrative review',relationship:'I AM A CLIENT',remedies:['IMPROVE THE SERVICE PROVIDED WITH THE ADVOCATE','RESOLVE MY DISPUTE ABOUT FEES'],story:"My business instructed the advocate to advise on a tax assessment and prepare the next review step. The assessment was received on {{date1}}, and I supplied the supporting invoices and ledger extracts on {{date2}}. The advocate's engagement email referred to a response plan, but the draft later provided to us did not address two disputed entries and did not include the reconciliation schedule. {{variantFact}} We have not been given a final filing receipt or advice identifying which issues remain unresolved. The synthetic proceeding is {{caseNo}} at {{court}}. I ask for the working papers, filing record and a clear explanation of the scope of work completed."},
  {id:30,category:'Other',work:'Co-operative and member-fund dispute',relationship:'OTHER',remedies:['RESOLVE MY DISPUTE WITH THE ADVOCATE','HAVE MY DOCUMENTS/FILE RETURNED TO ME'],story:"I am a member representative in a co-operative dispute about records and a proposed member payment. The advocate wrote to the committee on {{date1}} stating that specified member statements and a reconciliation would be circulated before the next meeting. The committee later distributed a schedule that did not include the supporting vouchers for several entries. I asked the advocate for the records and for clarification of the undertaking on {{date2}}. {{variantFact}} The dispute is recorded as {{caseNo}} at {{court}}. I ask for the correspondence, the reconciliation and an explanation of whether the undertaking was limited to a particular set of records. The committee and affected members should be heard before any conclusion is made."}
];

const VARIANT_FACTS = [
  'The office has since supplied a WhatsApp screenshot, but it does not show the attachment that was discussed.',
  'A clerk told me the file was awaiting a registry search; I have not seen a written registry response.',
  'The other party has supplied a different date in its correspondence, so the chronology needs independent checking.',
  'I have an unsigned draft bearing handwritten amendments, but I cannot tell who made the amendments.',
  'The advocate later explained that a staff member had left the practice; I have not received the handover record.',
  'A new advocate has asked for the original file and says only part of the bundle was transferred.',
  'The amount in the receipt differs from the amount typed in the office ledger, and I request reconciliation.',
  'I have a court notice but no sealed order; I do not want the notice treated as proof of what was decided.',
  'The advocate says further instructions were required, while I believe the requested documents had already been sent.',
  'A family member attended the meeting but has a different recollection of the advice; I can provide their contact with consent.'
];

const FIRST_NAMES = ['Amani','Nia','Zawadi','Baraka','Imani','Taji','Sifa','Neema','Kito','Lela','Jabari','Malaika','Pendo','Tamu','Zuri','Kendi','Mosi','Asha','Dayo','Kitoe','Nuru','Talia','Amari','Sanaa','Ayo','Kendi','Jalia','Mika','Tendo','Kioni'];
const MIDDLE_NAMES = ['Mwangaza','Bahari','Tumaini','Jasiri','Amani','Tendaji','Subira','Nuru','Furaha','Shujaa','Mala','Zawadi','Thabiti','Amani','Mwangemi','Pendo','Salama','Baraka','Tulia','Kivuli'];
const SURNAMES = ['Kivuli','Mwangemi','Baraka','Tendaji','Nuru','Bahari','Wema','Tulia','Jasiri','Mwangaza','Kito','Pendo','Salama','Zawadi','Mala','Shujaa','Amani','Kioni','Taji','Neema','Ayo','Kendi','Mosi','Jalia','Sanaa','Tamu','Imani','Dayo','Talia','Zuri'];
const ADVOCATE_FIRST = ['Kito','Amari','Taji','Mosi','Jabari','Tendo','Dayo','Ayo','Mika','Nuru','Zuri','Jalia','Kendi','Sanaa','Baraka','Talia'];
const ADVOCATE_LAST = ['Mwangaza','Bahari','Kivuli','Tendaji','Wema','Jasiri','Tulia','Salama','Kioni','Mala','Tamu','Shujaa','Pendo','Nuru','Zawadi','Imani'];
const SENIORITY = ['Pupil / junior practitioner — synthetic profile','Junior associate — synthetic profile','Associate — synthetic profile','Senior associate — synthetic profile','Partner — synthetic profile','Sole practitioner — synthetic profile','Senior Counsel profile — fictional test record'];
const FIRM_SIZES = ['Sole practice','Small practice','Mid-sized firm','Large firm'];

function pad(value,size){return String(value).padStart(size,'0');}
function dateString(date){return date.toISOString().slice(0,10);}
function money(value){return 'KES '+Number(value).toLocaleString('en-KE');}
function shortDate(value){return value.toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'});}
function buildDemoCase(index){
  const n=index+1,scenario=SCENARIOS[index%SCENARIOS.length],variant=Math.floor(index/SCENARIOS.length);
  const county=COUNTIES[(index*13+scenario.id*3)%COUNTIES.length];
  const court=COURTS[(index*7+scenario.id*5+variant)%COURTS.length];
  const now=new Date();
  const daysAgo=35+((index*17+scenario.id*11)%520);
  const date1=new Date(now.getTime()-daysAgo*86400000);
  const date2=new Date(date1.getTime()+(4+(index%19))*86400000);
  const date3=new Date(date2.getTime()+(7+(index%31))*86400000);
  const deadline=new Date(now.getTime()+(((index%43)-13)*86400000));
  const amount=35000+((index*7919+scenario.id*17003)%8700000);
  const parcel='DEMO-PARCEL-'+pad(1000+index*7,6);
  const caseNo='DEMO-'+court.code+'-'+(date1.getUTCFullYear())+'-'+pad(n,4);
  const fileRef='DEMO-FILE-'+pad(n,5);
  const receipt='DEMO-RCT-'+pad(8000+index*13,6);
  const first=FIRST_NAMES[index%FIRST_NAMES.length];
  const middle=MIDDLE_NAMES[Math.floor(index/FIRST_NAMES.length)%MIDDLE_NAMES.length];
  const surname=SURNAMES[(index*7+Math.floor(index/3))%SURNAMES.length];
  const complainant='DEMO PERSON '+pad(n,3)+' — '+first+' '+middle+' '+surname;
  const advocateGroup=ADVOCATE_ASSIGNMENTS[index] ?? index;
  const firmGroup=Math.floor(advocateGroup/2);
  const advocateFirst=ADVOCATE_FIRST[(advocateGroup*5)%ADVOCATE_FIRST.length];
  const advocateLast=ADVOCATE_LAST[(advocateGroup*9)%ADVOCATE_LAST.length];
  const advocate='DEMO ADVOCATE GROUP '+pad(advocateGroup+1,3)+' — '+advocateFirst+' '+advocateLast;
  const firm='Fictional '+['Mwangaza','Bahari','Kivuli','Tendaji','Jasiri','Tulia','Nuru','Wema','Salama','Kioni'][firmGroup%10]+' Legal Practice '+pad(firmGroup+1,3)+' (TEST)';
  const extra=VARIANT_FACTS[(index*3+variant)%VARIANT_FACTS.length];
  const tokens={amount:money(amount),date1:shortDate(date1),date2:shortDate(date2),date3:shortDate(date3),days:String(14+((index*23)%420)),parcel:parcel,caseNo:caseNo,court:court.name,county:county,fileRef:fileRef,receipt:receipt,deceased:'DEMO ESTATE '+pad(300+index,4),variantFact:extra};
  const seniority=SENIORITY[advocateGroup%SENIORITY.length];
  const narrative='SYNTHETIC TRAINING SAMPLE ONLY. Fictional respondent profile: '+advocate+'; '+seniority+'; practice: '+firm+'. Fictional venue: '+court.name+'. The following account is fabricated and does not describe an actual person, lawyer, firm, client or proceeding.\n\n'+scenario.story.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g,(whole,key)=>tokens[key]===undefined?whole:tokens[key]);
  const statusIndex = n<=50?0:n<=100?1:n<=140?2:n<=195?3:n<=225?4:n<=250?5:n<=270?6:n<=285?7:8;
  const statuses=['Received','Under review','Awaiting response','Investigation','ADR review','Tribunal referral','Resolved','Closed','Withdrawn'];
  const status=statuses[statusIndex];
  const incomplete = index%17===0;
  const remedies = scenario.remedies.slice();
  if(index%13===0)remedies.pop();
  const data={
    s1_title:['Ms','Mr','Dr','Mx'][index%4],
    s1_fullname:complainant,
    s1_mobile:'0000000000',
    s1_email:'demo-complainant-'+pad(n,4)+'@example.invalid',
    s1_id_number:'DEMO-ID-NOT-VALID-'+pad(n,5),
    s1_postal_address:'SYNTHETIC TEST ADDRESS '+pad(n,4),
    s1_county:county,
    s1_sub_county:['Central','West','East','North','South'][index%5]+' Demo Sub-County',
    s1_town:county,
    s1_division:'Demo Division '+(index%8+1),
    s1_location:'Synthetic location '+pad(n,3),
    s1_sub_location:'Synthetic sub-location '+pad(n,3),
    s1_on_behalf:index%10===0?'YES':'NO',
    s1_behalf_name_address:index%10===0?'DEMO AUTHORIZED REPRESENTATIVE '+pad(n,4):'',
    s1_behalf_reason:index%10===0?'Synthetic next-of-kin authority scenario':'',
    s2_adv_fullname:advocate,
    s2_firm_name:firm,
    s2_firm_size:FIRM_SIZES[index%FIRM_SIZES.length],
    s2_adv_seniority:seniority,
    s2_adv_email:'',
    s2_relationship:scenario.relationship,
    s2_first_contact:dateString(date1),
    s2_last_contact:dateString(date3),
    s2_file_ref:fileRef,
    s2_raised_writing:index%3===0?'NO':'YES',
    s2_raised_who:index%3===0?'':'Fictional practice manager',
    s2_correspondence_enclosed:index%4===0?'NO':'YES',
    s2_written_agreement:index%5===0?'NO':'YES',
    s2_amount_paid:money(amount),
    s2_receipts_issued:index%4===0?'NO':'YES',
    s2_sued_for_fees:index%9===0?'YES':'NO',
    s2_no_longer_act:index%2===0?'YES':'NO',
    s3_work_type:scenario.work,
    s3_work_status:['Initial instructions supplied; response awaited','Draft prepared; filing status to be checked','Registry query outstanding in test scenario','Settlement accounting requested','Next mention date recorded for simulation'][index%5],
    s3_suit_particulars:court.name+' — '+caseNo,
    s4_deceased_name:scenario.id===11||scenario.id===12?'DEMO ESTATE '+pad(300+index,4):'',
    s4_date_of_death:scenario.id===11||scenario.id===12?dateString(new Date(date1.getTime()-180*86400000)):'',
    s4_executors:scenario.id===11||scenario.id===12?'DEMO EXECUTOR '+pad(n,4):'',
    s4_is_beneficiary:scenario.id===11||scenario.id===12?'YES':'',
    s4_other_beneficiaries:scenario.id===11||scenario.id===12?'DEMO BENEFICIARY A; DEMO BENEFICIARY B':'',
    s5_complaint_details:narrative,
    s5_available_evidence:scenario.id%3===0?['DEMO bank confirmation '+receipt,'DEMO correspondence bundle '+fileRef]:['DEMO email chain '+fileRef,'DEMO payment or registry record '+receipt],
    s6_remedy:incomplete?[]:remedies,
    demo_data:true,
    demo_data_notice:'SYNTHETIC TEST DATA ONLY. All people, advocates, firms, identifiers, transactions, case references and events are fictional. No real complaint or allegation is represented.',
    demo_court_level:court.level,
    demo_court_name:court.name,
    demo_advocate_level:seniority,
    demo_synthetic_case_number:caseNo,
    demo_evidence_description:scenario.id%3===0?'Synthetic payment confirmations and correspondence':'Synthetic email chain, registry note or client instruction'
  };
  return {
    sequence:n,county:county,court:court,scenario:scenario,complainant:complainant,advocate:advocate,firm:firm,
    advocateLevel:seniority,caseNumber:caseNo,referencePrefix:'DEMO-ACC-'+now.getUTCFullYear()+'-'+pad(n,4),
    narrative:narrative,data:data,status:status,receivedAt:new Date(now.getTime()-daysAgo*86400000),
    dueAt:status==='Resolved'||status==='Closed'||status==='Withdrawn'||index%5===0?null:deadline,amount:amount,
    evidenceTitle:scenario.id%3===0?'Synthetic payment and correspondence bundle':'Synthetic court and client correspondence bundle'
  };
}
// Build a realistic respondent distribution for the entire batch:
// about 75% of complaints are one-off respondents, 18% belong to repeat
// respondents with two complaints, 5% to respondents with three, and 2%
// to a very small number with four. Rounding leftovers become one-off cases.
// A deterministic shuffle prevents repeated complaints from appearing in blocks.
function buildAdvocateAssignments(count){
  const slots=[];
  let group=0;
  const add=(size,groups)=>{for(let i=0;i<groups;i++){for(let j=0;j<size;j++)slots.push(group);group++;}};
  const doubles=Math.floor(count*0.18/2);
  const triples=Math.floor(count*0.05/3);
  const quadruples=Math.floor(count*0.02/4);
  add(2,doubles);
  add(3,triples);
  add(4,quadruples);
  const remaining=count-slots.length;
  add(1,remaining);
  // Seeded Fisher-Yates: stable fixtures across runs, but no visible grouping.
  let seed=(count*2654435761)>>>0;
  for(let i=slots.length-1;i>0;i--){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const j=seed%(i+1);
    [slots[i],slots[j]]=[slots[j],slots[i]];
  }
  return slots;
}
let ADVOCATE_ASSIGNMENTS=buildAdvocateAssignments(300);\nfunction generateDemoCases(count=300){
  if(!Number.isInteger(count)||count<1||count>1000)throw new Error('Demo count must be between 1 and 1000.');
  ADVOCATE_ASSIGNMENTS=buildAdvocateAssignments(count);\n  return Array.from({length:count},(_,index)=>buildDemoCase(index));
}

module.exports={COUNTIES,COURTS,SCENARIOS,buildAdvocateAssignments,buildDemoCase,generateDemoCases};
