// tools/vm 的 MSIX 测试使用独立证书和演示页。只操作对应测试证书和包名的安装，保留正式签名的版本。
// PI_BUNDLE 指定 x64 和 ARM64 合包，PI_FEED 可选。检查安装身份、开始菜单启动、命令别名和更新源。
// 开发版的 Hooty.DesktopDev 与正式版的 Hooty.Desktop 使用各自的本地目录。win32App 保证卸载后数据仍在。
// 测试临时移开应用目录并在结束时恢复。上一次被中断时由下一次运行恢复。
using System.Diagnostics;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Xml.Linq;
using Pi.Core;
using Windows.ApplicationModel;
using Windows.Management.Deployment;

namespace Pi.UITests;

[TestClass]
[TestCategory("Package")]
[DoNotParallelize]
public sealed class PackageTests
{
	static readonly PackageManager Packages = new();
	static readonly XNamespace BundleXml = "http://schemas.microsoft.com/appx/2013/bundle";
	static readonly XNamespace InstallerXml = "http://schemas.microsoft.com/appx/appinstaller/2021";

	static string bundle = null!;

	/// <summary>The feed the bundle was packed with; null when it was packed without one.</summary>
	static string? feed;

	static XElement bundleManifest = null!;

	/// <summary>The bundle's variant, by its identity's Name.</summary>
	static AppVariant variant = null!;

	static Package? installed;

	/// <summary>
	/// The variant's data folder (AppPackage.DataFolder: its package's Name), the person's moved aside while the data
	/// test runs.
	/// </summary>
	static DataAside data = null!;

	/// <summary>The bundle's identity's Name: the package's.</summary>
	static string Name => (string)bundleManifest.Element(BundleXml + "Identity")!.Attribute("Name")!;

	static string Local => Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

	/// <summary>
	/// Puts back a data folder a killed run left aside, then installs the bundle as the person installs it, for this
	/// user, after removing the bundle's family's packages there were.
	/// </summary>
	[ClassInitialize]
	public static async Task Install(TestContext context)
	{
		// Trust boundaries: the environment `tools/vm package-test` sets, and the bundle it names.
		bundle = Environment.GetEnvironmentVariable("PI_BUNDLE")
			?? throw new InvalidOperationException("PI_BUNDLE names no bundle: run tools/vm package-test");
		feed = Environment.GetEnvironmentVariable("PI_FEED");
		using (var zip = ZipFile.OpenRead(bundle))
		using (var stream = zip.GetEntry("AppxMetadata/AppxBundleManifest.xml")!.Open())
			bundleManifest = XDocument.Load(stream).Root!;
		variant = AppVariant.All.SingleOrDefault(known => known.Name == Name)
			?? throw new InvalidOperationException($"{bundle} is {Name}, no variant of the app");
		data = new DataAside(Name, "package-test");
		data.PutBack();
		await Remove();
		var result = await Packages.AddPackageByUriAsync(new Uri(bundle), new AddPackageOptions());
		if (result.ExtendedErrorCode is not null)
			throw new InvalidOperationException($"{bundle} not installed: {result.ErrorText}");
		installed = Family().Single();
	}

	[ClassCleanup]
	public static async Task Uninstall()
	{
		if (installed is not null) await Remove();
	}

	/// <summary>
	/// Of its own category too: CI's runners install as administrators (UAC off), so CI leaves it out
	/// (<c>TestCategory!=LimitedToken</c>).
	/// </summary>
	[TestMethod]
	[TestCategory("LimitedToken")]
	public void TheBundleInstallsForThePersonWithoutAdminRightsAsItsVariantByHooty()
	{
		Assert.IsFalse(
			new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator),
			"the bundle was installed with an administrator's token");
		Assert.AreEqual(variant.DisplayName, installed!.DisplayName);
		// App Installer names the publisher by the signer's CN (the package's Publisher, which is the signer's subject:
		// the test certificate's CN is the release's), Start and Settings by the manifest's PublisherDisplayName: one
		// spelling for both.
		Assert.IsTrue(
			installed.Id.Publisher.StartsWith("CN=Hooty, ", StringComparison.Ordinal), installed.Id.Publisher);
		Assert.AreEqual("Hooty", installed.PublisherDisplayName);
	}

	[TestMethod]
	public void TheBundleHoldsX64AndArm64AndThisPcGetsItsOwn()
	{
		var architectures = bundleManifest.Element(BundleXml + "Packages")!.Elements(BundleXml + "Package")
			.Where(package => (string?)package.Attribute("Type") == "application")
			.Select(package => (string)package.Attribute("Architecture")!)
			.Order()
			.ToList();
		CollectionAssert.AreEqual(new[] { "arm64", "x64" }, architectures);
		var own = RuntimeInformation.OSArchitecture == Architecture.Arm64
			? Windows.System.ProcessorArchitecture.Arm64
			: Windows.System.ProcessorArchitecture.X64;
		Assert.AreEqual(own, installed!.Id.Architecture);
	}

	/// <summary>
	/// Packed with a feed, the installed package carries the channel's file naming the feed and this bundle (verify.ps1
	/// checks that both architectures' packages carry the channel's very file). Packed without one, neither architecture's
	/// package carries a Pi.appinstaller, read from the bundle: a development package names no feed and never updates.
	/// </summary>
	[TestMethod]
	public void ThePackageCarriesItsChannelsAppInstallerFileNamingThisBundleOrNoneWithoutAFeed()
	{
		if (feed is null)
		{
			using var zip = ZipFile.OpenRead(bundle);
			foreach (var package in bundleManifest.Element(BundleXml + "Packages")!.Elements(BundleXml + "Package"))
			{
				var name = (string)package.Attribute("FileName")!;
				// A zip entry's stream does not seek, which reading the package's own zip needs.
				using var bytes = new MemoryStream();
				using (var stream = zip.GetEntry(name)!.Open()) stream.CopyTo(bytes);
				using var inner = new ZipArchive(bytes);
				Assert.IsNull(
					inner.GetEntry("Pi.appinstaller"), $"{name}, packed without a feed, carries Pi.appinstaller");
			}
			return;
		}
		var file = XDocument.Load(Path.Combine(installed!.InstalledPath, "Pi.appinstaller")).Root!;
		Assert.AreEqual(feed + "Pi.appinstaller", (string?)file.Attribute("Uri"));
		var main = file.Element(InstallerXml + "MainBundle")!;
		var version = installed.Id.Version;
		var text = $"{version.Major}.{version.Minor}.{version.Build}.{version.Revision}";
		Assert.AreEqual(installed.Id.Name, (string?)main.Attribute("Name"));
		Assert.AreEqual(installed.Id.Publisher, (string?)main.Attribute("Publisher"));
		Assert.AreEqual(text, (string?)main.Attribute("Version"));
		Assert.AreEqual($"{feed}files/{Path.GetFileName(bundle)}", (string?)main.Attribute("Uri"));
	}

	/// <summary>
	/// On a PC where the variant never ran: the person's data folder is moved aside for the test and put back
	/// afterwards (a packaged classic app's writes are redirected only for files and folders it creates; it changes
	/// existing ones in place). The app names its window by its variant.
	/// </summary>
	[TestMethod]
	public void ThePackagedAppsDataLandsInLocalAppDataNotInThePackagesPrivateFolder()
	{
		var redirected = Path.Combine(Local, "Packages", installed!.Id.FamilyName, "LocalCache", "Local", Name);
		data.MoveAside();
		try
		{
			using (var app = PiApp.LaunchPackaged(installed.Id.FamilyName + "!Pi"))
			{
				app.WaitForPage();
				Assert.AreEqual(variant.DisplayName, app.Window.Title);
			}
			Assert.IsFalse(Directory.Exists(redirected), $"the app's data went to the package's {redirected}");
			Assert.IsTrue(
				Directory.Exists(data.Data) &&
					Directory.EnumerateFiles(data.Data, "*", SearchOption.AllDirectories).Any(),
				$"nothing written to {data.Data}");
		}
		finally
		{
			// The test's data first, once WebView2 let go of it; then the person's back.
			PiApp.RemoveFolder(data.Data);
			data.PutBack();
		}
	}

	/// <summary>
	/// A data directory where no Pi runs, chosen through the variant's alias: the window waits for that Pi (`waiting for
	/// Pi`), never the stand-in's page the app shows without a choice and without the default Pi.
	/// </summary>
	[TestMethod]
	public void ThePackagesAliasPassesItsCommandLineSoAPiCanBeChosen()
	{
		var none = Path.Combine(Path.GetTempPath(), $"pi-roam-windows-no-pi-{Guid.NewGuid():N}");
		var start = new ProcessStartInfo(Path.Combine(Local, "Microsoft", "WindowsApps", variant.Alias + ".exe"))
		{
			ArgumentList = { "--dir", none },
		};
		using var app = PiApp.AttachPackaged(Process.Start(start)!);
		PiApp.Until(
			() => $"waiting for the chosen Pi (the cover says {app.CoverSays})", () => app.CoverSays == "waiting for Pi");
	}

	/// <summary>The packages of the bundle's family (its name and signer) installed for this user.</summary>
	static IEnumerable<Package> Family()
	{
		var identity = bundleManifest.Element(BundleXml + "Identity")!;
		return Packages.FindPackagesForUser(
			string.Empty, (string)identity.Attribute("Name")!, (string)identity.Attribute("Publisher")!);
	}

	/// <summary>Removes the packages of the bundle's family installed for this user.</summary>
	static async Task Remove()
	{
		foreach (var package in Family().ToList())
		{
			var result = await Packages.RemovePackageAsync(package.Id.FullName);
			if (result.ExtendedErrorCode is not null)
				throw new InvalidOperationException($"{package.Id.FullName} not removed: {result.ErrorText}");
		}
	}
}
