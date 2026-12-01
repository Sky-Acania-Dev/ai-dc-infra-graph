import {useEffect,useRef,type RefObject} from "react";
import {attachMapZoomEvents} from "./mapZoomEvents";

export function useMapZoomEvents(ref:RefObject<HTMLElement|SVGSVGElement|null>,zoom:(factor:number,point:{x:number;y:number})=>void,pinchOnly=false,enabled=true) {
  const callback=useRef(zoom);callback.current=zoom;
  useEffect(()=>{
    if(!enabled||!ref.current)return;
    return attachMapZoomEvents(ref.current,(factor,point)=>callback.current(factor,point),pinchOnly);
  },[ref,pinchOnly,enabled]);
}
