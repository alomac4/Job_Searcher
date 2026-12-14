import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PDFFont } from "pdf-lib";
import { extractText } from "./resume.ts";
import { prepare, keywords, type Project } from "./tailor.ts";

// These two pdfTeX templates use relative Td operators inside a single text
// object. Move intact project blocks by resetting just their initial matrix.
const movement = /(-?[\d.]+) (-?[\d.]+) Td/g;
function vertical(text: string) {
  return [...text.matchAll(movement)].reduce((sum,m)=>sum+Number(m[2]),0);
}
const matrix = (x:number,y:number) => "1 0 0 1 "+x+" "+y.toFixed(3)+" Tm";
const invalid = "Use the original single-page Jake’s Resume PDF exported from LaTeX, or load the .tex source.";

export async function preparePdf(pdf:string, projects:Project[], posting:string) {
  const bytes=Buffer.from(pdf,"base64");
  const original=await extractText("original.pdf",bytes);
  const doc=await PDFDocument.load(bytes);
  const page=doc.getPage(0);
  const stream=page.node.Contents();
  if(doc.getPageCount()!==1 || !(stream instanceof PDFRawStream)) throw Error(invalid);
  const raw=Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
  const start=raw.indexOf("(Pr)22(ojects)");
  const heading=raw.indexOf("(Technical)-378(Skills)",start);
  const end=raw.lastIndexOf("\n/",heading)+1;
  const first=raw.indexOf("BT\n",start)+3;
  const area=raw.slice(first,end);
  const blocks=area.split(/(?=^\/F\d+ 9\.9626 Tf (?:46\.8 |-24 )[-\d.]+ Td \[.*?\]TJ\/F\d+ 9\.9626 Tf .*?\(j\)\]TJ)/m);
  const evidence=original.split(/\nProjects\n/)[1]?.split(/\nTechnical Skills\n/)[0]?.trim().split(/\n(?=[^\n•]+\s\|\s)/) ?? [];
  if(start<0 || heading<0 || first<3 || blocks.length!==evidence.length || blocks.length<1 ||
    blocks.some(b=>!b.startsWith("/F")||!b.includes("(j)]TJ"))) throw Error(invalid);
  const skillRows=original.split("\nTechnical Skills\n")[1]?.trim().split("\n") ?? [];
  const mock=["\\section{Projects}",...evidence.map(s=>"\\resumeProjectHeading "+s+"\\resumeItemListEnd"),
    "\\section{Technical Skills}","\\textbf{Skills}{: "+skillRows.join(", ")+"}","\\end{document}"].join("\n");
  const selector=prepare(mock,projects,posting);
  const wanted=keywords(posting);
  const matched=(s:string)=>[...keywords(s)].filter(k=>wanted.has(k));
  async function render(order:number[]) {
    const selection=selector.render(order);
    const heights=blocks.map(b=>vertical(b.replace(/-?[\d.]+ -?[\d.]+ Td/,"")));
    let y=Number(blocks[0]!.match(/46\.8 ([\d.]+) Td/)?.[1]);
    const headingY=vertical(area)+vertical(raw.slice(end,heading));
    const spare=heights.filter((_,i)=>!selection.indexes.includes(i)).sort((a,b)=>a-b);
    const replacements=selection.indexes.filter(i=>i>=blocks.length);
    const fonts:{font:PDFFont;name:PDFName}[]=[];
    if(replacements.length) {
      doc.registerFontkit(fontkit);
      const dir=process.env.PDFJS_PATH ? join(dirname(fileURLToPath(process.env.PDFJS_PATH)),"../../server/data") :
        join(import.meta.dirname,"../data");
      for(const style of ["regular","bold","italic"]){
        const font=await doc.embedFont(await readFile(join(dir,"lmroman10-"+style+".otf")));
        const name=page.node.newFontDictionary(font.name,font.ref);
        fonts.push({font,name});
      }
    }
    const size=9.9626;
    const print=(value:string,x:number,baseline:number,style=0)=>{
      const face=fonts[style]!;
      if(face.font.widthOfTextAtSize(value,size)>576-x)throw Error("Shorten the project name, skills or bullet to fit the original margins.");
      return matrix(x,baseline)+" "+face.name+" "+size+" Tf "+face.font.encodeText(value)+" Tj\n";
    };
    let body="";
    let reclaimed = 0;
    for(const id of selection.indexes){
      if(id<blocks.length){
        body+=blocks[id]!.replace(/-?[\d.]+ -?[\d.]+ Td/,matrix(46.8,y));
        y+=heights[id]!;
      }else{
        const p=projects[id-blocks.length]!;
        const depth=spare.shift()!;
        body+=print(p.name,46.8,y,1);
        if(p.skills) {
          const divider=50+fonts[1]!.font.widthOfTextAtSize(p.name,size);
          body+=print("|",divider,y)+print(p.skills,divider+6,y,2);
        }
        let line=y-13.965;
        for(const bullet of p.bullets){
          body+=print("•",61.5,line);
          let row="";
          for(const word of bullet.trim().split(/\s+/)){
            const next=(row+" "+word).trim();
            if(fonts[0]!.font.widthOfTextAtSize(next,size)>504 && row){
              body+=print(row,70.8,line);
              line-=11.955;
              row=word;
            }else row=next;
          }
          if(line<y+depth-0.5) throw Error("Shorten the GitHub bullets to fit the original project slot.");
          body+=print(row,70.8,line);
          line-=13.965;
        }
        const lastLine = line + 13.965;
        reclaimed += Math.max(0,lastLine-(y+depth));
        y=lastLine;
      }
      y-=20.008;
    }
    let row=0;
    const tail=raw.slice(end).replace(/-?[\d.]+ -?[\d.]+ Td/,matrix(36,headingY))
      .replace(/\[\(:\)(-\d+)(.*?)\]TJ/g,(all,space:string,content:string)=>{
        const labels=skillRows[row++]?.split(/:\s*/).slice(1).join(":").split(/,\s+/) ?? [];
        const tokens=content.split(/,\)-3(?:33|34)\(/);
        if(tokens.length!==labels.length || tokens.length<2)return all;
        const values=tokens.map((token,i)=>({token:token.replace(i===0?/^\(/:/$^/,"").replace(i===tokens.length-1?/\)$/:/$^/,""),score:matched(labels[i]!).length}));
        return "[(:)"+space+"("+values.sort((a,b)=>b.score-a.score).map(v=>v.token).join(",)-333(")+")]TJ";
      });
    const shift = reclaimed > 0 ? "ET\nq\n1 0 0 1 0 "+reclaimed.toFixed(3)+" cm\nBT\n" : "";
    const output=Buffer.from(raw.slice(0,first)+body+shift+tail+(shift?"\nQ\n":""),"latin1");
    const ref=doc.context.getObjectRef(stream!);
    if(!ref) throw Error(invalid);
    doc.context.assign(ref,doc.context.flateStream(output));
    const result=await doc.save();
    const extracted=await extractText("result.pdf",Buffer.from(result));
    if(extracted.split("\nProjects\n")[0]!==original.split("\nProjects\n")[0] || !extracted.includes("Technical Skills")) throw Error(invalid);
    const after=matched(extracted);
    return {...selection, result:extracted, pdf:Buffer.from(result).toString("base64"),before:matched(original),after,missing:[...wanted].filter(k=>!after.includes(k))};
  }
  return {evidence:selector.evidence,render};
}
