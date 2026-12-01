import {useEffect,useMemo,useRef,useState} from "react";
import {routingApi} from "./api";
import {formatInches} from "./dimensions";
import {storageChoices,storagePayload} from "./storageAssignments";
import {resolveReviewMutation} from "./reviewChanges";
import type {CableReview,ReviewGroup,StorageAssignment} from "./types";

export function useCableStorageEditor(layoutUid:string|undefined,review:CableReview|null,groups:ReviewGroup[],replace:(value:CableReview)=>void,confirmed:boolean,routeEditing:boolean) {
  const latestReview=useRef(review);latestReview.current=review;
  const [snapshot,setSnapshot]=useState<CableReview|null>(null),[uids,setUids]=useState<string[]>([]);
  const [key,setKey]=useState(""),[kind,setKind]=useState<StorageAssignment["kind"]>("SLACK_STORAGE");
  const [position,setPosition]=useState(""),[extraLength,setExtraLength]=useState(""),[notes,setNotes]=useState("");
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState("");
  const generation=useRef(0);
  useEffect(()=>{setSnapshot(null);setUids([]);setError("");setMessage("");setBusy(false);generation.current++;return()=>{generation.current++;};},[layoutUid]);
  const selected=useMemo(()=>snapshot?.groups.filter(g=>uids.includes(g.uid))??[],[snapshot,uids]);
  const choices=useMemo(()=>snapshot?storageChoices(snapshot,selected):[],[snapshot,selected]);
  const choice=choices.find(c=>c.key===key);
  const changed=Boolean(snapshot&&snapshot!==review);
  const begin=()=>{
    if(!review||!confirmed||routeEditing||busy||!groups.length)return;
    setSnapshot(review);setUids(groups.map(g=>g.uid));setError("");setMessage("");
    const available=storageChoices(review,groups),saved=groups[0].storage_assignment;
    const same=saved&&groups.every(g=>JSON.stringify([g.storage_assignment?.kind,g.storage_assignment?.owner_kind,g.storage_assignment?.owner_uid,g.storage_assignment?.tier,g.storage_assignment?.start_in,g.storage_assignment?.end_in,g.storage_assignment?.position_in,g.storage_assignment?.extra_length_in,g.storage_assignment?.notes])===JSON.stringify([saved.kind,saved.owner_kind,saved.owner_uid,saved.tier,saved.start_in,saved.end_in,saved.position_in,saved.extra_length_in,saved.notes]));
    const existing=same?available.find(c=>saved.segment_ids.includes(c.segmentId)&&c.tier===saved.tier&&c.start===saved.start_in&&c.end===saved.end_in):undefined;
    setKey(existing?.key??available[0]?.key??"");setKind(same?saved.kind:"SLACK_STORAGE");
    setPosition(existing&&saved?.position_in!=null?formatInches(saved.position_in-existing.start):"");
    setExtraLength(same&&saved.extra_length_in!=null?formatInches(saved.extra_length_in):"");setNotes(same?saved.notes:"");
  };
  const cancel=()=>{if(!busy){setSnapshot(null);setError("");}};
  let localError="";
  if(snapshot)try{storagePayload(snapshot,selected,choice,kind,position,extraLength,notes);}catch(reason){localError=String(reason).replace(/^Error: /,"");}
  const save=async(remove=false)=>{
    if(!snapshot||!layoutUid||busy||changed||!confirmed)return;
    // Complete local validation before making any write request.
    let payload;
    try{payload=storagePayload(snapshot,selected,choice,kind,position,extraLength,notes,remove);}catch(reason){setError(String(reason));return;}
    const epoch=generation.current;
    setBusy(true);setError("");
    try{
      const result=await routingApi.storageBatch(layoutUid,payload,snapshot);
      if(epoch!==generation.current)return;
      const updated=await resolveReviewMutation(result,latestReview.current,()=>routingApi.cableReview(layoutUid,undefined,snapshot.scope??'pilot'));
      if(epoch!==generation.current)return;
      replace(updated);setSnapshot(null);setMessage(`${remove?"Removed":"Saved"} storage assignments for ${selected.length} groups. Existing route chains are unchanged.`);
    }catch(reason){if(epoch===generation.current)setError(String(reason));}
    finally{if(epoch===generation.current)setBusy(false);}
  };
  const chooseSegment=(segmentId:string)=>{
    if(busy)return;
    const options=choices.filter(c=>c.segmentId===segmentId),candidate=options.find(c=>c.tier===choice?.tier)??options[0];
    if(candidate){setKey(candidate.key);setPosition("");setError("");}else setError("This segment is not shared by all selected routes on the same tier. Choose a listed segment or edit their routes first.");
  };
  return {open:Boolean(snapshot),begin,cancel,save,busy,error,message,localError,changed,choices,choice,key,setKey:(value:string)=>{setKey(value);setPosition("");setError("");},kind,setKind,position,setPosition,extraLength,setExtraLength,notes,setNotes,chooseSegment,
    selected,canSave:Boolean(snapshot&&confirmed&&!busy&&!changed&&!localError),canRemove:Boolean(snapshot&&confirmed&&!busy&&!changed&&selected.some(g=>g.storage_assignment))};
}
export type CableStorageEditor=ReturnType<typeof useCableStorageEditor>;
