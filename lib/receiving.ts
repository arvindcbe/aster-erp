import type {Payment} from './model';
export function phoneNumber(value:unknown){
 const digits=String(value??'').replace(/[\s()-]/g,'');
 if(!/^\+[1-9]\d{7,14}$/.test(digits)) throw Error('Enter the mobile number with its country code, for example +91 followed by ten digits.');
 return digits;
}
export function payment(value:Partial<Payment>,stage:Payment['stage'],staff:string):Payment {
 if(!Number.isFinite(value.amount)||Number(value.amount)<=0||!['Cash','UPI'].includes(String(value.method)))throw Error('Enter a positive payment and choose Cash or UPI.');
 return {amount:Number(value.amount),method:value.method!,reference:value.method==='UPI'?String(value.reference||'').slice(0,120):undefined,stage,staff,at:new Date().toISOString()};
}
