// The built-in `AnswerFoot` shows Fork, Copy, Quote when available, and the time below a finished answer.

import type { AnswerFootProps } from "../contract.web.ts";
import styles from "./rows.module.css";

/** Shows the actions and time together after the last letter appears. */
export function AnswerFootImpl({ arrived, forkButton, copy, quoteButton, timeNode }: AnswerFootProps) {
	return (
		<div className={styles.answerFoot} data-arrived={arrived ? "" : undefined} data-transcript-answer-foot="">
			<div className={styles.answerActions}>
				{forkButton}
				{copy}
				{quoteButton}
			</div>
			{timeNode}
		</div>
	);
}
