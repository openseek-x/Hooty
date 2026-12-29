// 仅供一次性 Windows runner 使用。测试从开始菜单入口启动签名后的真实安装包。
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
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
			var installed = new HootyRuntime(package.InstalledLocation.Path, folder);
			var command = installed.StartCommand();
			Step("Check installed runtime");
			Assert.IsTrue(File.Exists(command.FileName), "Missing installed Node");
			Assert.IsTrue(File.Exists(command.ArgumentList[0]), "Missing installed CLI");
			Assert.IsTrue(File.Exists(command.Environment["HOOTY_CHROMIUM_BIN"]), "Missing installed Chromium");
			await HootyTests.Command(installed, "--version");
			try
			{
				Step("Launch installed app");
				using var window = PiApp.LaunchPackaged(package.Id.FamilyName + "!Pi");
				Step("Wait for WebView2");
				HootyTests.WaitForHooty(window, variant.DisplayName);
				Step("Close window");
			}
			finally
			{
				// 关闭窗口保留后台。升级前用同一构建的 CLI 停止本次实例，释放旧包的文件。
				var log = Path.Combine(runtime.DataDirectory, "logs", "server.log");
				Step($"Stop local service (data={Directory.Exists(runtime.DataDirectory)}, log={File.Exists(log)})");
				// 只记录系统错误码和模块名。服务日志和启动输出可能包含登录链接。
				if (File.Exists(log))
				{
					var codes = File.ReadLines(log).TakeLast(60).SelectMany(line =>
						Regex.Matches(line, @"\b(E[A-Z_]{2,30}|[a-zA-Z]+Error|[\w.-]+\.(?:c?js|mjs|ts):\d+|[a-z]+Sync|esbuild|WindowsApps|node_modules|lstat|scandir|spawn|realpath|readlink|open|mkdir)\b")
							.Select(m => m.Value)).Distinct();
					Step($"Server diagnostics: {string.Join(" ", codes)}");
				}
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
