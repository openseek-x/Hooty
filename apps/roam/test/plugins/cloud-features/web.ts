// The test server imports every-cloud-feature.ts. Its browser has a separate copy of the cloud capabilities.
import { defineFacet, HOOTY_CLOUD } from "@earendil-works/pi-roam/v1";

export default defineFacet(() => {
	HOOTY_CLOUD.has.models = true;
	HOOTY_CLOUD.has.backup = true;
});
