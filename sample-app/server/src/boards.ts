import type { Employer, SourceKind } from "./types.ts";

const hosts=new Map<string,SourceKind>([
  ["boards.greenhouse.io","greenhouse"],["job-boards.greenhouse.io","greenhouse"],
  ["jobs.lever.co","lever"],["jobs.eu.lever.co","lever"],["jobs.ashbyhq.com","ashby"],
  ["jobs.smartrecruiters.com","smartrecruiters"],["careers.smartrecruiters.com","smartrecruiters"],
  ["apply.workable.com","workable"]
]);

export function boardEmployer(address:string):Employer {
  const url=new URL(address);
  const kind=hosts.get(url.hostname);
  const token=url.pathname.split("/").filter(Boolean)[0] ?? "";
  if (!kind || url.protocol!=="https:" || url.username || url.password || url.port ||
      !/^[a-z0-9][\w.-]{0,99}$/i.test(token) || token==="embed") throw Error("Unsupported board");
  return {id:kind+":"+token,name:token,tier:"A",domain:"",score:0,dfwEmployees:null,techHub:null,
    why:["Added in Settings"],sources:[{kind,token}]};
}
