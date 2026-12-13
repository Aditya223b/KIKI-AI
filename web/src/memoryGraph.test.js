import test from 'node:test';
import assert from 'node:assert/strict';
import {memoryGraph} from './memoryGraph.js';
test('graph connects actual shared calls, subjects and practice days',()=>{
  const map={world:[{id:1,fact:'Studies pottery',about:'Pottery',sourceCall:4}],learning:[{id:2,phrase:'turn the wheel',sourceCall:4,practiceDays:['2026-12-13'],uses:1,days:1}]};
  const {nodes,links}=memoryGraph(map);
  assert.ok(nodes.every(n=>Number.isFinite(n.x)&&Number.isFinite(n.y)));
  assert.equal(links.filter(l=>l.target.id==='call-4').length,2);
  assert.ok(links.some(l=>l.target.id==='day-2026-12-13'));
  assert.equal(memoryGraph(map,'pottery').nodes.some(n=>n.id==='learning-2'),false);
  assert.deepEqual(memoryGraph({}).nodes.map(n=>n.id),['self']);
});
