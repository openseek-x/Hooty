import { SENSITIVE } from "./page-script.ts";

// Never use innerHTML or form values for a quote. For a region return only glyphs that are on screen
// and hit-test to their text's element. Geometry and pixels must come from the same stable layout.
export function referenceExpression(region: boolean) {
	return `(()=>{
 const body=document.body;if(!body||document.designMode==='on')return;
 const region=${region};
 const masks=[],glyphs=[];
 const rect=r=>({x:Math.floor(r.left),y:Math.floor(r.top),width:Math.ceil(r.width),height:Math.ceil(r.height)});
 if(document.querySelectorAll('input,iframe,video,embed,object,textarea,select,[contenteditable]').length>1500)return;
 for(const el of document.querySelectorAll('input,iframe,video,embed,object,textarea,select,[contenteditable]')){
 if(!el.getClientRects().length)continue;
 if(el.matches('${SENSITIVE}'))return;
 if(!region)continue;
 const r=el.getBoundingClientRect();if(r.bottom>0&&r.top<innerHeight&&r.left<innerWidth&&r.right>0)masks.push(rect(r));
 }
 let text='',truncated=false,nodes=0,checks=0,budget=500000;
 const walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT),range=document.createRange();
 for(let n=walker.nextNode();n;n=walker.nextNode()){
 if(++nodes>20000||text.length>=12000||glyphs.length>=3500||checks>9000){truncated=true;break;}
 budget-=n.length;if(budget<0){truncated=true;break;}
 const el=n.parentElement;if(!el||!n.data.trim()||el.isContentEditable||el.closest('script,style,noscript,textarea,select,input,iframe,template,[hidden],[inert],[aria-hidden=true],[contenteditable]'))continue;
 if(!el.checkVisibility({opacityProperty:true,visibilityProperty:true}))continue;
 const style=getComputedStyle(el);if(style.webkitTextSecurity&&style.webkitTextSecurity!=='none'||style.fontSize==='0px'||style.color==='rgba(0, 0, 0, 0)')continue;
 range.selectNodeContents(n);const box=range.getBoundingClientRect();if(box.width<=0||box.height<=0)continue;
 if(box.right<=0||box.bottom+scrollY<=0||box.left>document.documentElement.scrollWidth||box.top+scrollY>document.documentElement.scrollHeight)continue;
 if(!region){text+=n.data.slice(0,12001).replace(/\\s+/g,' ').trim()+'\\n';continue;}
 if(box.bottom<=0||box.right<=0||box.left>=innerWidth||box.top>=innerHeight)continue;
 let pos=0;
 for(const ch of n.data){
 if(glyphs.length>=3500||++checks>9000){truncated=true;break;}
 range.setStart(n,pos);pos+=ch.length;range.setEnd(n,pos);
 const r=range.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
 if(r.width<=0||r.height<=0||x<0||y<0||x>=innerWidth||y>=innerHeight||document.elementFromPoint(x,y)!==el)continue;
 glyphs.push({ch,block:nodes,...rect(r)});
 }
 }
 return JSON.stringify({text:text.slice(0,12000).trim(),truncated:truncated||text.length>12000,glyphs,masks,scrollX,scrollY});
 })()`;
}
