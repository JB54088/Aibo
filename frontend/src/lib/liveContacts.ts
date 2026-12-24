import {contactColors} from './crownReview.ts';
import {occlusionMap} from './occlusion.ts';

export type LiveRequest = {
  side:'mesial'|'distal'|'occlusion'; tooth:number; opposing?:number;
  target:number; nearOnly:boolean;
};
export type LiveSamples = {values:Float32Array; sampled:number};
export type LiveOverlay = LiveSamples & {
  request:LiveRequest; positions:Float32Array; colors:Float32Array;
  min:number|null; valid:number; near:number; limit:number;
};

// Never expose preview measurements as a CrownReview or export certificate.
// The request is memoized by the UI and replaced on case, side or scale changes.
export function liveOverlay(request:LiveRequest|undefined,positions:Float32Array,samples?:LiveSamples,
  previous?:LiveOverlay):LiveOverlay|undefined {
  if(!request || !samples || samples.values.length*3!==positions.length)return;
  const {values}=samples;
  const cached=previous?.request===request ? previous : undefined;
  const common={...samples,request,positions};
  if(request.side==='occlusion'){
    return {...common,...occlusionMap(values,request.target,request.nearOnly,undefined,cached)};
  }
  let minimum=Infinity, valid=0;
  for(const d of values)if(Number.isFinite(d)){
    minimum=Math.min(d,minimum);
    valid++;
  }
  return {...common,min:valid?minimum:null,valid,near:0,limit:0,
    colors:contactColors(values,request.target,cached)};
}
