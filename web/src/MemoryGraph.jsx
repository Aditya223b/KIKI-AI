import React,{useMemo,useRef,useState} from 'react';
import {memoryGraph} from './memoryGraph.js';
import './memoryGraph.css';

export default function MemoryGraph({map}){
  const [query,setQuery]=useState(''),[selected,setSelected]=useState('self');
  const [zoom,setZoom]=useState(1),[pan,setPan]=useState({x:0,y:0});
  const drag=useRef(null);
  const {nodes,links,omitted}=useMemo(()=>memoryGraph(map,query),[map,query]);
  const active=nodes.find(n=>n.id===selected)||nodes[0];
  const nearby=links.filter(l=>l.source===active||l.target===active);
  const neighbors=nearby.map(l=>({node:l.source===active?l.target:l.source,relation:l.relation}));
  const radius=Math.max(110,...nodes.map(n=>Math.abs(n.x)+35),...nodes.map(n=>Math.abs(n.y)+25));
  const size=radius*2/.76/zoom;
  function reset(){setZoom(1);setPan({x:0,y:0});}
  function point(svg,e){
    const p=svg.createSVGPoint();p.x=e.clientX;p.y=e.clientY;
    return p.matrixTransform(svg.getScreenCTM().inverse());
  }
  return <div className="knowledge-map">
    <div className="knowledge-tools">
      <input type="search" aria-label="Search memories" placeholder="Find a memory…" value={query} onChange={e=>{setQuery(e.target.value);setSelected('self');reset();}}/>
      <button aria-label="Zoom out" disabled={zoom<=.65} onClick={()=>setZoom(z=>Math.max(.65,z/1.35))}>−</button>
      <button aria-label="Zoom in" disabled={zoom>=4} onClick={()=>setZoom(z=>Math.min(4,z*1.35))}>+</button>
      <button onClick={reset}>Fit</button>
    </div>
    <svg className="knowledge-canvas" role="group" aria-label="Connected memories" viewBox={[pan.x-size/2,pan.y-size*.38,size,size*.76].join(' ')}
      preserveAspectRatio="xMidYMid meet"
      onPointerDown={e=>{if(e.target.closest('[role="button"]'))return;const svg=e.currentTarget;svg.setPointerCapture(e.pointerId);drag.current=point(svg,e);}}
      onPointerMove={e=>{if(!drag.current)return;const p=point(e.currentTarget,e),dx=drag.current.x-p.x,dy=drag.current.y-p.y;setPan(v=>({x:v.x+dx,y:v.y+dy}));}}
      onPointerUp={()=>{drag.current=null;}} onPointerCancel={()=>{drag.current=null;}}>
      {links.map(l=><line key={l.source.id+'/'+l.target.id} x1={l.source.x} y1={l.source.y} x2={l.target.x} y2={l.target.y} className={nearby.includes(l)?'neighbor':''}/>)}
      {nodes.map(n=><g key={n.id} transform={'translate('+n.x+' '+n.y+')'} role="button" tabIndex="0"
        aria-label={(n.group?n.group+' · ':'')+n.label} aria-pressed={n===active}
        className={'knowledge-node '+n.role+(n===active?' selected':'')}
        onClick={()=>setSelected(n.id)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();setSelected(n.id);}}}>
        <title>{n.label}</title><circle className="knowledge-hit" r="11"/><circle r={n.role==='root'?11:n.role==='group'?7:4.5}/>
        {(n.role==='root'||n.role==='group'||n===active||zoom>1.7) && <text y={n.role==='root'?25:16} textAnchor="middle">{n.label.length>22?n.label.slice(0,21)+'…':n.label}</text>}
      </g>)}
    </svg>
    <div className="knowledge-detail" aria-live="polite">
      <small>{active.group||'Connections'}</small><strong>{active.label}</strong>
      {active.info && <p>{active.info}</p>}
      {query && nodes.length===1 && <p>No matching memories.</p>}
      {!query && nodes.length===1 && <p>Your connections will appear as you practise.</p>}
      <div>{neighbors.map(({node,relation})=><button key={node.id} title={relation} onClick={()=>setSelected(node.id)}>{node.label}</button>)}</div>
      {omitted>0 && <small>Search to see more of your memories.</small>}
    </div>
  </div>;
}
