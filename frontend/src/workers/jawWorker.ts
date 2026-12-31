import {indexOpposition, jawPose, steps, type Surface, type Query} from '../features/inspection/jawMotion';

let measure:ReturnType<typeof indexOpposition> | null = null;
let generation=0;
self.onmessage = ({data}:{data:{surface?:Surface; query:Query; id:number}})=>{
  const {surface,query,id}=data;
  generation=id;
  let step=0;
  // Yield between batches so another movement can replace the pending path.
  function batch() {
    if(id!==generation) return;
    try {
      if(!measure) throw Error('尚未加载对颌模型');
      const started=performance.now();
      do {
        const frame=measure(jawPose(query,step),step);
        self.postMessage({id,frame},{transfer:[frame.values.buffer]});
        step++;
      } while(step<=steps && performance.now()-started<35);
      if(step<=steps) setTimeout(batch,0);
    } catch (e) { self.postMessage({id,error:String(e)}); }
  }
  try {
    if(surface) measure=indexOpposition(surface);
    batch();
  } catch (e) {self.postMessage({id,error:String(e)})}
};
