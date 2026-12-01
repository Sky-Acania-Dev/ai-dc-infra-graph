import {useEffect,useLayoutEffect,useRef,useState,type RefObject} from "react";
import {insideMap} from "./mapZoomEvents";
import {useMapZoomEvents} from "./useMapZoomEvents";

type Point={x:number;y:number};
const sample=(touches:TouchList)=>{
  const a=touches[0],b=touches[1];
  return {center:{x:(a.clientX+b.clientX)/2,y:(a.clientY+b.clientY)/2},distance:Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)};
};

/** Zoom only the scrollable cabinet drawing, retaining its graphics and ordinary wheel scrolling. */
export function useCabinetMapZoom(ref:RefObject<HTMLDivElement|null>,enabled:boolean,resetKey:string,onPinchStart:()=>void) {
  const [scale,setScale]=useState(1),scaleRef=useRef(1),renderedScale=useRef(1);
  const pinching=useRef(false),pinchStart=useRef(onPinchStart);pinchStart.current=onPinchStart;
  const anchor=useRef<{content:Point;screen:Point;inset:Point}|null>(null);
  const zoom=(factor:number,from:Point,to=from)=>{
    const element=ref.current;
    if(!element||!Number.isFinite(factor)||factor<=0)return;
    const frame=element.getBoundingClientRect(),drawing=element.querySelector('svg')?.getBoundingClientRect();
    if(!drawing)return;
    const next=Math.max(.15,Math.min(6,scaleRef.current/factor));
    anchor.current={content:{x:(from.x-drawing.left)/renderedScale.current,y:(from.y-drawing.top)/renderedScale.current},screen:{x:to.x-frame.left,y:to.y-frame.top},
      inset:{x:drawing.left-frame.left+element.scrollLeft,y:drawing.top-frame.top+element.scrollTop}};
    scaleRef.current=next;setScale(next);
  };
  useMapZoomEvents(ref,zoom,true,enabled);
  const zoomCallback=useRef(zoom);zoomCallback.current=zoom;
  useEffect(()=>{scaleRef.current=1;setScale(1);anchor.current=null;pinching.current=false;},[resetKey]);
  useLayoutEffect(()=>{
    if(ref.current&&anchor.current){ref.current.scrollLeft=anchor.current.content.x*scale+anchor.current.inset.x-anchor.current.screen.x;ref.current.scrollTop=anchor.current.content.y*scale+anchor.current.inset.y-anchor.current.screen.y;}
    renderedScale.current=scale;anchor.current=null;
  },[scale,ref]);
  useEffect(()=>{
    const element=ref.current;
    if(!enabled||!element)return;
    let previous:ReturnType<typeof sample>|null=null;
    const start=(event:TouchEvent)=>{
      if(event.touches.length!==2)return;
      const frame=element.getBoundingClientRect();
      const touches=Array.from(event.touches);
      if(!touches.every(t=>element.contains(t.target as Node)&&insideMap(frame,{x:t.clientX,y:t.clientY})))return;
      event.preventDefault();previous=sample(event.touches);pinching.current=true;pinchStart.current();
    };
    const move=(event:TouchEvent)=>{
      if(!previous||event.touches.length!==2)return;
      event.preventDefault();event.stopPropagation();
      const next=sample(event.touches);
      if(previous.distance>0&&next.distance>0)zoomCallback.current(previous.distance/next.distance,previous.center,next.center);
      previous=next;
    };
    const end=()=>{previous=null;pinching.current=false;};
    element.addEventListener('touchstart',start,{passive:false});element.addEventListener('touchmove',move,{passive:false});
    element.addEventListener('touchend',end);element.addEventListener('touchcancel',end);
    return()=>{element.removeEventListener('touchstart',start);element.removeEventListener('touchmove',move);element.removeEventListener('touchend',end);element.removeEventListener('touchcancel',end);pinching.current=false;};
  },[ref,enabled]);
  return {scale,pinching};
}
