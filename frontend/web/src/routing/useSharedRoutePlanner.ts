import { useEffect, useMemo, useState } from "react";
import type { ManualRouteEngine } from "./manualRouteEngine";
import { planSharedRoute, type RequiredRouteSegment, type SharedRouteResult } from "./sharedRoutePlanner";
import type { ManualDraft, ReviewGroup } from "./types";
import type { SharedWorkerProgress } from "./sharedRouteWorker";

type Progress = {input: object | null; checked: number; results: Record<string,SharedRouteResult>; errors: Record<string,string>};

/** Plan in a local worker to keep touch/pan responsive. Never calls an API. */
export function useSharedRoutePlanner(engine: ManualRouteEngine, groups: ReviewGroup[], drafts: Record<string,ManualDraft>, required: RequiredRouteSegment[], enabled: boolean) {
  const input=useMemo(()=>({engine,groups,drafts,required,enabled}),[engine,groups,drafts,required,enabled]);
  const [progress,setProgress]=useState<Progress>({input:null,checked:0,results:{},errors:{}});
  useEffect(()=>{
    if (!enabled || !required.length) return;
    let cancelled=false, index=0;
    const results: Progress["results"]={},errors: Progress["errors"]={};
    const cache=new Map<string,SharedRouteResult>();
    let timer:ReturnType<typeof setTimeout>|undefined;
    let worker:Worker|undefined;
    const publish=()=>{if(!cancelled)setProgress({input,checked:index,results:{...results},errors:{...errors}});};
    const receive=({uid,checked,result,error}:SharedWorkerProgress)=>{
      if(cancelled)return;
      index=checked;
      if(result)results[uid]=result;
      if(error)errors[uid]=error;
      if(!timer)timer=setTimeout(()=>{timer=undefined;publish();},100);
      if(index===groups.length){clearTimeout(timer);timer=undefined;publish();}
    };
    function step() {
      if (cancelled) return;
      // Rack-pair/type groups with identical takeoffs and tiers can reuse the same proposal.
      const group=groups[index],base=drafts[group.uid];
      try {
        if (!base) throw new Error("Endpoint tiers are missing. Restart the route editor.");
        const signature=JSON.stringify([group.source_cabinet_uid,group.destination_cabinet_uid,base.startTier,base.endTier]);
        const result=cache.get(signature) ?? planSharedRoute(engine,group,base,required);
        cache.set(signature,result); results[group.uid]=result;
      } catch(reason) {errors[group.uid]=String(reason).replace(/^Error: /,"");}
      index++;
      publish();
      if (index < groups.length) timer=setTimeout(step,0);
    }
    setProgress({input,checked:0,results:{},errors:{}});
    if (groups.length) {
      try {
        if (typeof Worker === "undefined") throw new Error("Web workers unavailable");
        worker=new Worker(new URL("./sharedRouteWorker.ts",import.meta.url),{type:"module"});
        worker.onmessage=(event:MessageEvent<SharedWorkerProgress>)=>receive(event.data);
        worker.onerror=()=>{
          worker?.terminate();clearTimeout(timer);timer=undefined;
          if(!cancelled){index=0;timer=setTimeout(step,0);}
        };
        worker.postMessage({segments:[...engine.edges.values()],groups,drafts,required});
      } catch {worker?.terminate();timer=setTimeout(step,0);}
    }
    return ()=>{cancelled=true;clearTimeout(timer);worker?.terminate();};
  },[input]);
  const current=progress.input === input && enabled && required.length > 0;
  return {checked:current ? progress.checked : 0,results:current ? progress.results : {},errors:current ? progress.errors : {},
    pending:Boolean(enabled && required.length && (!current || progress.checked < groups.length))};
}
