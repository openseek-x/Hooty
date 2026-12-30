// 仅供一次性 Windows runner 使用。测试从开始菜单入口启动签名后的真实安装包。
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Pi.Core;
using Windows.ApplicationModel;
using Windows.Management.Deployment;

namespace Pi.UITests;

[TestClass]
[TestCategory("HootyInstall")]
[DoNotParallelize]
public sealed class HootyInstallTests
{
	static string Required(string name) =>
		Environment.GetEnvironmentVariable(name) ?? throw new InvalidOperationException($"Missing {name}");

	[TestMethod]
	public async Task SignedPackageInstallsStartsUpgradesAndUninstalls()
	{
		Assert.AreEqual("github-hosted", Required("HOOTY_RUNNER"));
		var variant = AppVariant.All.Single(item => item.Name == Required("HOOTY_PACKAGE_NAME"));
		// 未打包程序和开发包共用实例目录，首次安装不能沿用上一项测试的登录和服务状态。
		var data = new DataAside(variant.Name, "hooty-install");
		data.MoveAside();
		try
		{
			await CheckPackage(variant, data.Data);
		}
		finally
		{
			data.PutBack();
		}
	}

	static async Task CheckPackage(AppVariant variant, string folder)
	{
		// VSTest 缓冲测试输出。进程无响应时让工作流仍能定位最后一次系统调用。
		void Step(string text) => File.AppendAllText(Required("HOOTY_INSTALL_LOG"), $"{DateTime.UtcNow:O} {text}\n");
		Step("Check package registration");
		var packages = new PackageManager();
		string publisher = Required("HOOTY_PACKAGE_PUBLISHER");
		var expected = Version.Parse(Required("HOOTY_PACKAGE_VERSION"));
		var runtime = new HootyRuntime(Path.GetDirectoryName(PiApp.Executable)!, folder);
		string marker = Path.Combine(runtime.DataDirectory, $"upgrade-{Guid.NewGuid():N}");
		Package? Installed() => packages.FindPackagesForUser(string.Empty, variant.Name, publisher).SingleOrDefault();

		async Task<Version> InstallAndOpen(string path)
		{
			Step($"Install {Path.GetFileName(path)}");
			var result = await packages.AddPackageByUriAsync(new Uri(path), new AddPackageOptions());
			if (result.ExtendedErrorCode is not null) throw new InvalidOperationException(result.ErrorText);
			Step("Verify installed identity");
			var package = Installed();
			Assert.IsNotNull(package);
			var version = package.Id.Version;
			Assert.AreEqual(RuntimeInformation.OSArchitecture.ToString().ToLowerInvariant(),
				package.Id.Architecture.ToString().ToLowerInvariant());
			Assert.IsTrue(File.Exists(Path.Combine(package.InstalledLocation.Path, "runtime.zip")));
			try
			{
				Step("Launch installed app");
				using var window = PiApp.LaunchPackaged(package.Id.FamilyName + "!Pi");
				Step("Wait for WebView2");
				HootyTests.WaitForHooty(window, variant.DisplayName);
				Step("Check installed runtime");
				var cache = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
					"Packages", package.Id.FamilyName, "LocalCache");
				var copy = Directory.GetDirectories(cache, "hooty-*").Single();
				// 核对实际解包并启动的缓存，防止安装或升级误用旧程序。
				var arch = RuntimeInformation.OSArchitecture.ToString().ToLowerInvariant();
				var daemon = Path.Combine("runtime", "node_modules", "@earendil-works", "pi-env", "bin", $"pi-env-windows-{arch}", "pi-env.exe");
				CollectionAssert.AreEqual(
					SHA256.HashData(File.ReadAllBytes(Path.Combine(Path.GetDirectoryName(PiApp.Executable)!, daemon))),
					SHA256.HashData(File.ReadAllBytes(Path.Combine(copy, daemon))));
				var installed = new HootyRuntime(copy, folder);
				Assert.IsFalse(string.IsNullOrWhiteSpace(await HootyTests.Command(installed, "--version")));
				Step("Close window");
			}
			finally
			{
				// 关闭窗口保留后台。升级前用同一构建的 CLI 停止本次实例，释放旧包的文件。
				var log = Path.Combine(runtime.DataDirectory, "logs", "server.log");
				Step($"Stop local service (data={Directory.Exists(runtime.DataDirectory)}, log={File.Exists(log)})");
				if (Directory.Exists(runtime.DataDirectory)) await HootyTests.Command(runtime, "stop");
			}
			return new Version(version.Major, version.Minor, version.Build, version.Revision);
		}

		Assert.IsNull(Installed(), "Refusing to replace an existing installation");
		try
		{
			if (variant == AppVariant.Dev)
			{
				var first = await InstallAndOpen(Required("HOOTY_PREVIOUS_BUNDLE"));
				Assert.IsTrue(first < expected);
				File.WriteAllText(marker, "preserve");
			}
			Assert.AreEqual(expected, await InstallAndOpen(Required("HOOTY_BUNDLE")));
			if (variant == AppVariant.Dev) Assert.AreEqual("preserve", File.ReadAllText(marker));
		}
		finally
		{
			if (Installed() is { } installed)
			{
				Step("Uninstall");
				var result = await packages.RemovePackageAsync(installed.Id.FullName);
				if (result.ExtendedErrorCode is not null) throw new InvalidOperationException(result.ErrorText);
			}
		}
		Assert.IsNull(Installed());
		if (variant == AppVariant.Dev)
		{
			Assert.AreEqual("preserve", File.ReadAllText(marker));
			File.Delete(marker);
		}
		Step("Uninstall verified");
	}
}
