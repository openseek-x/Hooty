// Keep local navigation data out of the synchronized server/worker stores. The caller supplies the owner from the
// admitted principal (or from a personal tab), never from method args.
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	type LibraryKind,
	type LibraryPage,
	LIBRARY_PAGE_SIZE as PAGE_SIZE,
} from "../contract.ts";
import { canSaveAddress } from "../saved-url.ts";

const RETENTION = 30 * 24 * 60 * 60 * 1000;
const HISTORY_LIMIT = 500;

export class BrowserLibrary {
	readonly #directory: string;
	readonly #now: () => number;
	readonly #watchers = new Map<string, Set<() => void>>();
	#db: DatabaseSync | undefined;
	#closed = false;
	#expiry: ReturnType<typeof setInterval> | undefined;
	constructor(dataDir: string, now: () => number = Date.now) {
		this.#directory = join(dataDir, "browser");
		this.#now = now;
	}
	#database() {
		if (this.#closed) throw new Error("browser: library closed");
		if (this.#db) return this.#db;
		mkdirSync(this.#directory, { recursive: true, mode: 0o700 });
		const path = join(this.#directory, "library.sqlite");
		const db = new DatabaseSync(path);
		try {
			chmodSync(path, 0o600);
			db.exec(`PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS preferences (owner TEXT PRIMARY KEY, remember INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS pages (owner TEXT NOT NULL, kind TEXT NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(owner,kind,url));
    CREATE TABLE IF NOT EXISTS environments (id TEXT PRIMARY KEY,owner TEXT NOT NULL,label TEXT NOT NULL,folded TEXT NOT NULL,UNIQUE(owner,folded));
    CREATE INDEX IF NOT EXISTS by_visit ON pages(owner,kind,at DESC);`);
			this.#expire(db);
			this.#expiry = setInterval(() => {
				try {
					this.#expire(db);
				} catch {
					/* the next read also prunes */
				}
			}, 3600000);
			this.#expiry.unref();
			this.#db = db;
			return db;
		} catch (error) {
			db.close();
			throw error;
		}
	}
	#expire(db: DatabaseSync) {
		const owners = db
			.prepare(
				"DELETE FROM pages WHERE kind='history' AND at <= ? RETURNING owner",
			)
			.all(this.#now() - RETENTION);
		for (const owner of new Set(owners.map((row) => String(row.owner))))
			this.#changed(owner, db);
	}
	watch(owner: string, change: () => void) {
		const watchers = this.#watchers.get(owner) ?? new Set();
		watchers.add(change);
		this.#watchers.set(owner, watchers);
		return () => {
			watchers.delete(change);
			if (!watchers.size) this.#watchers.delete(owner);
		};
	}
	#changed(owner: string, db = this.#database()) {
		const principal = owner.startsWith("env/")
			? db
					.prepare("SELECT owner FROM environments WHERE id=?")
					.get(owner.slice(4))?.owner
			: owner;
		for (const change of this.#watchers.get(String(principal)) ?? []) change();
	}
	environments(owner: string) {
		return this.#database()
			.prepare("SELECT id,label FROM environments WHERE owner=? ORDER BY rowid")
			.all(owner)
			.map((row) => ({ id: String(row.id), label: String(row.label) }));
	}
	requireEnvironment(owner: string, id: string) {
		const row = this.#database()
			.prepare("SELECT label FROM environments WHERE id=? AND owner=?")
			.get(id, owner);
		if (!row) throw new Error("browser: unknown environment");
		return String(row.label);
	}
	scope(owner: string, id?: string) {
		if (id === undefined) return owner;
		this.requireEnvironment(owner, id);
		return `env/${id}`;
	}
	saveEnvironment(owner: string, label: string, id?: string) {
		const name = label.normalize("NFKC").trim().replace(/ +/g, " ");
		if (!name || name.length > 32 || /[\\/\p{Cc}\p{Cf}]/u.test(name))
			throw new Error("browser: invalid environment name");
		const folded = name.toLowerCase();
		if (
			["个人环境", "临时环境", "personal", "temporary", "chrome"].includes(
				folded,
			)
		)
			throw new Error("browser: reserved name");
		const db = this.#database();
		const key = id ?? randomUUID();
		db.exec("BEGIN IMMEDIATE");
		try {
			if (id === undefined) {
				if (this.environments(owner).length >= 12)
					throw new Error("browser: environment limit");
				db.prepare("INSERT INTO environments VALUES(?,?,?,?)").run(
					key,
					owner,
					name,
					folded,
				);
			} else {
				this.requireEnvironment(owner, id);
				db.prepare(
					"UPDATE environments SET label=?,folded=? WHERE owner=? AND id=?",
				).run(name, folded, owner, id);
			}
			db.exec("COMMIT");
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
		this.#changed(owner);
		return key;
	}
	dropEnvironment(owner: string, id: string) {
		this.#drop(owner, id);
	}
	dropPersonal(owner: string) {
		this.#drop(owner);
	}
	#drop(owner: string, id?: string) {
		const scope = this.scope(owner, id),
			db = this.#database();
		db.exec("BEGIN IMMEDIATE");
		try {
			db.prepare("DELETE FROM pages WHERE owner=?").run(scope);
			db.prepare("DELETE FROM preferences WHERE owner=?").run(scope);
			if (id !== undefined)
				db.prepare("DELETE FROM environments WHERE id=? AND owner=?").run(
					id,
					owner,
				);
			db.exec("COMMIT");
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
		this.#changed(owner);
	}
	remember(owner: string) {
		return (
			this.#database()
				.prepare("SELECT remember FROM preferences WHERE owner=?")
				.get(owner)?.remember !== 0
		);
	}
	setRemember(owner: string, on: boolean) {
		this.#database()
			.prepare("INSERT OR REPLACE INTO preferences VALUES(?,?)")
			.run(owner, Number(on));
		this.#changed(owner);
	}
	hasBookmark(owner: string, url: string) {
		return (
			canSaveAddress(url) &&
			!!this.#database()
				.prepare(
					"SELECT 1 FROM pages WHERE owner=? AND kind='bookmarks' AND url=?",
				)
				.get(owner, url)
		);
	}
	save(owner: string, kind: LibraryKind, url: string, title: string) {
		if (!canSaveAddress(url) || (kind === "history" && !this.remember(owner)))
			return;
		const db = this.#database();
		const label = title
			.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ")
			.trim()
			.slice(0, 240);
		db.prepare(
			"INSERT OR REPLACE INTO pages (owner,kind,url,title,at) VALUES(?,?,?,?,?)",
		).run(owner, kind, url, label, this.#now());
		if (kind === "history")
			db.prepare(
				`DELETE FROM pages WHERE rowid IN (SELECT rowid FROM pages WHERE owner=? AND kind='history' ORDER BY at DESC,rowid DESC LIMIT -1 OFFSET ?)`,
			).run(owner, HISTORY_LIMIT);
		this.#changed(owner);
	}
	remove(owner: string, kind: LibraryKind, url: string) {
		this.#database()
			.prepare("DELETE FROM pages WHERE owner=? AND kind=? AND url=?")
			.run(owner, kind, url);
		this.#changed(owner);
	}
	clear(owner: string, kind: LibraryKind) {
		this.#database()
			.prepare("DELETE FROM pages WHERE owner=? AND kind=?")
			.run(owner, kind);
		this.#changed(owner);
	}
	count(owner: string, kind: LibraryKind) {
		return Number(
			this.#database()
				.prepare("SELECT count(*) AS total FROM pages WHERE owner=? AND kind=?")
				.get(owner, kind)?.total,
		);
	}
	clearHistory(owner: string) {
		this.clear(owner, "history");
	}
	list(owner: string, kind: LibraryKind, query = "", offset = 0): LibraryPage {
		const db = this.#database();
		this.#expire(db);
		const term = query.trim();
		const found = db
			.prepare(
				`SELECT url,title,at FROM pages WHERE owner=? AND kind=? AND (instr(lower(title),lower(?)) OR instr(lower(url),lower(?))) ORDER BY at DESC,rowid DESC LIMIT ? OFFSET ?`,
			)
			.all(owner, kind, term, term, PAGE_SIZE + 1, offset);
		const entries = found
			.slice(0, PAGE_SIZE)
			.map((row) => ({
				url: String(row.url),
				title: String(row.title),
				at: Number(row.at),
			}))
			.filter((row) => canSaveAddress(row.url));
		return {
			entries,
			more: found.length > PAGE_SIZE,
			remember: this.remember(owner),
		};
	}
	close() {
		clearInterval(this.#expiry);
		this.#watchers.clear();
		this.#db?.close();
		this.#closed = true;
	}
}
