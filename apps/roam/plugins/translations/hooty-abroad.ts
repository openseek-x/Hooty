// Hooty：中文以外的界面里，Radius 说成“Hooty Cloud”。做法和中文一样（`hooty.ts`）：译文文件一句不改，统一换字，
// 换完意思不对的才单独重写。英文是各插件自带的，不在译文里，所以只把换过的句子盖上去（`override`）。

import type { Translation } from "@earendil-works/pi-roam/v1";
import type { PluginTextsEntry } from "@earendil-works/pi-roam/v1/web";
import { renamed, type Words } from "./hooty.ts";
import type { LanguageTexts } from "./languages.ts";
import { sources } from "./sources.ts";

const CLOUD = "Hooty Cloud";

const ENGLISH: Words = {
	cloud: CLOUD,
	path: ["Global → Radius connection", "Settings → Hooty Cloud"],
	about: "Sign in to Hooty Cloud to open this computer from your phone anywhere, work on other machines from here and let AI publish links to files.",
	rewritten: {
		"pi.backup": {
			notSupervised:
				"This instance runs in the foreground and cannot restart after a restore. Start it in the background before restoring.",
		},
		"pi.chrome": {
			policyCheck: "Use the config check subcommand for this instance to see details.",
			ownFolderOff: (origin) => `Device policy (${origin}) prevents your plugin folders from loading.`,
		},
		"pi.providers": {
			keptPending:
				"This entry in models.json is inactive. Use the config check subcommand for this instance to see why.",
		},
		"pi.home": { heroLabel: (line) => `Hooty: ${line}`, openAnywhere: "Allow remote access to Hooty" },
		"pi.onboarding": {
			anywhereText:
				"Sign in to Hooty Cloud to go on with your sessions in the browser of your phone or another computer.",
			radiusWhy:
				"Signing in is optional: everything on this computer works without it. To open it from your phone, invite others, work on other machines or let AI publish links, you can also sign in later under Settings → Hooty Cloud.",
		},
		"pi.radius": {
			connectionTitle: CLOUD,
			signedOutHint:
				"Sign in to open this computer from your phone anywhere, share sessions with others, work on other machines from here and let AI publish links to files. Signing in is optional: everything on this computer works without it.",
			signOutHint:
				"Your phone can't open this computer any more, people you shared with can't get in, you can't work on other machines from here, and AI can't search the web or publish links until you sign in again. Links already published keep working. Your sessions and settings stay on this computer.",
			remoteNotEnabled:
				"Hooty Cloud hasn't turned on remote access for this account yet. This computer connects by itself once it is on.",
			modelsAndTools: "Cloud tools",
			toolsSwitch: "Let AI use cloud tools",
			toolsHint:
				"Published files are stored in Hooty Cloud, and only you can see them by default. You are asked before anything is made public.",
			integrationHint:
				"Web search and reading web pages have to be turned on separately in the cloud. Once they are, search terms and addresses are sent to DeepSeek through Hooty Cloud.",
		},
	},
};

const GERMAN: Words = {
	cloud: CLOUD,
	// 德语的复合词要用连字符连到底：Hooty-Cloud-Konto。
	compound: "Hooty-Cloud",
	path: ["Global → Radius-Verbindung", "Einstellungen → Hooty Cloud"],
	about: "Melde dich bei Hooty Cloud an, um diesen Computer von überall mit dem Handy zu öffnen, von hier aus auf anderen Rechnern zu arbeiten und die KI Links zu Dateien veröffentlichen zu lassen.",
	rewritten: {
		"pi.backup": {
			notSupervised:
				"Diese Instanz läuft im Vordergrund und kann nach der Wiederherstellung nicht neu starten. Starte sie zuerst im Hintergrund.",
		},
		"pi.chrome": {
			policyCheck: "Details zeigt der Unterbefehl config check für diese Instanz.",
			ownFolderOff: (origin) => `Die Geräterichtlinie (${origin}) verhindert das Laden deiner Plugin-Ordner.`,
		},
		"pi.providers": {
			keptPending:
				"Dieser Eintrag in models.json ist nicht aktiv. Der Unterbefehl config check für diese Instanz zeigt den Grund.",
		},
		"pi.home": { heroLabel: (line) => `Hooty: ${line}`, openAnywhere: "Fernzugriff auf Hooty erlauben" },
		"pi.onboarding": {
			anywhereText:
				"Melde dich bei Hooty Cloud an, um deine Sitzungen im Browser auf dem Handy oder einem anderen Computer fortzusetzen.",
			radiusWhy:
				"Die Anmeldung ist freiwillig: Auf diesem Computer funktioniert alles auch ohne sie. Um ihn mit dem Handy zu öffnen, andere einzuladen, auf anderen Rechnern zu arbeiten oder die KI Links veröffentlichen zu lassen, kannst du dich auch später unter Einstellungen → Hooty Cloud anmelden.",
		},
		"pi.radius": {
			connectionTitle: CLOUD,
			signedOutHint:
				"Melde dich an, um diesen Computer von überall mit dem Handy zu öffnen, Sitzungen mit anderen zu teilen, von hier aus auf anderen Rechnern zu arbeiten und die KI Links zu Dateien veröffentlichen zu lassen. Die Anmeldung ist freiwillig: Auf diesem Computer funktioniert alles auch ohne sie.",
			signOutHint:
				"Bis du dich wieder anmeldest, kann dein Handy diesen Computer nicht öffnen, Personen, mit denen du etwas geteilt hast, kommen nicht hinein, du kannst von hier aus nicht auf anderen Rechnern arbeiten, und die KI kann weder im Web suchen noch Links veröffentlichen. Bereits veröffentlichte Links funktionieren weiter. Deine Sitzungen und Einstellungen bleiben auf diesem Computer.",
			remoteNotEnabled:
				"Hooty Cloud hat den Fernzugriff für dieses Konto noch nicht freigeschaltet. Sobald er freigeschaltet ist, verbindet sich dieser Computer von selbst.",
			modelsAndTools: "Cloud-Werkzeuge",
			toolsSwitch: "KI darf Cloud-Werkzeuge nutzen",
			toolsHint:
				"Veröffentlichte Dateien werden in Hooty Cloud gespeichert und sind standardmäßig nur für dich sichtbar. Bevor etwas öffentlich wird, wirst du gefragt.",
			integrationHint:
				"Websuche und das Lesen von Webseiten müssen in der Cloud gesondert freigeschaltet werden. Danach werden Suchbegriffe und Adressen über Hooty Cloud an DeepSeek gesendet.",
		},
	},
};

const JAPANESE: Words = {
	cloud: CLOUD,
	path: ["グローバル → Radius接続", "設定 → Hooty Cloud"],
	about: "Hooty Cloudにサインインすると、スマートフォンでどこからでもこのコンピューターを開いたり、ここから別のマシンで作業したり、AIにファイルのリンクを公開させたりできます。",
	rewritten: {
		"pi.backup": {
			notSupervised:
				"このインスタンスはフォアグラウンドで実行中のため、復元後に自動で再起動できません。バックグラウンドで起動してから復元してください。",
		},
		"pi.chrome": {
			policyCheck: "このインスタンスの config check サブコマンドで詳細を確認できます。",
			ownFolderOff: (origin) =>
				`デバイスポリシー（${origin}）により、自分のプラグインフォルダーは読み込まれません。`,
		},
		"pi.providers": {
			keptPending:
				"models.json のこの項目は有効になっていません。このインスタンスの config check サブコマンドで原因を確認してください。",
		},
		"pi.home": { heroLabel: (line) => `Hooty：${line}`, openAnywhere: "Hooty へのリモートアクセスを許可" },
		"pi.onboarding": {
			anywhereText:
				"Hooty Cloudにサインインすると、スマートフォンや別のコンピューターのブラウザーでセッションの続きができます。",
			radiusWhy:
				"サインインは任意です。サインインしなくても、このコンピューターの機能はすべて使えます。スマートフォンで開く、ほかの人を招待する、別のマシンで作業する、AIにリンクを公開させるといったことが必要になったら、後から「設定 → Hooty Cloud」でサインインすることもできます。",
		},
		"pi.radius": {
			connectionTitle: CLOUD,
			signedOutHint:
				"サインインすると、スマートフォンでどこからでもこのコンピューターを開いたり、セッションをほかの人と共有したり、ここから別のマシンで作業したり、AIにファイルのリンクを公開させたりできます。サインインは任意です。サインインしなくても、このコンピューターの機能はすべて使えます。",
			signOutHint:
				"もう一度サインインするまで、スマートフォンからこのコンピューターを開けず、共有した相手もアクセスできません。ここから別のマシンで作業することも、AIがウェブを検索したりリンクを公開したりすることもできなくなります。公開済みのリンクは引き続き使えます。セッションと設定はこのコンピューターに残ります。",
			remoteNotEnabled:
				"Hooty Cloudはこのアカウントのリモートアクセスをまだ有効にしていません。有効になると自動で接続します。",
			modelsAndTools: "クラウドツール",
			toolsSwitch: "AIにクラウドツールの使用を許可",
			toolsHint:
				"公開したファイルはHooty Cloudに保存され、初期設定では自分だけが見られます。誰でも見られるようにする前に確認します。",
			integrationHint:
				"ウェブ検索とウェブページの読み取りは、クラウド側で別途有効にする必要があります。有効になると、検索語とアドレスはHooty Cloudを通じてDeepSeekに送信されます。",
		},
	},
};

const KOREAN: Words = {
	cloud: CLOUD,
	path: ["전역 → Radius 연결", "설정 → Hooty Cloud"],
	about: "Hooty Cloud에 로그인하면 어디서든 휴대폰으로 이 컴퓨터를 열고, 여기서 다른 머신으로 작업하고, AI가 파일 링크를 게시하게 할 수 있습니다.",
	rewritten: {
		"pi.backup": {
			notSupervised:
				"이 인스턴스는 포그라운드에서 실행 중이므로 복원 후 자동으로 다시 시작할 수 없습니다. 백그라운드에서 시작한 뒤 복원하세요.",
		},
		"pi.chrome": {
			policyCheck: "이 인스턴스의 config check 하위 명령으로 자세한 내용을 확인하세요.",
			ownFolderOff: (origin) => `기기 정책(${origin})에 따라 내 플러그인 폴더를 불러오지 않습니다.`,
		},
		"pi.providers": {
			keptPending:
				"models.json의 이 항목은 적용되지 않았습니다. 이 인스턴스의 config check 하위 명령으로 원인을 확인하세요.",
		},
		"pi.home": { heroLabel: (line) => `Hooty: ${line}`, openAnywhere: "Hooty 원격 접근 허용" },
		"pi.onboarding": {
			// “Pi Roam”以辅音结尾，“Hooty”以元音结尾，助词要跟着变。
			craftTitle: "Hooty로 무엇이든 만들 수 있습니다",
			anywhereText: "Hooty Cloud에 로그인하면 휴대폰이나 다른 컴퓨터의 브라우저에서 세션을 이어갈 수 있습니다.",
			radiusWhy:
				"로그인은 선택 사항입니다. 로그인하지 않아도 이 컴퓨터의 모든 기능을 사용할 수 있습니다. 휴대폰으로 열거나, 다른 사람을 초대하거나, 다른 머신에서 작업하거나, AI가 링크를 게시하게 하려면 나중에 설정 → Hooty Cloud에서 로그인해도 됩니다.",
		},
		"pi.radius": {
			connectionTitle: CLOUD,
			signedOutHint:
				"로그인하면 어디서든 휴대폰으로 이 컴퓨터를 열고, 다른 사람과 세션을 공유하고, 여기서 다른 머신으로 작업하고, AI가 파일 링크를 게시하게 할 수 있습니다. 로그인은 선택 사항입니다. 로그인하지 않아도 이 컴퓨터의 모든 기능을 사용할 수 있습니다.",
			signOutHint:
				"다시 로그인할 때까지 휴대폰으로 이 컴퓨터를 열 수 없고, 공유받은 사람도 접속할 수 없습니다. 여기서 다른 머신으로 작업할 수 없으며, AI가 웹을 검색하거나 링크를 게시할 수도 없습니다. 이미 게시한 링크는 계속 작동합니다. 세션과 설정은 이 컴퓨터에 그대로 남습니다.",
			remoteNotEnabled: "Hooty Cloud가 아직 이 계정의 원격 액세스를 켜지 않았습니다. 켜지면 자동으로 연결됩니다.",
			modelsAndTools: "클라우드 도구",
			toolsSwitch: "AI의 클라우드 도구 사용 허용",
			toolsHint:
				"게시한 파일은 Hooty Cloud에 저장되며 기본적으로 나만 볼 수 있습니다. 전체 공개하기 전에 확인을 요청합니다.",
			integrationHint:
				"웹 검색과 웹페이지 읽기는 클라우드에서 따로 켜야 합니다. 켜지면 검색어와 주소가 Hooty Cloud를 통해 DeepSeek으로 전송됩니다.",
		},
	},
};

const SPANISH: Words = {
	cloud: CLOUD,
	path: ["Global → Conexión con Radius", "Ajustes → Hooty Cloud"],
	about: "Inicia sesión en Hooty Cloud para abrir este equipo desde el teléfono en cualquier lugar, trabajar aquí con otros equipos y dejar que la IA publique enlaces a archivos.",
	rewritten: {
		"pi.backup": {
			notSupervised:
				"Esta instancia se ejecuta en primer plano y no podrá reiniciarse tras la restauración. Iníciala en segundo plano antes de restaurar.",
		},
		"pi.chrome": {
			policyCheck: "Consulta los detalles con el subcomando config check de esta instancia.",
			ownFolderOff: (origin) =>
				`La política del dispositivo (${origin}) impide cargar tus carpetas de complementos.`,
		},
		"pi.providers": {
			keptPending:
				"Esta entrada de models.json no está activa. Usa el subcomando config check de esta instancia para ver el motivo.",
		},
		"pi.home": { heroLabel: (line) => `Hooty: ${line}`, openAnywhere: "Permitir el acceso remoto a Hooty" },
		"pi.onboarding": {
			anywhereText:
				"Inicia sesión en Hooty Cloud para continuar tus sesiones en el navegador del teléfono o de otro equipo.",
			radiusWhy:
				"Iniciar sesión es opcional: en este equipo todo funciona sin hacerlo. Para abrirlo desde el teléfono, invitar a otras personas, trabajar con otros equipos o dejar que la IA publique enlaces, también puedes iniciar sesión más adelante en Ajustes → Hooty Cloud.",
		},
		"pi.radius": {
			connectionTitle: CLOUD,
			signedOutHint:
				"Inicia sesión para abrir este equipo desde el teléfono en cualquier lugar, compartir sesiones con otras personas, trabajar aquí con otros equipos y dejar que la IA publique enlaces a archivos. Iniciar sesión es opcional: en este equipo todo funciona sin hacerlo.",
			signOutHint:
				"Hasta que vuelvas a iniciar sesión, no podrás abrir este equipo desde el teléfono, las personas con quienes has compartido algo no podrán entrar, no podrás trabajar aquí con otros equipos y la IA no podrá buscar en la web ni publicar enlaces. Los enlaces ya publicados siguen funcionando. Tus sesiones y ajustes se quedan en este equipo.",
			remoteNotEnabled:
				"Hooty Cloud aún no ha activado el acceso remoto para esta cuenta. Cuando lo active, este equipo se conectará automáticamente.",
			modelsAndTools: "Herramientas en la nube",
			toolsSwitch: "Permitir que la IA use herramientas en la nube",
			toolsHint:
				"Los archivos publicados se guardan en Hooty Cloud y, de forma predeterminada, solo tú puedes verlos. Se te pregunta antes de hacer público cualquier contenido.",
			integrationHint:
				"La búsqueda web y la lectura de páginas web se tienen que activar aparte en la nube. Una vez activadas, los términos de búsqueda y las direcciones se envían a DeepSeek a través de Hooty Cloud.",
		},
	},
};

const FRENCH: Words = {
	cloud: CLOUD,
	path: ["Global → Connexion Radius", "Paramètres → Hooty Cloud"],
	about: "Connectez-vous à Hooty Cloud pour ouvrir cet ordinateur depuis votre téléphone où que vous soyez, travailler ici sur d’autres machines et laisser l’IA publier des liens vers des fichiers.",
	rewritten: {
		"pi.backup": {
			notSupervised:
				"Cette instance fonctionne au premier plan et ne pourra pas redémarrer après la restauration. Lancez-la en arrière-plan avant de restaurer.",
		},
		"pi.chrome": {
			policyCheck: "Utilisez la sous-commande config check de cette instance pour en savoir plus.",
			ownFolderOff: (origin) =>
				`La stratégie de l’appareil (${origin}) empêche le chargement de vos dossiers de plugins.`,
		},
		"pi.providers": {
			keptPending:
				"Cette entrée de models.json est inactive. Utilisez la sous-commande config check de cette instance pour savoir pourquoi.",
		},
		"pi.home": { heroLabel: (line) => `Hooty\u00a0: ${line}`, openAnywhere: "Autoriser l’accès à distance à Hooty" },
		"pi.onboarding": {
			anywhereText:
				"Connectez-vous à Hooty Cloud pour poursuivre vos sessions dans le navigateur de votre téléphone ou d’un autre ordinateur.",
			radiusWhy:
				"La connexion est facultative : tout fonctionne sans elle sur cet ordinateur. Pour l’ouvrir depuis votre téléphone, inviter d’autres personnes, travailler sur d’autres machines ou laisser l’IA publier des liens, vous pouvez aussi vous connecter plus tard dans Paramètres → Hooty Cloud.",
		},
		"pi.radius": {
			connectionTitle: CLOUD,
			signedOutHint:
				"Connectez-vous pour ouvrir cet ordinateur depuis votre téléphone où que vous soyez, partager des sessions, travailler ici sur d’autres machines et laisser l’IA publier des liens vers des fichiers. La connexion est facultative : tout fonctionne sans elle sur cet ordinateur.",
			signOutHint:
				"Jusqu’à ce que vous vous reconnectiez, votre téléphone ne peut plus ouvrir cet ordinateur, les personnes avec qui vous avez partagé n’y ont plus accès, vous ne pouvez plus travailler ici sur d’autres machines, et l’IA ne peut ni chercher sur le web ni publier de liens. Les liens déjà publiés continuent de fonctionner. Vos sessions et vos paramètres restent sur cet ordinateur.",
			remoteNotEnabled:
				"Hooty Cloud n’a pas encore activé l’accès à distance pour ce compte. Cet ordinateur se connectera automatiquement une fois l’accès activé.",
			modelsAndTools: "Outils cloud",
			toolsSwitch: "Autoriser l’IA à utiliser les outils cloud",
			toolsHint:
				"Les fichiers publiés sont stockés dans Hooty Cloud et, par défaut, vous seul pouvez les voir. Une confirmation vous est demandée avant de rendre quoi que ce soit public.",
			integrationHint:
				"La recherche web et la lecture de pages web doivent être activées séparément dans le cloud. Une fois activées, les termes recherchés et les adresses sont envoyés à DeepSeek via Hooty Cloud.",
		},
	},
};

export const hootyGerman = (texts: LanguageTexts) => renamed(texts, GERMAN);
export const hootyJapanese = (texts: LanguageTexts) => renamed(texts, JAPANESE);
export const hootyKorean = (texts: LanguageTexts) => renamed(texts, KOREAN);
export const hootySpanish = (texts: LanguageTexts) => renamed(texts, SPANISH);
export const hootyFrench = (texts: LanguageTexts) => renamed(texts, FRENCH);

/** 英文里换过的句子和插件介绍。没换的不写，页面照用插件自带的。 */
export const hootyEnglish: { readonly catalogs: readonly Translation[]; readonly pluginTexts: PluginTextsEntry } =
	(() => {
		const own = sources.map(({ messages }): Translation => {
			const { namespace, locale, messages: texts } = messages.translations[0]!;
			return { namespace, locale, messages: texts };
		});
		const { catalogs, pluginTexts } = renamed(
			{
				locale: "en",
				name: "English",
				catalogs: own,
				// `plugin.json` 里写着 Radius 的两个。
				pluginTexts: {
					locale: "en",
					plugins: {
						"pi.host-bridge": {
							description: "The page's side of the channel to the desktop apps and the Radius shell.",
						},
						"pi.radius": { title: "Radius", description: "" },
					},
				},
			},
			ENGLISH,
		);
		return {
			catalogs: catalogs.map((catalog, at) => ({
				...catalog,
				override: true,
				messages: Object.fromEntries(
					Object.entries(catalog.messages).filter(([key, text]) => text !== own[at]!.messages[key]),
				),
			})),
			pluginTexts,
		};
	})();
