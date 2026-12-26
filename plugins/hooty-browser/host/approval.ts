import type { ReviewInfo } from "../contract.ts";

export class ApprovalNeeded extends Error {
	readonly review: ReviewInfo;
	constructor(review: ReviewInfo) {
		super("browser: approval required");
		this.review = review;
	}
}

// Only a button on the same site is eligible for a one-shot click. Compare the exact node, form, destination,
// label and field contents again *inside* the isolated world. Form values are never returned to the host.
// Other final actions (money, deletion, credentials, keyboard submission, unknown targets) remain manual.
export function guardExpression(
	request: string,
	sensitive: string,
	ref?: string,
	key?: string,
	click = false,
): string {
	return `(() => {
  const el=${ref === undefined ? "document.activeElement" : `globalThis.__hooty?.refs.get(${JSON.stringify(ref)})`};
  if(!el?.isConnected || el.matches('${sensitive},input[type="hidden" i]')) return 'true';
  const target=el.closest('button,a,input[type="submit"],input[type="image"],input[type="button"],[role="button"],[role="link"]');
  const enter=${key === "Enter" || key === "\r" || key === "\n"} && (el.form || el.isContentEditable || el.matches('input,textarea,iframe,[role="textbox"]'));
  if(!target && !enter)return 'false';
  const title=()=>[target?.innerText,target?.getAttribute('aria-label'),target?.value,target?.title,target?.getAttribute('alt')].filter(Boolean).join(' ').replace(/\\s+/g,' ').trim();
  const label=title();
  const risky=/\\b(pay|payment|purchase|buy|delete|remove|erase|transfer|authorize|grant|revoke|publish|sign[ -]?in|log[ -]?in|sign[ -]?up|checkout|place order|subscribe|withdraw|donate|reset password|verify)\\b|支付|付款|结账|结算|扣款|汇款|充值|删除|移除|清空|注销|购买|转账|发布|登录|注册|授权|下单|订阅|提现|验证/i;
  const irreversible=risky.test([label,target?.name,target?.id,target?.getAttribute('href'),target?.form?.action,target?.getAttribute('formaction')].join(' '));
  const submit=(target?.form && (target.type==='submit' || target.type==='image')) || /\\b(send|submit|confirm|save|post|upload|apply changes|accept|continue)\\b|发送|提交|确认|保存|上传|同意|继续/i.test(label);
  if(!enter && !irreversible && !submit)return 'false';
  const manual=()=>JSON.stringify({manual:true,label:label.slice(0,100)});
  if(!${click} || enter || irreversible || !label || label.length>100 || !target || target!==el || !target.matches('button,input[type="submit"],input[type="button"]') || target.disabled || document.querySelector('${sensitive}'))return manual();
  const form=target.form;
  const endpoint=()=>target.hasAttribute('formaction')?target.formAction:form?.action;
  const context=()=>target.getAttribute('formtarget') ?? form?.getAttribute('target') ?? document.querySelector('base[target]')?.getAttribute('target');
  if(context() && context().toLowerCase()!=='_self')return manual();
  if(risky.test(location.pathname))return manual();
  if(endpoint()){
   const destination=new URL(endpoint(),location.href);
   if(!/^https?:$/.test(destination.protocol) || destination.origin!==location.origin || destination.username || destination.password)return manual();
  }
  if(form && form.elements.length>100)return manual();
  const signature=()=>JSON.stringify([location.href,title(),target.outerHTML,endpoint(),context(),form?.method,form?.enctype,form?Array.from(form.elements,field=>[field.name,field.type,field.value,field.checked,field.disabled,field.multiple?Array.from(field.selectedOptions||[],opt=>opt.value):null]):null]);
  const snapshot=signature();
  if(snapshot.length>65536)return manual();
  target.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
  const request=${JSON.stringify(request)};
  const pending={request,run(){
   if(!target.isConnected || target.form!==form || target.disabled || document.querySelector('${sensitive}') || signature()!==snapshot)return false;
   const r=target.getBoundingClientRect();
   if(r.width<=0 || r.height<=0 || !target.checkVisibility({opacityProperty:true,visibilityProperty:true}) || !target.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)))return false;
   target.click();return true;
  }};
  globalThis.__hootyApproval=pending;
  setTimeout(()=>{if(globalThis.__hootyApproval===pending)delete globalThis.__hootyApproval},90000);
  return JSON.stringify({manual:false,label});
 })()`;
}

export function decisionExpression(request: string, approve: boolean) {
	return `(() => {
  const pending=globalThis.__hootyApproval;
  if(!pending || pending.request!==${JSON.stringify(request)})return 'false';
  delete globalThis.__hootyApproval;
  return JSON.stringify(${approve} && pending.run());
 })()`;
}
