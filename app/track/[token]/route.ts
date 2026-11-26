import {env} from 'cloudflare:workers';
import {trackingPage} from '../../../messaging/tracking.mjs';
export const dynamic='force-dynamic';
export async function GET(_:Request,context:{params:Promise<{token:string}>}){
 return trackingPage((await context.params).token,env.DB!);
}
