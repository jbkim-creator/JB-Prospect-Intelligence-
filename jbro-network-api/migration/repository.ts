// Staging only. Call exclusively from authenticated server-side routes.
// Transaction adapter must use parameter binding and rollback on exceptions.
import type {Application} from "./intake_handler.ts";
type Row=Record<string,unknown>;
export interface Tx { query(sql:string,params:unknown[]):Promise<Row[]> }
export interface Database { transaction<T>(fn:(tx:Tx)=>Promise<T>):Promise<T> }
const statuses=new Set(["pending","reviewing","approved","rejected"]);
const categories=new Set(["buy_requirement","stock_offer","industrial_asset","project_opportunity","service_capability"]);
export function repository(db:Database){
 const event=(tx:Tx,type:string,id:string,action:string)=>tx.query("insert into jbro_network.activity_events(entity_type,entity_id,action) values ($1,$2,$3)",[type,id,action]);
 return {
 submit:(a:Application)=>db.transaction(async tx=>{
 const [row]=await tx.query("insert into jbro_network.partner_applications(organization,email,country,role,summary) values ($1,$2,$3,$4,$5) returning id::text",[a.organization,a.email,a.country,a.role,a.summary]);
 const id=String(row.id);await event(tx,"partner_application",id,"created");return "JBRO-P-"+id.padStart(6,"0");
 }),
 // Caller MUST verify admin identity before invoking.
 review:(id:string,status:string)=>db.transaction(async tx=>{
 if(!/^\d+$/.test(id)||!statuses.has(status))throw Error("invalid_fields");
 const rows=await tx.query("update jbro_network.partner_applications set status=$2,reviewed_at=now() where id=$1 returning id::text",[id,status]);
 if(!rows.length)return false;
 if(status!=="approved")await tx.query("update jbro_network.partner_access set revoked_at=now() where application_id=$1 and revoked_at is null",[id]);
 await event(tx,"partner_application",id,status);return true;
 }),
 // tokenHash must be derived server-side from the presented bearer token.
 opportunity:(tokenHash:string,a:{category:string;title:string;summary:string;country:string})=>db.transaction(async tx=>{
 if(!/^[a-f0-9]{64}$/.test(tokenHash)||!categories.has(a.category)||!a.title.trim()||a.title.length>160||!a.summary.trim()||a.summary.length>1800||a.country.length>80)throw Error("invalid_fields");
 const [owner]=await tx.query("select a.id::text from jbro_network.partner_applications a join jbro_network.partner_access p on p.application_id=a.id where p.token_sha256=$1 and p.revoked_at is null and a.status='approved' for update of a,p",[tokenHash]);
 if(!owner)throw Error("unauthorized");
 const id=String(owner.id);
 const [count]=await tx.query("select count(*)::int as n from jbro_network.partner_opportunities where application_id=$1 and created_at>=now()-interval '24 hours'",[id]);
 if(Number(count.n)>=10)throw Error("rate_limited");
 const [row]=await tx.query("insert into jbro_network.partner_opportunities(application_id,category,title,summary,country) values ($1,$2,$3,$4,$5) returning id::text",[id,a.category,a.title,a.summary,a.country]);
 await event(tx,"partner_opportunity",String(row.id),"submitted");return String(row.id);
 })
 };
}
