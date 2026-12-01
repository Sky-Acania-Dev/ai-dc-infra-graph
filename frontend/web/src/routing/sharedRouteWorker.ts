import { ManualRouteEngine } from "./manualRouteEngine";
import { planSharedRoute, type RequiredRouteSegment, type SharedRouteResult } from "./sharedRoutePlanner";
import type { ManualDraft, PlanningSegment, ReviewGroup } from "./types";

export type SharedWorkerRequest = {segments:PlanningSegment[];groups:ReviewGroup[];drafts:Record<string,ManualDraft>;required:RequiredRouteSegment[]};
export type SharedWorkerProgress = {uid:string;checked:number;result?:SharedRouteResult;error?:string};
const scope=self as unknown as {onmessage:((event:MessageEvent<SharedWorkerRequest>)=>void)|null;postMessage:(value:SharedWorkerProgress)=>void};
scope.onmessage=({data})=>{
  const engine=new ManualRouteEngine(data.segments),cache=new Map<string,SharedRouteResult>();
  for (const [index,group] of data.groups.entries()) {
    try {
      const base=data.drafts[group.uid];
      if (!base) throw new Error("Endpoint tiers are missing. Restart the route editor.");
      const signature=JSON.stringify([group.source_cabinet_uid,group.destination_cabinet_uid,base.startTier,base.endTier]);
      const result=cache.get(signature) ?? planSharedRoute(engine,group,base,data.required);
      cache.set(signature,result);scope.postMessage({uid:group.uid,checked:index+1,result});
    } catch(reason) {scope.postMessage({uid:group.uid,checked:index+1,error:String(reason).replace(/^Error: /,"")});}
  }
};
