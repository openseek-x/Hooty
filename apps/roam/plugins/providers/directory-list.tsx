// Keep a large directory searchable in full without mounting every row on a phone.
import { Button, Search, Stack } from "@earendil-works/elanor-react";
import { RowList, RowNote, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useMemo, useState } from "react";
import type { Candidate } from "./discovery.ts";
import { messages } from "./messages.ts";
import { searchWords } from "./search.ts";

const PAGE = 30;
export function DirectoryList<M extends Candidate & { provider?: string }>({
	models,
	render,
}: {
	readonly models: readonly M[];
	readonly render: (model: M) => ReactNode;
}) {
	const { t } = useMessages(messages);
	const [query, setQuery] = useState("");
	const [limit, setLimit] = useState(PAGE);
	const index = useMemo(
		() => models.map((model) => ({ model, words: searchWords([model.id, model.name, model.provider].join(" ")) })),
		[models],
	);
	const found = useMemo(() => {
		const terms = searchWords(query);
		return index.filter(({ words }) => terms.every((term) => words.some((word) => word.startsWith(term))));
	}, [index, query]);
	return (
		<Stack gap="small" align="stretch">
			<Search
				aria-label={t("search")}
				placeholder={t("search")}
				value={query}
				onChange={(event) => {
					setQuery(event.currentTarget.value);
					setLimit(PAGE);
				}}
			/>
			{found.length === 0 ? <RowNote>{t("noneFound")}</RowNote> : null}
			<RowList>{found.slice(0, limit).map(({ model }) => render(model))}</RowList>
			{limit < found.length ? (
				<Button hierarchy="tertiary" onClick={() => setLimit(limit + PAGE)}>
					{t("moreModels")}
				</Button>
			) : null}
		</Stack>
	);
}
