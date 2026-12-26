// Hooty：0.0.x 的索引和上游的格式版本号都是 2，中文的分隔写法却不同（我们用零宽空格）。只看版本号分不出来，
// 直接用会搜不准旧消息。打开时把旧写法就地换成上游的，不重建：归档的会话不会再打开，重建了就搜不到。
// 换完和上游的格式完全一样，用 `application_id` 记下已经换过，以后上游再改格式照常升级。

import type { DatabaseSync } from "node:sqlite";
import { splitCjk, TOKEN_BREAK } from "./message-query.ts";

/** 换过的记号（“HOOT”）。上游不用 `application_id`，一直是 0。 */
const CONVERTED = 0x484f4f54;

const CJK = "[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー]";
/** 旧写法加进去的零宽空格；别处的是原文自带的，不动。 */
const OLD_BREAK = new RegExp(`(?<=${CJK})\\u200b(?=[\\p{L}\\p{N}])|(?<=[\\p{L}\\p{N}])\\u200b(?=${CJK})`, "gu");

/** 旧写法换成上游的；已经是上游写法的原样返回。 */
export function fromHootyText(text: string): string {
	return text.includes(TOKEN_BREAK) ? text : splitCjk(text.replace(OLD_BREAK, ""));
}

/** 把 `db`（格式 2）里旧写法的消息换掉，只做一次。放在一个事务里，中途断了下次从头来。 */
export function convertHootyText(db: DatabaseSync): void {
	const converted = () => db.prepare("PRAGMA application_id").get()?.application_id === CONVERTED;
	if (converted()) return;
	// 这一列是 STRICT 的非空 TEXT。
	db.function("from_hooty", { deterministic: true }, (text) => fromHootyText(text as string));
	db.exec("BEGIN IMMEDIATE");
	try {
		// 等锁的时候，别的连接可能已经换好了。
		if (!converted())
			db.exec(`
				CREATE TRIGGER messages_from_hooty AFTER UPDATE ON messages BEGIN
					INSERT INTO message_search (message_search, rowid, text) VALUES ('delete', old.rowid, old.text);
					INSERT INTO message_search (rowid, text) VALUES (new.rowid, new.text);
				END;
				UPDATE messages SET text = from_hooty(text) WHERE from_hooty(text) <> text;
				DROP TRIGGER messages_from_hooty;
				PRAGMA application_id = ${CONVERTED};
			`);
		db.exec("COMMIT");
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}
