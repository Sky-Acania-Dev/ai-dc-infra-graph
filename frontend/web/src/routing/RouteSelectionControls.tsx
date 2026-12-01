import {reviewPairKey,routeActionLabel} from "./rackPairRoutes";
import type {ReviewGroup} from "./types";
import type {ManualRouteEditor} from "./useManualRouteEditor";

function actionLabel(selected:ReviewGroup[]) {
  return selected.length>1?`${selected.some(g=>g.route_source==='MANUAL')?'Change':'Set'} all ${selected.length} routes`:routeActionLabel(selected);
}
function editSelected(editor:ManualRouteEditor,selected:ReviewGroup[]) {
  editor.begin(selected.map(g=>g.uid),selected.length>1);
}

export function RouteSelectionBar({editor,shown}:{editor:ManualRouteEditor;shown:ReviewGroup[]}) {
  const selected=editor.groups,pairs=new Set(selected.map(reviewPairKey)).size;
  return <div className={`route-selection-bar ${selected.length?'has-selection':''}`} aria-label="Batch route selection">
    <b role="status">{selected.length} selected cable groups · {pairs} rack pairs</b>
    <button className="route-card-edit" disabled={editor.busy||!selected.length} aria-label={`Edit all ${selected.length} selected routes`} onClick={()=>editSelected(editor,selected)}>{selected.length?actionLabel(selected):'Edit selected routes'}</button>
    <button disabled={editor.busy||!selected.length} onClick={()=>editor.storage?.begin()}>Assign U-turn / slack storage</button>
    <button disabled={editor.busy||!shown.length} onClick={()=>editor.selectShown(shown)}>Select filtered groups on this page ({shown.length})</button>
    <button disabled={editor.busy} onClick={editor.clearSelected}>Clear selection</button>
  </div>;
}

export function RouteCardActions({editor,chosen,pairLabel}:{editor:ManualRouteEditor;chosen:ReviewGroup[];pairLabel:string}) {
  const selected=editor.groups;
  return <div className="route-card-actions"><span>{chosen.length} type{chosen.length===1?'':'s'} selected here{selected.length>chosen.length?` · ${selected.length} selected in total`:''}</span>
    <button className="route-card-edit" disabled={editor.busy} title="Edit every checked cable group, including selections on other cards and pages."
      aria-label={`${actionLabel(selected)} · ${pairLabel}`} onClick={()=>editSelected(editor,selected)}>{actionLabel(selected)}</button>
    <button className="route-card-storage" disabled={editor.busy} aria-label={`Assign U-turn / slack storage to all ${selected.length} selected groups · ${pairLabel}`} onClick={()=>editor.storage?.begin()}>Assign U-turn / slack storage</button>
    <button className="route-card-clear" disabled={editor.busy} aria-label={`Clear selected types · ${pairLabel}`} onClick={()=>chosen.forEach(g=>editor.toggle(g.uid))}>Clear</button>
  </div>;
}
