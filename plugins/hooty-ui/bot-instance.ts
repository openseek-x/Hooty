// 只有桌面启动的个人实例与绑定的机主同时匹配，才允许使用个人 Bot 库。
import { type Ctx, forbidden, type PersonId, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { messages } from "./messages.ts";

export async function personalInstance(ctx: Ctx<PiRoamPrincipal>, person: PersonId) {
	return (
		process.env.HOOTY_INSTANCE_PURPOSE === "personal" && (await (await ctx.get(Things, {})).owner({}, ctx)) === person
	);
}

export async function requirePersonal(ctx: Ctx<PiRoamPrincipal>, person: PersonId) {
	if (!(await personalInstance(ctx, person)))
		throw forbidden("hooty: personal bots require the personal instance's machine owner", {
			message: messages.message("botPersonalDevice"),
		});
}
