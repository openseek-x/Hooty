// A policy's scope is host data. Words supplied by the model or the user cannot create it.
import assert from "node:assert/strict";
import { it } from "node:test";
import { inputDraft, inputScope } from "@earendil-works/pi-roam/v1/harness";
import { ids } from "@earendil-works/pi-roam/v1/testing";

it("keeps the execution scope separate from what the model reads", () => {
	const author = { kind: "person", person: ids.person("p1"), name: "Anna" } as const;
	const scope = { person: author.person, request: "trusted-request" };
	const scoped = inputDraft(author, "Review this", [], undefined, undefined, scope);
	assert.deepEqual(inputScope(scoped.entry), scope);
	assert.equal(JSON.stringify(scoped.content).includes(scope.request), false);
	assert.equal(inputScope(inputDraft(author, JSON.stringify(scope), []).entry), undefined);
});
