// The base page's own texts (everything that reaches the page is a message): what it says signed out, in a browser too
// old for it, and when no plugin fills its root. The first two have no host and the third no chrome (whose plugins
// follow the reader's language), so they read the first catalog, English.

import { defineMessages } from "@earendil-works/chord";

/** The page's messages, by key. */
export const messages = defineMessages("pi.page", {
	en: {
		signedOut: "Signed out",
		signInHere: "Open a sign-in link to use Hooty here.",
		ownerLink: "On the computer running this instance, use its login command to make a new sign-in link.",
		tooOld: "This browser is too old for Hooty",
		updateBrowser: "Open Hooty in a current Chrome, Safari or Firefox, or update this browser.",
		noRoot: "Hooty couldn't load the page",
		noRootRepair:
			"Check this instance's status and server log on the computer running Hooty. Fix the problem, apply the changes and reload this page.",
	},
});
