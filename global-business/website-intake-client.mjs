// Reuse existing website-intake endpoint; never use a server/service credential here.
export const choices = {
 SELL: ['k-beauty-supply','special-transaction'],
 BUY: ['k-beauty-buying','industrial-equipment','industrial-parts-mro','semiconductor-storage','special-transaction'],
 PARTNER: ['distribution-partnership','special-transaction'],
 LIQUIDATE: ['asset-inventory-sale']
};
export function makePayload(input,requestKey) {
 if(!choices[input.type]?.includes(input.category)) throw Error('Select a valid category');
 const kind=input.type==='LIQUIDATE'?'asset-sale':'rfq';
 const read=(key,max)=>{const s=String(input[key]??'').trim();if(!s||s.length>max||s.includes('\0'))throw Error('Check '+key);return s};
 if(input.consent!==true || (kind==='asset-sale'&&input.authorized!==true))throw Error('Consent or selling authority required');
 const neededBy=read('neededBy',10);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(neededBy)||!Number.isFinite(Date.parse(neededBy))||new Date(neededBy).toISOString().slice(0,10)!==neededBy)throw Error('Check date');
 const email=read('email',200).toLowerCase();
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw Error('Check email');
 const notes='Global Business Desk / '+input.type+' / '+String(input.notes??'').trim();
 if(notes.length>500||notes.includes('\0'))throw Error('Notes too long');
 return {requestKey,kind,category:input.category,language:'en',originPage:'direct',channel:'direct',company:read('company',120),contact:read('contact',100),email,item:read('item',180),quantity:read('quantity',40),location:read('location',100),neededBy,condition:read('condition',100),notes,consent:true,website:String(input.website??''),...(kind==='asset-sale'?{authorized:true}:{})};
}
export async function submit(payload,{url,anonJwt,fetchImpl=fetch}) {
 const r=await fetchImpl(url,{method:'POST',headers:{'Content-Type':'application/json',apikey:anonJwt,Authorization:'Bearer '+anonJwt},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000)});
 if(!r.ok)throw Error(r.status===409?'Request conflict. Start a new request.':r.status===429?'Request limit reached. Try again later.':'Submission unavailable. Retry without changing your request.');
 const j=await r.json();
 if(!/^JB-[0-9A-F]{16}$/.test(j.receipt))throw Error('Invalid receipt; submission not confirmed');
 try{if(globalThis.jbroNotify)globalThis.jbroNotify(j.receipt,'global-business')}catch(e){}
 return j.receipt;
}
