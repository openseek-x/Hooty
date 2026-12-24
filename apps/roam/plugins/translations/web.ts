// Contributes every language's texts for the built-in plugins: their catalogs (their own remain untouched) and their
// titles and descriptions as the page shows plugins (`PluginTexts`).

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { PluginTexts } from "@earendil-works/pi-roam/v1/web";
import { hootyEnglish } from "./hooty-abroad.ts";
import { languages } from "./languages.ts";

export default defineFacet((_host, self) => {
	self.contribute(
		Translations,
		// Hooty：英文只盖上换过名字的句子。
		[...languages.flatMap((language) => language.catalogs), ...hootyEnglish.catalogs],
	);
	self.contribute(PluginTexts, [...languages.map((language) => language.pluginTexts), hootyEnglish.pluginTexts]);
});
