import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Local rendering only. Use a Unicode font so Russian letters remain selectable.
export async function letterPdf(text:string) {
  const doc=await PDFDocument.create();
  const path=[join(process.env.WINDIR??"C:/Windows","Fonts","arial.ttf"),
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf","/System/Library/Fonts/Supplemental/Arial.ttf"].find(p=>existsSync(p));
  doc.registerFontkit(fontkit);
  const font=path ? await doc.embedFont(await readFile(path),{subset:true}) : await doc.embedFont(StandardFonts.Helvetica);
  const supported=new Set(font.getCharacterSet());
  const lines=text.trim().replace(/\r\n?/g,"\n").replace(/[\t\u00a0]/g," ").split("\n");
  if(lines.some(line=>[...line].some(c=>!supported.has(c.codePointAt(0)!)))) throw Error("Unsupported characters. Remove symbols the font cannot display.");
  const width=492;
  const layout=(size:number)=>{
    const rows:string[]=[];
    for(const line of lines){
      let row="";
      for(const word of line.trim().split(/\s+/)){
        const candidate=row?row+" "+word:word;
        if(font.widthOfTextAtSize(candidate,size)>width){
          if(!row || font.widthOfTextAtSize(word,size)>width) return null;
          rows.push(row); row=word;
        } else row=candidate;
      }
      rows.push(row);
    }
    return rows.length*size*1.42<=674 ? rows : null;
  };
  for(const size of [12,11.5,11,10.5,10]){
    const rows=layout(size);
    if(!rows) continue;
    const page=doc.addPage([612,792]);
    rows.forEach((line,i)=>{if(line) page.drawText(line,{x:60,y:722-i*size*1.42,size,font,color:rgb(.1,.13,.18)});});
    doc.setTitle("Cover Letter");
    return Buffer.from(await doc.save()).toString("base64");
  }
  throw Error("Shorten the letter or long lines to fit one PDF page.");
}
