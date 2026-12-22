// 新会话页输入框里的提示语。会话里写“接着说…”，还没有会话时要说清可以交代什么。
// 上游的新会话页不传提示语，也没有替换点，所以由输入框下面这个看不见的部件补上。

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect, useRef } from "react";
import { messages } from "./messages.ts";

export function StartHint() {
	const { t } = useMessages(messages);
	const here = useRef<HTMLSpanElement>(null);
	const hint = t("startHint");
	useLayoutEffect(() => {
		// 只有新会话页外面才有这个标记；会话里找不到，什么也不做。
		const field = here.current?.closest("[data-coding-start-composer]")?.querySelector("[data-message]");
		field?.setAttribute("aria-placeholder", hint);
	}, [hint]);
	return <span hidden ref={here} />;
}
