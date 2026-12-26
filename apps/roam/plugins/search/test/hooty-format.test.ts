// Hooty：旧索引（格式版本号同为 2，中文用零宽空格分隔）打开时就地换成上游的写法：归档会话的消息、游标和删除记号都留着，
// 换过的不再换，别的连接和重开都看到同一份，换到一半失败就原样留着。

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { SearchDatabase } from "../database.ts";
import { fromHootyText } from "../hooty-format.ts";
import { splitCjk } from "../message-query.ts";

const GAP = "\u200b";
/** 旧版 `cjk.ts` 的写法，原样抄来。 */
const spaced = (text: string) =>
	text.replace(
		/(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])(?=[\p{L}\p{N}])|(?<=[\p{L}\p{N}])(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])/gu,
		GAP,
	);

const TEXTS = [
	"上个月的销售表",
	"先解压，缩小图片",
	"Q3数据在report.xlsx里",
	"plain English",
	"カーテンを閉める",
	"好",
];
const SESSION = ids.session("archived");
const DELETED = ids.session("deleted");
const MAIN = ids.conversation("main");

describe("旧索引换成上游的写法", () => {
	let folder: string;
	let path: string;
	beforeEach(() => {
		folder = mkdtempSync(join(tmpdir(), "hooty-search-"));
		path = join(folder, "search.sqlite");
		new SearchDatabase(path, "startup").close();
		using old = new DatabaseSync(path);
		const insert = old.prepare(
			"INSERT INTO messages (session, conversation, entry, role, messageAt, text) VALUES (?, ?, ?, 'user', 100, ?)",
		);
		for (const [at, text] of TEXTS.entries()) insert.run(SESSION, MAIN, at + 1, spaced(text));
		old.prepare("INSERT INTO cursors VALUES (?, ?, 9)").run(SESSION, MAIN);
		old.prepare("INSERT INTO deleted_sessions VALUES (?)").run(DELETED);
		old.exec("PRAGMA application_id = 0");
	});
	afterEach(() => rmSync(folder, { recursive: true, force: true }));

	const stored = () => {
		using db = new DatabaseSync(path);
		// 索引里的词和存的文字对不上就会报错。
		db.exec("INSERT INTO message_search (message_search, rank) VALUES ('integrity-check', 1)");
		return db
			.prepare("SELECT text FROM messages ORDER BY entry")
			.all()
			.map(({ text }) => text);
	};
	const found = (db: SearchDatabase, query: string) =>
		db
			.matches({ query, after: 0, before: 200, limit: 20, offset: 0 } as never)
			.map(({ entry, snippet }) => [entry, snippet]);

	for (const phase of ["startup", "running"] as const)
		it(`${phase} 时打开就换，什么都不丢，再开不重复换`, () => {
			for (let round = 0; round < 2; round++) {
				const db = new SearchDatabase(path, phase);
				try {
					assert.deepEqual(found(db, "销售表"), [[1, TEXTS[0]]]);
					assert.deepEqual(found(db, "解压"), [[2, TEXTS[1]]]);
					assert.deepEqual(found(db, "压缩"), [], "隔着标点的不算");
					assert.deepEqual(found(db, "数据在report"), [[3, TEXTS[2]]]);
					assert.equal(db.bookmark(SESSION, MAIN)?.through, 9);
					assert.equal(db.bookmark(DELETED, MAIN), null);
				} finally {
					db.close();
				}
				assert.deepEqual(stored(), TEXTS.map(splitCjk), "和上游新建的索引一模一样");
			}
		});

	it("中途失败就原样留着，下次能接着换", () => {
		{
			using old = new DatabaseSync(path);
			old.exec(
				"CREATE TRIGGER stop BEFORE UPDATE ON messages WHEN old.entry = 3 BEGIN SELECT raise(ABORT, 'stop'); END",
			);
		}
		assert.throws(() => new SearchDatabase(path, "startup"), /stop/);
		assert.deepEqual(stored(), TEXTS.map(spaced));
		{
			using old = new DatabaseSync(path);
			old.exec("DROP TRIGGER stop");
		}
		new SearchDatabase(path, "startup").close();
		assert.deepEqual(stored(), TEXTS.map(splitCjk));
	});

	it("原文自带的零宽空格和已经换好的都不动", () => {
		assert.equal(fromHootyText(`a${GAP}b`), `a${GAP}b`);
		for (const text of TEXTS) assert.equal(fromHootyText(splitCjk(text)), splitCjk(text));
	});
});
