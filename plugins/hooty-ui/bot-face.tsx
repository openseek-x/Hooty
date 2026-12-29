// 侧栏、头像编辑和试聊共用同一套表情，底色和线条随主题变化。
import { IconButton } from "@earendil-works/elanor-react";
import { EditIcon, Popover, useMessages, usePopup } from "@earendil-works/pi-roam/v1/web";
import s from "./bot.module.css";
import { faces, MAIN, moods, type Profile, type PublicBot, shapes } from "./bots.ts";
import { messages } from "./messages.ts";

const outline = {
	bean: "M24 2C37 2 46 13 46 27C46 40 38 45 24 45C10 45 2 40 2 27C2 13 11 2 24 2Z",
	flower:
		"M15 7C18 -1 30 -1 33 7C41 4 48 12 43 19C51 24 47 35 40 35C41 44 31 49 24 43C17 49 7 44 8 35C0 35 -3 24 5 19C0 12 7 4 15 7Z",
	square: "M17 3H31Q45 3 45 17V31Q45 45 31 45H17Q3 45 3 31V17Q3 3 17 3Z",
	cloud: "M11 43C-1 40 -2 25 7 20C6 11 14 5 20 8C26 -2 42 6 40 19C52 25 48 43 35 43Z",
};

export function BotFace({ profile }: { profile: PublicBot | Profile }) {
	if ("bot" in profile && profile.bot === MAIN) return <span className={s.owl} aria-hidden="true" />;
	const { mood } = profile;
	return (
		<svg className={s.face} aria-hidden="true" viewBox="0 0 48 48" data-tint={profile.color}>
			<path d={outline[profile.shape]} fill="currentColor" />
			<g fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="2.5" className={s.eyes}>
				{mood === "happy" ? (
					<path d="M13 24Q16 17 19 24M29 24Q32 17 35 24" />
				) : (
					<>
						<path strokeWidth="4" d="M16 20v5" />
						{mood === "wink" ? <path d="M29 24Q32 19 35 24" /> : <path strokeWidth="4" d="M32 20v5" />}
					</>
				)}
				<path d={mood === "focus" ? "M22 30H26" : "M20 28Q24 34 28 28"} />
				<ellipse cx="11.5" cy="29.5" rx="3" ry="1.8" fill="currentColor" stroke="none" opacity=".17" />
				<ellipse cx="36.5" cy="29.5" rx="3" ry="1.8" fill="currentColor" stroke="none" opacity=".17" />
			</g>
		</svg>
	);
}

export function FacePicker({ profile, change }: { profile: Profile; change: (patch: Partial<Profile>) => void }) {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const choices = { shape: shapes, mood: moods, color: faces };
	return (
		<Popover.Root popup={popup}>
			<Popover.Trigger render={<button type="button" className={s.portrait} aria-label={t("botAvatar")} />}>
				<BotFace profile={profile} />
				<span>
					<EditIcon />
				</span>
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Positioner align="start" sideOffset={6}>
					<Popover.Popup className={s.palette}>
						{(["shape", "mood", "color"] as const).map((key) => (
							<div className={s.line} key={key}>
								{choices[key].map((value) => (
									<IconButton
										key={value}
										type="button"
										aria-label={t(value === "cloud" ? "cloudFace" : value)}
										title={t(value === "cloud" ? "cloudFace" : value)}
										aria-pressed={profile[key] === value}
										onClick={() => change({ [key]: value })}
									>
										<BotFace profile={{ ...profile, [key]: value }} />
									</IconButton>
								))}
							</div>
						))}
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
