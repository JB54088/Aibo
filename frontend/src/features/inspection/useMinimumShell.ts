import {useEffect,useState,type RefObject} from 'react';
import {CoreClient} from '../../services/coreClient';
import type {MinimumReference} from '../../workers/worker';

type ReferenceState={key:object;mesh?:MinimumReference;error?:string};

/** Keyed by the fitted lining, not the outside mesh that changes on every stroke.
 * Use an isolated WASM heap: a long distance-field solve must never queue up
 * sculpt requests, or restore a draft over the user's editable geometry. */
export function useMinimumShell(client:RefObject<CoreClient|null>,key:object|undefined){
  const [state,setState]=useState<ReferenceState>();
  const [request,retry]=useState(0);
  useEffect(()=>{
    setState(undefined);
    const source=client.current;
    if(!key||!source)return;
    let worker:CoreClient|undefined;
    let cancelled=false;
    const build=async()=>{
      try{
        const data=await source.call<Uint8Array>('save_crown_draft');
        if(cancelled)return;
        worker=new CoreClient();
        const mesh=await worker.call<MinimumReference>('build_minimum_shell',{data},[data.buffer]);
        if(!cancelled)setState({key,mesh});
      }catch(e){
        if(cancelled)return;
        const error=e instanceof Error?e.message:String(e);
        if(error.includes('请先结束当前笔画'))timer=window.setTimeout(build,250);
        else setState({key,error});
      }finally{worker?.dispose()}
    };
    let timer=window.setTimeout(build,50);
    return ()=>{cancelled=true;window.clearTimeout(timer);worker?.dispose()};
  },[client,key,request]);
  const current=state?.key===key ? state : undefined;
  return {mesh:current?.mesh,error:current?.error,busy:!!key&&!current,retry:()=>retry(n=>n+1)};
}
