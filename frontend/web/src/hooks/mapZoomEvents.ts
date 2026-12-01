type Point={x:number;y:number};
type MapElement=HTMLElement|SVGSVGElement;
type GestureEvent=Event&{scale:number;clientX?:number;clientY?:number};

export function insideMap(frame:Pick<DOMRect,"left"|"top"|"width"|"height">,point:Point) {
  return Number.isFinite(point.x)&&Number.isFinite(point.y)&&point.x>=frame.left&&point.x<frame.left+frame.width&&point.y>=frame.top&&point.y<frame.top+frame.height;
}

/** Non-passive, element-local handlers can cancel browser zoom; React wheel handlers cannot. */
export function attachMapZoomEvents(element:MapElement,zoom:(factor:number,point:Point)=>void,pinchOnly=false) {
  const touches=new Set<number>();
  let gestureScale:number|null=null;
  const pointerDown=(event:PointerEvent)=>{if(event.pointerType==="touch"&&insideMap(element.getBoundingClientRect(),{x:event.clientX,y:event.clientY}))touches.add(event.pointerId);};
  const pointerUp=(event:PointerEvent)=>{touches.delete(event.pointerId);};
  const wheel=(event:WheelEvent)=>{
    const point={x:event.clientX,y:event.clientY};
    if(!event.cancelable||!insideMap(element.getBoundingClientRect(),point)||pinchOnly&&!event.ctrlKey||!Number.isFinite(event.deltaY)||event.deltaY===0)return;
    event.preventDefault();event.stopPropagation();
    // Trackpad pinch is reported as Ctrl+wheel by Chromium. Keep small deltas smooth.
    const factor=event.ctrlKey?Math.exp(Math.max(-200,Math.min(200,event.deltaY))*.01):event.deltaY<0?.85:1.18;
    zoom(factor,point);
  };
  const gesturePoint=(event:GestureEvent)=>{
    const frame=element.getBoundingClientRect();
    return {x:event.clientX??frame.left+frame.width/2,y:event.clientY??frame.top+frame.height/2};
  };
  const start=(event:Event)=>{
    const gesture=event as GestureEvent;
    if(!event.cancelable||!insideMap(element.getBoundingClientRect(),gesturePoint(gesture)))return;
    event.preventDefault();event.stopPropagation();gestureScale=gesture.scale||1;
  };
  const change=(event:Event)=>{
    const gesture=event as GestureEvent;
    if(gestureScale===null||!event.cancelable||!Number.isFinite(gesture.scale)||gesture.scale<=0)return;
    event.preventDefault();event.stopPropagation();
    // Touch-pointer handlers already perform phone pinch zoom; avoid applying it twice.
    if(touches.size<2)zoom(gestureScale/gesture.scale,gesturePoint(gesture));
    gestureScale=gesture.scale;
  };
  const end=(event:Event)=>{if(gestureScale!==null){if(event.cancelable)event.preventDefault();event.stopPropagation();gestureScale=null;}};
  element.addEventListener('wheel',wheel as EventListener,{passive:false});
  element.addEventListener('pointerdown',pointerDown as EventListener);
  element.addEventListener('pointerup',pointerUp as EventListener);
  element.addEventListener('pointercancel',pointerUp as EventListener);
  element.addEventListener('gesturestart',start,{passive:false});
  element.addEventListener('gesturechange',change,{passive:false});
  element.addEventListener('gestureend',end,{passive:false});
  return ()=>{
    element.removeEventListener('wheel',wheel as EventListener);
    element.removeEventListener('pointerdown',pointerDown as EventListener);
    element.removeEventListener('pointerup',pointerUp as EventListener);
    element.removeEventListener('pointercancel',pointerUp as EventListener);
    element.removeEventListener('gesturestart',start);
    element.removeEventListener('gesturechange',change);
    element.removeEventListener('gestureend',end);
  };
}
