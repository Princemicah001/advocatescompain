(function (global) {
 'use strict';
 const NS='http://www.w3.org/2000/svg';
 let topologyPromise=null,topologyUrl=null;
 const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
 const number=value=>Number.isFinite(Number(value))?Number(value):0;
 const fmt=value=>number(value).toLocaleString('en-KE');
 function loadTopology(url){
  if(!topologyPromise||topologyUrl!==url){
   topologyUrl=url;
   topologyPromise=fetch(url,{cache:'force-cache'}).then(response=>{
    if(!response.ok)throw Error('Kenya county boundary file returned HTTP '+response.status+'.');
    return response.json();
   }).then(topology=>{
    if(!topology||topology.type!=='Topology'||!topology.objects||!topology.objects['counties.final']||!Array.isArray(topology.arcs))
     throw Error('The Kenya county boundary file has an unsupported format.');
    const geometries=topology.objects['counties.final'].geometries||[];
    if(geometries.length!==47)throw Error('The county boundary file does not contain all 47 counties.');
    return topology;
   }).catch(error=>{topologyPromise=null;throw error;});
  }
  return topologyPromise;
 }
 function decodeArcs(topology){
  const scale=topology.transform?.scale||[1,1],translate=topology.transform?.translate||[0,0];
  return topology.arcs.map(arc=>{
   let x=0,y=0;
   return arc.map(delta=>{
    x+=delta[0];y+=delta[1];
    return [x*scale[0]+translate[0],y*scale[1]+translate[1]];
   });
  });
 }
 function arcPoints(reference,arcs){
  const index=reference<0?~reference:reference;
  const arc=arcs[index];
  if(!arc)throw Error('The county boundary file refers to a missing geometry arc.');
  return reference<0?arc.slice().reverse():arc;
 }
 function joinRing(references,arcs){
  const points=[];
  references.forEach((reference,index)=>{
   const part=arcPoints(reference,arcs);
   points.push(...(index?part.slice(1):part));
  });
  return points;
 }
 function polygonsFor(geometry,arcs){
  if(geometry.type==='Polygon')return [geometry.arcs.map(ring=>joinRing(ring,arcs))];
  if(geometry.type==='MultiPolygon')return geometry.arcs.map(polygon=>polygon.map(ring=>joinRing(ring,arcs)));
  return [];
 }
 function ringCentroid(points){
  let twiceArea=0,cx=0,cy=0;
  for(let i=0;i<points.length;i++){
   const a=points[i],b=points[(i+1)%points.length],cross=a[0]*b[1]-b[0]*a[1];
   twiceArea+=cross;cx+=(a[0]+b[0])*cross;cy+=(a[1]+b[1])*cross;
  }
  if(Math.abs(twiceArea)<1e-8){
   const sum=points.reduce((acc,p)=>[acc[0]+p[0],acc[1]+p[1]],[0,0]);
   return {x:sum[0]/Math.max(1,points.length),y:sum[1]/Math.max(1,points.length),weight:1};
  }
  return {x:cx/(3*twiceArea),y:cy/(3*twiceArea),weight:Math.abs(twiceArea)};
 }
 function colorFor(value,max){
  const t=max>0?Math.sqrt(Math.max(0,value)/max):0;
  const from=[235,241,244],to=[127,157,174];
  return 'rgb('+from.map((v,i)=>Math.round(v+(to[i]-v)*t)).join(',')+')';
 }
 function safeFieldValue(row,key){
  const value=row&&row[key];
  return value===undefined||value===null||value===''?0:value;
 }
 async function render(target,rows,options={}){
  const host=typeof target==='string'?document.getElementById(target):target;
  if(!host)return {ok:false,error:'Map container not found.'};
  const url=options.assetUrl||'/kenya-counties.topojson';
  const data=Array.isArray(rows)?rows:[];
  const labelKey=options.labelKey||'label',totalKey=options.totalKey||'count';
  const detailTarget=options.detailTarget?document.getElementById(options.detailTarget):null;
  const summaryTarget=options.summaryTarget?document.getElementById(options.summaryTarget):null;
  const fields=Array.isArray(options.fields)?options.fields:[];
  const aliases=options.aliases||{};
  const norm=value=>{
   const normalized=String(value||'').toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g,'').replace(/[^a-z0-9]/g,'');
   return aliases[normalized]||normalized;
  };
  const valueMap=new Map(data.map(row=>[norm(row[labelKey]),row]));
  try{
   host.setAttribute('aria-busy','true');
   const topology=await loadTopology(url),arcs=decodeArcs(topology);
   const geometries=topology.objects['counties.final'].geometries;
   let minLon=Infinity,maxLon=-Infinity,minLat=Infinity,maxLat=-Infinity;
   arcs.forEach(arc=>arc.forEach(point=>{
    minLon=Math.min(minLon,point[0]);maxLon=Math.max(maxLon,point[0]);
    minLat=Math.min(minLat,point[1]);maxLat=Math.max(maxLat,point[1]);
   }));
   const width=760,height=960,margin=30;
   const scale=Math.min((width-margin*2)/(maxLon-minLon),(height-margin*2)/(maxLat-minLat));
   const offsetX=(width-(maxLon-minLon)*scale)/2-minLon*scale;
   const offsetY=(height-(maxLat-minLat)*scale)/2+maxLat*scale;
   const project=point=>[point[0]*scale+offsetX,offsetY-point[1]*scale];
   const featureRows=geometries.map(geometry=>{
    const name=geometry.properties?.name||geometry.properties?.NAME_1||'County';
    const row=valueMap.get(norm(name))||{};
    const polygons=polygonsFor(geometry,arcs);
    const paths=[];
    let weightedX=0,weightedY=0,totalWeight=0;
    polygons.forEach(polygon=>{
     const projected=polygon.map(ring=>ring.map(project));
     const d=projected.map(ring=>ring.length?'M'+ring.map((p,i)=>(i?'L':'')+p[0].toFixed(2)+','+p[1].toFixed(2)).join('')+'Z':'').join('');
     if(d)paths.push(d);
     if(projected[0]?.length){
      const centre=ringCentroid(projected[0]);
      weightedX+=centre.x*centre.weight;weightedY+=centre.y*centre.weight;totalWeight+=centre.weight;
     }
    });
    const total=Math.max(0,number(safeFieldValue(row,totalKey)));
    return {name,row,total,active:number(row.active??row.current),path:paths.join(''),x:totalWeight?weightedX/totalWeight:width/2,y:totalWeight?weightedY/totalWeight:height/2};
   });
   const maxTotal=Math.max(0,...featureRows.map(item=>item.total));
   const recorded=featureRows.reduce((sum,item)=>sum+item.total,0);
   const badges=featureRows.map((item,index)=>{
    const text=fmt(item.total),badgeWidth=Math.max(25,text.length*6.8+10);
    return '<g class="acc-county" data-county-index="'+index+'" role="button" tabindex="0" aria-pressed="false" aria-label="'+escapeHtml(item.name+': '+text+' complaints')+'"><title>'+escapeHtml(item.name+' · '+text+' complaints')+'</title><path class="acc-county-shape" d="'+item.path+'" fill="'+colorFor(item.total,maxTotal)+'" stroke="#536b79" stroke-width="1.25" stroke-linejoin="round" vector-effect="non-scaling-stroke"></path><rect class="acc-county-badge" x="'+(item.x-badgeWidth/2).toFixed(2)+'" y="'+(item.y-9).toFixed(2)+'" width="'+badgeWidth.toFixed(2)+'" height="18" rx="9" fill="#922b36" stroke="#fff" stroke-width="1.3" vector-effect="non-scaling-stroke"></rect><text x="'+item.x.toFixed(2)+'" y="'+(item.y+3.2).toFixed(2)+'" text-anchor="middle" fill="#fff" font-family="Arial,sans-serif" font-size="10" font-weight="700" pointer-events="none">'+escapeHtml(text)+'</text></g>';
   }).join('');
   host.innerHTML='<svg xmlns="'+NS+'" viewBox="0 0 '+width+' '+height+'" role="group" aria-label="Map of Kenya’s 47 counties. Each red marker shows the recorded complaint total. Select a county for a breakdown."><rect width="'+width+'" height="'+height+'" rx="10" fill="#f7f9fa"></rect><g>'+badges+'</g></svg>';
   host.dataset.rendered='true';
   host.setAttribute('aria-busy','false');
   host.querySelectorAll('[data-county-index]').forEach(node=>{
    const choose=()=>{
     const item=featureRows[Number(node.getAttribute('data-county-index'))];
     host.querySelectorAll('[data-county-index]').forEach(other=>{
      other.setAttribute('aria-pressed',other===node?'true':'false');
      const shape=other.querySelector('.acc-county-shape');
      if(shape){shape.setAttribute('stroke',other===node?'#092b50':'#536b79');shape.setAttribute('stroke-width',other===node?'2.6':'1.25');}
      const badge=other.querySelector('.acc-county-badge');
      if(badge)badge.setAttribute('fill',other===node?'#092b50':'#922b36');
     });
     if(detailTarget){
      detailTarget.innerHTML='<strong>'+escapeHtml(item.name)+'</strong><div class="acc-county-detail-grid">'+fields.map(([label,key])=>'<span>'+escapeHtml(label)+'</span><b>'+escapeHtml(fmt(safeFieldValue(item.row,key)))+'</b>').join('')+'</div>';
     }
     if(typeof options.onSelect==='function')options.onSelect(item);
    };
    node.addEventListener('click',choose);
    node.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();choose();}});
   });
   if(summaryTarget)summaryTarget.textContent='47 county boundaries · '+fmt(recorded)+' complaints recorded across named counties.';
   if(detailTarget&&!detailTarget.innerHTML.trim())detailTarget.textContent='Select any county on the map to view its complaint breakdown.';
   return {ok:true,counties:featureRows.length,total:recorded};
  }catch(error){
   host.dataset.rendered='false';host.setAttribute('aria-busy','false');
   host.innerHTML='<div class="acc-county-map-error" role="status">'+escapeHtml(error.message||'The county map could not be drawn.')+'</div>';
   if(summaryTarget)summaryTarget.textContent='County map unavailable.';
   return {ok:false,error:error.message};
  }
 }
 global.ACCCountyMap=Object.freeze({render});
})(window);
