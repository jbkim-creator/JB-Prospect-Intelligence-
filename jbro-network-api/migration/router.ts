// Staging router: no deployment until database privileges and rate limiter are verified.
import {handler} from "./intake_handler.ts";
import {repository,type Database} from "./repository.ts";
import {accessManager,authorizedAdmin,tokenHash} from "./access.ts";
export function router(db:Database,origin:string,secret:string,allow:(req:Request)=>Promise<boolean>){
 const repo=repository(db),access=accessManager(db),intake=handler({submit:repo.submit,allow},origin);
 return async(req:Request)=>{
 const path=new URL(req.url).pathname.replace(/^\/functions\/v1\/jbro-network/,"");
 if(path==="/api/partner-applications")return intake(req);
 const headers={"Content-Type":"application/json","Cache-Control":"no-store","Vary":"Origin","Access-Control-Allow-Origin":origin,"Access-Control-Allow-Methods":"GET, POST, PATCH, OPTIONS","Access-Control-Allow-Headers":"authorization, content-type, apikey"};
 const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers});
 if(req.headers.get("Origin")!==origin)return reply({error:"origin_not_allowed"},403);
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 try{
 if(!await allow(req))return reply({error:"rate_limited"},429);
 const admin=path.startsWith("/api/admin/");
 if(admin&&!await authorizedAdmin(req,secret))return reply({error:"unauthorized"},401);
 const m=path.match(/^\/api\/admin\/applications\/(\d+)(?:\/(issue-access|revoke-access))?$/);
 if(m&&req.method==="POST"&&m[2]==="issue-access")return reply({token:await access.issue(req,secret,m[1])});
 if(m&&req.method==="POST"&&m[2]==="revoke-access")return reply({revoked:await access.revoke(req,secret,m[1])});
 if((m&&!m[2]&&req.method==="PATCH")||(path==="/api/partner/opportunities"&&req.method==="POST")){
 if(!req.headers.get("Content-Type")?.startsWith("application/json"))return reply({error:"json_required"},415);
 const reader=req.body?.getReader();if(!reader)return reply({error:"invalid_payload"},400);
 let size=0,body="";const decoder=new TextDecoder();
 while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>8192){await reader.cancel();return reply({error:"payload_too_large"},413)}body+=decoder.decode(value,{stream:true})}
 body+=decoder.decode();let d;try{d=JSON.parse(body)}catch{return reply({error:"invalid_payload"},400)}
 if(!d||typeof d!=="object"||Array.isArray(d))return reply({error:"invalid_payload"},400);
 if(m)return await repo.review(m[1],d.status)?reply({status:d.status}):reply({error:"not_found"},404);
 const token=req.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
 if(!token)return reply({error:"unauthorized"},401);
 for(const k of ["category","title","summary","country"])if(typeof d[k]!=="string")return reply({error:"invalid_fields"},400);
 return reply({id:await repo.opportunity(await tokenHash(token),d)},201);
 }
 return reply({error:"not_found"},404);
 }catch(e){const code=e instanceof Error?e.message:"";const statuses:Record<string,number>={unauthorized:401,invalid_fields:400,invalid_id:400,not_approved:409,rate_limited:429};return Object.hasOwn(statuses,code)?reply({error:code},statuses[code]):reply({error:"temporarily_unavailable"},503)}
 };
}
