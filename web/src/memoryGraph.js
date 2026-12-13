import {forceSimulation,forceLink,forceManyBody,forceCollide,forceX,forceY} from 'd3-force';

const groups=[
  ['goal','Your goal'],['world','My world'],['topics','Interests'],
  ['learning','Learning'],['owned','Owned phrases'],['patterns','Speaking patterns'],
];

export function memoryGraph(map, query=''){
  const nodes=[{id:'self',label:'You',role:'root'}], links=[];
  const seen=new Set(['self']);
  function add(id,label,role,extra={}){
    if(!seen.has(id)){nodes.push({id,label,role,...extra});seen.add(id);}
  }
  function link(source,target,relation){links.push({source,target,relation});}
  let omitted=0;
  for(const [group,title] of groups){
    const rows=group==='goal' ? [map.goal?.text,map.goal?.moment].filter(Boolean).map((label,id)=>({id,label})) : map[group] || [];
    const matches=rows.filter(row=>(row.label||row.fact||row.phrase||row.better).toLowerCase().includes(query.trim().toLowerCase()));
    if(!matches.length) continue;
    add(group,title,'group');link('self',group,'category');
    omitted+=Math.max(0,matches.length-8);
    for(const row of matches.slice(0,8)){
      const id=group+'-'+row.id,label=row.label||row.fact||row.phrase||row.better;
      add(id,label,'memory',{group:title,day:row.fromCall,info:row.phrase ? row.uses+' uses across '+row.days+' practice days' : row.said ? row.said+' → '+row.better : null});
      link(group,id,'contains');
      if(row.about && group==='world'){
        const subject='subject-'+row.about.trim().toLowerCase();
        add(subject,row.about,'subject',{group:'Shared subject'});
        link(id,subject,'about');
      }
      if(row.sourceCall){
        const call='call-'+row.sourceCall;
        add(call,row.fromCall || 'Practice call','session',{group:'Practice call'});
        link(id,call,'recorded in this call');
      }
      for(const day of (row.practiceDays||[]).slice(-3)){
        const key='day-'+day;
        add(key,day,'session',{group:'Practice day'});link(id,key,'used on this day');
      }
    }
  }
  const sim=forceSimulation(nodes).stop()
    .force('links',forceLink(links).id(n=>n.id).distance(l=>l.source.role==='root'?83:47))
    .force('charge',forceManyBody().strength(-155))
    .force('space',forceCollide(n=>n.role==='group'?28:13))
    .force('x',forceX(0).strength(.055)).force('y',forceY(0).strength(.065));
  nodes[0].fx=0;nodes[0].fy=0;
  sim.tick(180);
  return {nodes,links,omitted};
}
