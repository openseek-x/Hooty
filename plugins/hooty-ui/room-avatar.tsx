// 发言和点名候选使用同一个头像。缩写只作装饰，名字和身份仍来自群内名单。
import { BotFace } from "./bot-face.tsx";
import type { PublicBot } from "./bots.ts";
import s from "./room.module.css";
import type { Participant } from "./room.ts";

const tones = ["sky", "mint", "honey", "stone"];

export function RoomAvatar({ speaker }: { speaker: Participant | PublicBot }) {
	if ("bot" in speaker) return <BotFace profile={speaker} />;
	const name = speaker.name.trim();
	const tone = tones[speaker.person.charCodeAt(speaker.person.length - 1) % tones.length];
	return (
		<span className={s.initial} data-tone={tone} aria-hidden="true">
			{name.match(/\p{Script=Han}$/u)?.[0] ?? Array.from(name)[0]}
		</span>
	);
}
