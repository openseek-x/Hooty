// Local viewer only. Neither these commands nor their replies are part of the agent or remote viewer API.
import { SENSITIVE } from "./page-script.ts";
export type PageStamp = {
	epoch: number;
	documentRev: number;
	width: number;
	height: number;
};
export type PageReply = {
	id: number;
	type: "menu" | "pdf";
	link?: string;
	text?: string;
	pdf?: string;
	failed?: boolean;
};

export function menuExpression(x: number, y: number) {
	if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y))
		throw Error("invalid pointer");
	return `(()=>{
 const hit=document.elementFromPoint(${x},${y});
 const link=hit?.closest('a[href]')?.href;
 const focus=document.activeElement;
 let text='';
 if(focus instanceof HTMLInputElement||focus instanceof HTMLTextAreaElement){
 if(!focus.matches('${SENSITIVE}') && focus.selectionStart!=null && focus.selectionEnd!=null && focus.selectionEnd-focus.selectionStart<=65536)text=focus.value.slice(focus.selectionStart,focus.selectionEnd);
 }else if(!focus?.closest('[contenteditable]'))text=String(getSelection()||'').slice(0,65536);
 return JSON.stringify({link:typeof link==='string'&&link.length<=4096?link:undefined,text});
 })()`;
}

// Never deliver a partial document. Limit memory even for very large print layouts.
export async function readPdf(
	read: () => Promise<{ data: string; base64Encoded?: boolean; eof?: boolean }>,
	valid: () => boolean,
) {
	const parts: Buffer[] = [];
	let size = 0;
	while (valid()) {
		const { data, base64Encoded, eof } = await read();
		if (!valid() || !base64Encoded || (!data && !eof)) break;
		const bytes = Buffer.from(data, "base64");
		size += bytes.length;
		if (size > 12 * 1024 * 1024) break;
		parts.push(bytes);
		if (eof) {
			const pdf = Buffer.concat(parts);
			if (pdf.subarray(0, 5).toString() === "%PDF-")
				return pdf.toString("base64");
			break;
		}
	}
	throw Error("print unavailable");
}
