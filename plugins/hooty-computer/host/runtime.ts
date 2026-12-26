import { computer } from "../plugin.ts";
import type { Desk } from "./desk.ts";
// Server-only resource. Neither the worker nor a web client receives this reference.
export const runtime = computer.registry<Desk, Desk | null>("runtime", {
	version: 1,
});
