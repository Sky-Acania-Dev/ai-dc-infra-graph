import { useEffect, useMemo, useRef, useState } from "react";
import { routingApi } from "./api";
import { ManualRouteEngine, emptyDraft, sameRackPair } from "./manualRouteEngine";
import { formatInches } from "./dimensions";
import { MAX_MANUAL_GROUPS, MAX_SHARED_SEGMENTS, requiredRouteSegment, validatedBatchGroups, shortestRouteDrafts, type RequiredRouteSegment, type RouteStopKind } from "./sharedRoutePlanner";
import { useSharedRoutePlanner } from "./useSharedRoutePlanner";
import type { CableReview, ManualDraft, ReviewGroup } from "./types";
import { useCableStorageEditor } from "./useCableStorageEditor";
import {resolveReviewMutation} from "./reviewChanges";

export function useManualRouteEditor(layoutUid: string | undefined, review: CableReview | null, replace: (data: CableReview) => void, reload: () => void, confirmed=true) {
  const latestReview=useRef(review);latestReview.current=review;
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const [activeUid, setActiveUid] = useState("");
  const [drafts, setDrafts] = useState<Record<string, ManualDraft>>({});
  const [versions, setVersions] = useState<Record<string, string | null>>({});
  const [revision, setRevision] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [mode, setMode] = useState<"INDIVIDUAL" | "SHARED">("INDIVIDUAL");
  const [required, setRequired] = useState<RequiredRouteSegment[]>([]);
  const [clickKind,setClickKind]=useState<RouteStopKind>('VIA');
  const stopSequence=useRef(0);
  useEffect(() => {setSelected([]); setEditing(false); setDrafts({}); setRequired([]); setMessage(""); setError("");}, [layoutUid, Boolean(review)]);
  const engine = useMemo(() => new ManualRouteEngine(review?.planning_segments ?? []), [review?.planning_segments]);
  const groups = useMemo(()=>review?.groups.filter(g => selected.includes(g.uid)) ?? [],[review?.groups,selected]);
  const storage = useCableStorageEditor(layoutUid, review, groups, replace, confirmed, editing);
  const shared = useSharedRoutePlanner(engine,groups,drafts,required,editing && mode === "SHARED");
  const effectiveDrafts = mode === "SHARED" ? Object.fromEntries(Object.entries(shared.results).map(([uid,result])=>[uid,result.draft])) : drafts;
  const active = review?.groups.find(g => g.uid === activeUid);
  const draft = active ? effectiveDrafts[active.uid] ?? drafts[active.uid] ?? emptyDraft(active) : null;
  const local = useMemo(() => {
    if (!editing || !active || !draft) return {preview: null, error: ""};
    try {return {preview: engine.preview(active, draft), error: ""};} catch (reason) {return {preview: null, error: String(reason).replace(/^Error: /, "")};}
  }, [editing, active, draft, engine]);
  const complete = (g: ReviewGroup) => {try {return Boolean(effectiveDrafts[g.uid] && engine.isComplete(g, effectiveDrafts[g.uid]));} catch {return false;}};
  const completed = groups.filter(complete).length;
  const topologyChanged = editing && revision !== review?.topology_revision;
  const change = (next: ManualDraft) => {if (active) {setDrafts(current => ({...current, [active.uid]: next})); setError(""); setMessage("");}};
  const append = (ids: string[]) => {
    if (!active || !draft || busy) return;
    const next = {...draft, ids: [...draft.ids, ...ids], checkpoints: [...draft.checkpoints, draft.ids.length]};
    try {engine.preview(active, next); change(next);} catch (reason) {setError(String(reason));}
  };
  const chooseSegments = (ids: string[]) => {
    if (!editing || !active || !draft || busy || topologyChanged) return;
    try {
      if (mode === "SHARED") {
        const item=requiredRouteSegment(engine,ids);
        if (required.length >= MAX_SHARED_SEGMENTS) throw new Error(`Use at most ${MAX_SHARED_SEGMENTS} shared segments per batch.`);
        if(item.opening&&clickKind!=='VIA')throw new Error('A tier opening cannot store slack or host a U-turn.');
        setRequired(items=>[...items,{...item,id:`route-stop-${++stopSequence.current}`,kind:clickKind}]);
        setError("");setMessage("");return;
      }
      const result = engine.connectPhysicalSegment(active, draft, ids);
      change(result.draft);
      setMessage(result.bridge.load_ids.length
        ? `Connected to ${result.segment.label} with a local A* bridge: ${formatInches(result.bridge.planar_length_in)} · ${result.bridge.vertical_transition_count} tier changes. Undo removes this whole choice.`
        : `Added ${result.segment.label} to the draft.`);
    } catch (reason) {setMessage(""); setError(String(reason).replace(/^Error: /, ""));}
  };
  const begin = (groupUids: string[] = selected, sharedMode?: boolean, fromStorage=false) => {
    const chosen = review?.groups.filter(g=>groupUids.includes(g.uid)) ?? [];
    if (!confirmed || !review || !chosen.length || storage.open&&!fromStorage || storage.busy) return;
    if (chosen.length > MAX_MANUAL_GROUPS) {setError(`Select at most ${MAX_MANUAL_GROUPS} cable groups per batch.`); return;}
    setSelected(chosen.map(g=>g.uid));
    setDrafts(Object.fromEntries(chosen.map(g => [g.uid, emptyDraft(g)])));
    setVersions(Object.fromEntries(chosen.map(g => [g.uid, g.manual_version])));
    setRequired([]);setClickKind('VIA');setMode((sharedMode ?? new Set(chosen.map(g=>JSON.stringify([g.source_cabinet_uid,g.destination_cabinet_uid]))).size > 1) ? "SHARED" : "INDIVIDUAL");
    setRevision(review.topology_revision); setActiveUid(chosen[0].uid); setEditing(true); setError(""); setMessage(""); setNotes("");
  };
  const cancel = () => {setEditing(false); setError(""); setMessage("Draft discarded. Saved routes are unchanged.");};
  const startOverShortest=()=>{
    if(!editing||busy||!groups.length)return;
    setRequired([]);setMode('SHARED');setClickKind('VIA');setDrafts(shortestRouteDrafts(groups,drafts));setError('');
    setMessage(`Started new A* shortest-path drafts for ${groups.length} selected groups. Selected endpoint tiers are retained. Saved routes change only after Save manual batch.`);
  };
  const save = async () => {
    if (!confirmed || !layoutUid || !review || busy || !editing) return;
    // Recheck every full chain locally immediately before making the only route-write request.
    if (!groups.length || groups.length !== selected.length || completed !== groups.length || topologyChanged) {setError("Complete every selected route against the current graph before saving."); return;}
    if (mode === "SHARED" && shared.pending) {setError("Wait for every group to be checked locally."); return;}
    try {
      const updates=validatedBatchGroups(engine,groups,effectiveDrafts,versions);
      setBusy(true); setError("");
      const result = await routingApi.manualBatch(layoutUid, {scope: review.scope ?? "pilot", topology_revision: revision, notes,
        groups: updates},false,review);
      const updated=await resolveReviewMutation(result,latestReview.current,()=>routingApi.cableReview(layoutUid,undefined,review.scope??'pilot'));
      replace(updated); setEditing(false); setMessage(`Saved ${groups.length} manual group routes. A* defaults cannot overwrite them.`);
    } catch (reason) {setError(String(reason));} finally {setBusy(false);}
  };
  const reset = async () => {
    const manual = groups.filter(g => g.route_source === "MANUAL");
    if (!confirmed || !layoutUid || !review || busy || !manual.length || editing) return;
    setBusy(true); setError("");
    try {
      const result = await routingApi.manualBatch(layoutUid, {scope: review.scope ?? "pilot", topology_revision: review.topology_revision,
        groups: manual.map(g => ({group_uid: g.uid, expected_version: g.manual_version, segment_ids: [], start_tier: g.start_tier ?? 1, end_tier: g.end_tier ?? 1}))}, true,review);
      const updated=await resolveReviewMutation(result,latestReview.current,()=>routingApi.cableReview(layoutUid,undefined,review.scope??'pilot'));
      replace(updated); setMessage(`Reset ${manual.length} manual routes to defaults.`);
    } catch (reason) {setError(String(reason));} finally {setBusy(false);}
  };
  const selectIds = (ids: string[]) => {if (!editing && !busy && !storage.open && !storage.busy) {if (ids.length > MAX_MANUAL_GROUPS) setError(`Select at most ${MAX_MANUAL_GROUPS} cable groups per batch.`);else {setSelected(ids);setError("");}}};
  return {selected, editing, active, activeUid, setActiveUid, draft, preview: local.preview, error: error || local.error || (topologyChanged ? "Pathways changed. Reload before editing." : ""), message, notes, setNotes, busy: busy || storage.busy || storage.open,
    storage:{...storage,planRoute:()=>{if(storage.busy)return;const ids=storage.selected.map(g=>g.uid),kind=storage.kind;storage.cancel();begin(ids,true,true);setClickKind(kind);}}, groups, completed, complete, mode,clickKind,setClickKind,
    setMode: (next: "INDIVIDUAL" | "SHARED")=>{if(!busy){setMode(next);setError("");setMessage("");}},
    shared: {...shared,required,
      update:(id:string,value:Partial<RequiredRouteSegment>)=>{if(!busy)setRequired(items=>items.map(item=>item.id===id?{...item,...value}:item));},
      remove: (id:string)=>{if(!busy)setRequired(items=>items.filter(r=>r.id !== id));},
      setTier: (id:string,tier:RequiredRouteSegment["tier"])=>{if(!busy)setRequired(items=>items.map(r=>r.id === id ? {...r,tier} : r));},
      move: (index:number,delta:number)=>{if(!busy)setRequired(items=>{const next=[...items],to=index+delta;if(to>=0&&to<next.length)[next[index],next[to]]=[next[to],next[index]];return next;});}},
    canSave: Boolean(confirmed && groups.length && groups.length === selected.length && completed === groups.length && !topologyChanged && !busy && (mode !== "SHARED" || !shared.pending)),
    toggle: (uid: string) => selectIds(selected.includes(uid) ? selected.filter(id=>id !== uid) : [...selected,uid]),
    selectShown: (shown: ReviewGroup[]) => selectIds([...new Set([...selected, ...shown.map(g=>g.uid)])]),
    retainSelected: (eligible:ReviewGroup[])=>{const ids=new Set(eligible.map(g=>g.uid));selectIds(selected.filter(uid=>ids.has(uid)));},
    clearSelected: () => {if (!editing && !busy && !storage.open && !storage.busy) setSelected([]);}, begin, cancel, append, chooseSegments, chooseSegment: (id:string)=>chooseSegments([id]), save, reset,startOverShortest,
    beginShared: ()=>begin(selected,true),
    reload: () => {cancel(); reload();},
    undo: () => {if(mode === "SHARED")setRequired(items=>items.slice(0,-1));else if (draft) {const size=draft.checkpoints.at(-1)??Math.max(0,draft.ids.length-1);change({...draft, ids: draft.ids.slice(0,size), checkpoints: draft.checkpoints.slice(0, -1),maneuvers:draft.maneuvers?.filter(m=>m.after_edge_index+(m.kind==='U_TURN'?1:0)<size)});}},
    clearDraft: () => {if(mode === "SHARED")setRequired([]);else if (draft) change({...draft, ids: [], checkpoints: [],maneuvers:[]});},
    setTiers: (startTier: ManualDraft["startTier"], endTier: ManualDraft["endTier"]) => {if (draft) change({...draft, ids: [], checkpoints: [],maneuvers:[], startTier, endTier});},
    setAllTiers: ()=>{if(draft&&!busy)setDrafts(Object.fromEntries(groups.map(g=>[g.uid,{...emptyDraft(g),startTier:draft.startTier,endTier:draft.endTier}])));},
    useCurrent: () => {if (active?.route) change({...emptyDraft(active), ids: [...active.route.load_ids], checkpoints: [0],maneuvers:active.route.maneuvers?.map(m=>({...m}))});},
    copyToPair: () => {if (active && draft && local.preview?.complete) setDrafts(current => ({...current, ...Object.fromEntries(groups.filter(g => sameRackPair(active, g)).map(g => [g.uid, {...draft, ids: [...draft.ids], checkpoints: [0]}]))}));},
  };
}
export type ManualRouteEditor = ReturnType<typeof useManualRouteEditor>;
