// The sessions plugin's contract for worker facets (`@earendil-works/pi-roam/v1/worker/sessions`).

export { PlaceInput, placeOf } from "./place.ts";
// 工作进程读取和会话视图相同的修订范围，过滤回退前的答复。
export { Revisions } from "./revise.ts";
export { emptyQueue, StopsDoc, stopConversation } from "./stop.ts";
