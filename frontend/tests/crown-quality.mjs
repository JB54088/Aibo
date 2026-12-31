import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewCrown,reviewTicket} from '../src/features/inspection/crownReview.ts';
import {classifyReview,flankDistance} from '../src/features/inspection/crownQuality.ts';
import {targetRows} from '../src/features/inspection/refitComparison.ts';

const target={occlusal:.32,proximal:-.08,minimum:.5};
const clean={complete:true,closed:true,mesial:{minimum:-.08},distal:null,antagonist:.32,target,issues:[]};

test('Differentiate structural export block, serious geometry, planned contact, coverage and pending checks',()=>{
  const grade=(opts={})=>classifyReview({...clean,...opts}).level;
  assert.equal(grade(),'checked');
  assert.equal(grade({closed:false,wall:{failed:4}}),'blocked');
  assert.equal(grade({selfIntersection:[0,5]}),'blocked');
  assert.equal(grade({wall:{failed:1}}),'critical');
  assert.equal(grade({paths:[{negatives:1}]}),'critical');
  assert.equal(grade({antagonistCrossings:1}),'critical');
  assert.equal(grade({antagonist:null,opposingEstimate:{overRange:true,limit:1.5}}),'critical');
  assert.equal(grade({mesial:{minimum:-.081}}),'critical');
  assert.equal(grade({flanks:[{side:'mesial',unclassifiedCrossings:1}]}),'critical');
  assert.equal(grade({issues:['牙冠与牙模有重叠']}),'critical');
  assert.equal(grade({issues:['远中无可靠邻牙分片']}),'review');
  assert.equal(grade({issues:['牙模装配尚未完成核查']}),'pending');
  assert.equal(grade({complete:false}),'pending');
});

test('The live revision supplies bounds, geometry intersections and a distinct unknown side',()=>{
  const tracer={};
  const editor={outer_offset:0,result:()=>({closed:true,free(){},
    positions:()=>Float32Array.of(0,0,0,1,0,0,0,1,0),indices:()=>Uint32Array.of(0,1,2)}),
    contact_samples:(_,i)=>i===1?new Float32Array():Float32Array.of(i===0?-2.25:.32,1,1,1),
    antagonist_crossings:()=>2,
    local_flank_review:(t,m,d)=>{
      assert.equal(t,tracer);
      assert.equal(m,-2.25);
      assert(Number.isNaN(d));
      return JSON.stringify([{side:'mesial',limit:1.5,overRange:true},
        {side:'distal',selectedCrossings:2,unclassifiedCrossings:3}]);
    }};
  const r=reviewCrown(editor,tracer,[{},{}],8,{...target,tooth:48,opposing:0,full:false});
  assert.equal(r.mesial.minimum,-2.25);
  assert.equal(flankDistance(r,'mesial'),'≤ -1.500 mm');
  assert.equal(flankDistance(r,'mesial',-.1),'-0.100 mm');
  assert.equal(flankDistance(r,'distal'),'未测');
  assert.equal(targetRows(r,target)[0].delta,null);
  assert(r.issues.some(s=>s.includes('远中候选面')));
  assert(r.issues.some(s=>s.includes('未分型组织')));
  const ticket=reviewTicket(r);
  assert.equal(ticket.mesial.minimum,null);
  assert.equal(ticket.mesial.minimumAtMost,-1.5);
  assert.equal(ticket.antagonistCrossings,2);
  assert.equal(ticket.quality.level,'critical');
  assert.equal(ticket.status,'待复核草稿');
});
