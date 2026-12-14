import { useEffect, useRef, useState } from "react";
// @ts-ignore Vite emits the PDF worker as a separate application asset.
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

export function PdfPreview({pdf,ready}:{pdf:string;ready:()=>void}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState("");
  useEffect(()=>{
    let active=true, dispose: (()=>void) | undefined;
    async function draw(){
      const js = await import("pdfjs-dist/legacy/build/pdf.mjs");
      if (!active) return;
      js.GlobalWorkerOptions.workerSrc = workerUrl;
      const task = js.getDocument({data:Uint8Array.from(atob(pdf),c=>c.charCodeAt(0)),useSystemFonts:false});
      dispose=()=>{void task.destroy();};
      const doc=await task.promise;
      const page=await doc.getPage(1);
      const el=canvas.current;
      if (!active || !el) return;
      const viewport=page.getViewport({scale:2.25});
      el.width=Math.ceil(viewport.width);
      el.height=Math.ceil(viewport.height);
      await page.render({canvas:el,viewport}).promise;
      if (active) ready();
    }
    draw().catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;dispose?.();};
  },[pdf]);
  return error ? <p role="alert">PDF preview unavailable. {error}</p> :
    <div style={{overflow:"auto",maxHeight:"72vh",margin:"12px 0",background:"#dadce0",padding:"10px"}}>
      <canvas aria-label="Reviewed resume PDF" ref={canvas} style={{display:"block",width:"100%",maxWidth:840,minWidth:520,margin:"auto"}}/>
    </div>;
}
