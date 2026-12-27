// 本机开发版的固定验收任务，随构建封入签名包。模型由脚本代替，其余都是真实链路。
// 只输出步骤名和状态，不输出窗口标题或界面文字。
import { Socket } from "node:net";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	TEST_MODEL_PROVIDER,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import {
	fauxAssistantMessage,
	fauxToolCall,
} from "@earendil-works/pi-roam/v1/worker";
import "@earendil-works/pi-roam/v1/testing/register";

const task = process.argv[2];
if (process.env.HOOTY_COMPUTER_FD !== "4") {
	console.log("no_witness");
	process.exit(77);
}
delete process.env.HOOTY_COMPUTER_FD;
const socket = new Socket({ fd: 4, pauseOnCreate: true });
const slot = Symbol.for("com.hooty.app.computer.witness");
Object.defineProperty(process, slot, {
	configurable: true,
	value: () => {
		Reflect.deleteProperty(process, slot);
		return socket;
	},
});
const stamp = new Date().toISOString().replace(/\D/g, "").slice(4, 14);
const shared = `const mac=request=>tools.hooty__computer__tools__native({request});
const log=[];const done=x=>JSON.stringify([...log,x]);
const find=(screen,re)=>{const m=(screen??'').split('\\n').find(l=>re.test(l));return m?Number(m.match(/\\[(\\d+)\\]/)[1]):undefined};
const step=async(name,request)=>{const r=await mac(request);log.push(name+':'+r.status);return r};`;
const scripts = {
	check: `${shared}
const s=await tools.hooty__computer__tools__status({});log.push('status:'+s.status);
return done(s.status==='needs_grant'?'ok':'failed');`,
	textedit: `${shared}
const app='TextEdit',text='Hooty 验收购物清单\\n牛奶\\n鸡蛋\\n面包 🦉',file='Hooty 验收 ${stamp}';
let r=await step('open',{op:'open',app,reason:'新建一份购物清单并保存到桌面'});if(r.status!=='opened')return done('stopped');
r=await step('new',{op:'act',app,action:{kind:'menu',path:['文件','新建']}});
if(!r.screen)return done('no_window');
let ref=find(r.screen,/textArea.*setText/);if(ref===undefined)return done('no_editor');
r=await step('write',{op:'act',app,window:r.window,snapshot:r.snapshot,action:{kind:'setText',ref,text}});if(r.status!=='verified')return done('stopped');
r=await step('save',{op:'act',app,window:r.window,snapshot:r.snapshot,action:{kind:'key',key:'s',modifiers:['command']}});
ref=find(r.screen,/textField.*setText/);if(ref===undefined)return done('no_save_panel');
r=await step('name',{op:'act',app,window:r.window,snapshot:r.snapshot,action:{kind:'setText',ref,text:file}});if(r.status!=='verified')return done('stopped');
// 存放位置以面板显示的为准：快捷键不一定生效，没到桌面就从位置菜单里选。
const place=screen=>(screen??'').split('\\n').find(l=>/popup "(位置：|Where:)"/.test(l))??'';
const onDesktop=screen=>/= "(桌面|Desktop)"/.test(place(screen));
if(!onDesktop(r.screen)){
ref=find(place(r.screen),/click/);if(ref===undefined)return done('no_place');
r=await step('places',{op:'act',app,window:r.window,snapshot:r.snapshot,action:{kind:'click',ref}});
ref=find(r.screen,/menuItem "(桌面|Desktop)".*click/);if(ref===undefined)return done('no_desktop');
r=await step('desktop',{op:'act',app,window:r.window,snapshot:r.snapshot,action:{kind:'click',ref}});
if(!onDesktop(r.screen))return done('wrong_place');
}
ref=find(r.screen,/button "(保存|存储|Save)".*click/);if(ref===undefined)return done('no_save_button');
r=await step('confirm',{op:'act',app,window:r.window,snapshot:r.snapshot,action:{kind:'click',ref}});
if(!r.screen||/^\\s*\\[\\d+\\] sheet/m.test(r.screen))return done('still_saving');
await step('screenshot',{op:'screenshot',app,window:r.window});
return done('file:'+file);`,
	notes: `${shared}
const app='Notes',text='Hooty 验收购物清单 ${stamp}\\n牛奶\\n鸡蛋\\n面包 🦉';
let r=await step('open',{op:'open',app,reason:'新建一条购物清单备忘录'});if(r.status!=='opened')return done('stopped');
r=await step('new',{op:'act',app,action:{kind:'menu',path:['文件','新建备忘录']}});
if(!r.screen)return done('no_window');
const ref=find(r.screen,/textArea.*(type|setText)/);if(ref===undefined)return done('no_editor');
r=await step('write',{op:'act',app,window:r.window,snapshot:r.snapshot,action:{kind:'type',ref,text}});
return done(r.screen?.includes('鸡蛋')?'read_back':'not_read_back');`,
};
let code = 79;
const server = await testServer({ plugins: [TEST_MODEL_PROVIDER] }, context);
try {
	const plugin = join(import.meta.dirname, "plugins/hooty-computer");
	const h = await testHarness(server, { plugins: [plugin] }, context);
	try {
		h.respond([
			fauxAssistantMessage([fauxToolCall("codemode", { code: scripts[task] })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("done"),
		]);
		await h.ask("执行固定验收任务", context);
		const result = h.results().at(-1);
		const steps = result?.isError
			? ["script_error", result.text.slice(0, 200).replaceAll("\n", " ")]
			: JSON.parse(result?.text.trimEnd().split("\n").at(-1) ?? "[]");
		for (const step of steps) console.log(step);
		if (/^(ok$|file:|read_back$)/.test(steps.at(-1) ?? "")) code = 0;
	} finally {
		await h.close(context);
	}
} finally {
	await server.close(context);
	socket.destroy();
}
process.exit(code);
