// Only these fixed calls run in the tab's isolated world. The canvas has no DOM parent and contains *only*
// the host's verified frames. No display, microphone, camera, page bridge or external signaling service.
export type SenderOp =
	| {
			kind: "offer";
			key: string;
			width: number;
			height: number;
			audio: boolean;
	  }
	| { kind: "answer"; key: string; sdp: string }
	| { kind: "draw"; key: string; jpeg: string }
	| { kind: "keep" | "stop"; key: string };

export function senderExpression(op: Exclude<SenderOp, { kind: "draw" }>) {
	const key = JSON.stringify(op.key);
	const start = `(async()=>{const peers=globalThis.__hootyLocalMedia??=new Map();const key=${key};const peer=peers.get(key);`;
	const end = "})()";
	switch (op.kind) {
		case "offer":
			return (
				start +
				`if(peer||peers.size>=2)return;
 const pc=new RTCPeerConnection({iceServers:[],bundlePolicy:'max-bundle'});
 const canvas=document.createElement('canvas');canvas.width=${op.width};canvas.height=${op.height};
 const ctx=canvas.getContext('2d',{alpha:false});
 let timer,track,sound,element;
 const close=()=>{clearTimeout(timer);pc.close();track?.stop();sound?.stop();element?.removeEventListener('volumechange',changed);element?.removeEventListener('encrypted',close);element?.removeEventListener('emptied',close);peers.delete(key);removeEventListener('pagehide',close);};
 const changed=()=>{if(element?.muted||!element?.volume)close();};
 const renew=()=>{clearTimeout(timer);timer=setTimeout(close,8000);};
 try{
 track=canvas.captureStream(0).getVideoTracks()[0];track.contentHint='detail';
 const ceiling=Math.min(8000000,Math.max(4000000,canvas.width*canvas.height*4));
 const video=pc.addTransceiver(track,{direction:'sendonly',sendEncodings:[{maxFramerate:24,maxBitrate:ceiling}]});
 // Text should not trade resolution for motion. Unsupported senders still use the normal JPEG fallback.
 try{const p=video.sender.getParameters();p.degradationPreference='maintain-resolution';await video.sender.setParameters(p);}catch{}
 if(${op.audio}){
 element=[...document.querySelectorAll('audio,video')].find(e=>e.readyState>=2&&!e.muted&&e.volume>0&&!e.paused&&!e.ended&&!e.mediaKeys&&!e.srcObject&&e.currentSrc&&new URL(e.currentSrc).origin===location.origin);
 if(element&&typeof element.captureStream==='function'){
 try{
 const captured=element.captureStream();
 for(const t of captured.getVideoTracks())t.stop();
 [sound]=captured.getAudioTracks();
 if(sound){pc.addTransceiver(sound,{direction:'sendonly'});sound.onended=close;
 element.addEventListener('volumechange',changed);element.addEventListener('encrypted',close);element.addEventListener('emptied',close);}
 }catch{sound?.stop();sound=undefined;}
 }
 }
 pc.onconnectionstatechange=()=>{if(['failed','disconnected'].includes(pc.connectionState))close();if(pc.connectionState==='connected'){
 for(const delay of [60,250,700])setTimeout(()=>{if(peers.has(key)&&peers.get(key).drawn){ctx.drawImage(canvas,0,0);track.requestFrame();}},delay);
 }};
 addEventListener('pagehide',close,{once:true});
 const draw=async jpeg=>{
 const bytes=Uint8Array.fromBase64?Uint8Array.fromBase64(jpeg):Uint8Array.from(atob(jpeg),c=>c.charCodeAt(0));
 const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}));
 try{
 const peer=peers.get(key);
 if(!peer||bitmap.width!==canvas.width||bitmap.height!==canvas.height)return false;
 ctx.drawImage(bitmap,0,0);peer.drawn=true;track.requestFrame();return true;
 }finally{bitmap.close();}
 };
 peers.set(key,{pc,draw,close,renew,sound});renew();
 await pc.setLocalDescription(await pc.createOffer());
 if(pc.iceGatheringState!=='complete')await new Promise(resolve=>{
 const done=()=>{clearTimeout(limit);pc.onicegatheringstatechange=null;resolve();};
 const limit=setTimeout(done,1400);pc.onicegatheringstatechange=()=>{if(pc.iceGatheringState==='complete')done();};
 });
 if(!peers.has(key))return;
 return JSON.stringify({sdp:pc.localDescription.sdp,audio:!!sound});
 }catch{close();return;}` +
				end
			);
		case "answer":
			return (
				start +
				`if(!peer)return;await peer.pc.setRemoteDescription({type:'answer',sdp:${JSON.stringify(op.sdp)}});return 'true';` +
				end
			);
		case "keep":
			return (
				start +
				`if(!peer||peer.pc.connectionState==='failed'||peer.sound?.readyState==='ended')return;peer.renew();return 'true';` +
				end
			);
		case "stop":
			return `${start}peer?.close();return 'true';${end}`;
	}
}
