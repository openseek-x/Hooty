using System.IO.Compression;
using Pi.Core;

namespace Pi.Core.Tests;

[TestClass]
public sealed class InstalledRuntimeTests
{
	[TestMethod]
	public async Task ConcurrentWindowsUseOneCompleteCopyAndRejectDamagedFiles()
	{
		using var test = new Fixture();
		var copies = await Task.WhenAll(Task.Run(test.Prepare), Task.Run(test.Prepare));
		Assert.AreEqual(copies[0], copies[1]);
		string node = Path.Combine(copies[0], "runtime", "node.exe");
		Assert.AreEqual("node", File.ReadAllText(node));
		Assert.AreEqual(copies[0], test.Prepare());
		string extra = Path.Combine(copies[0], "runtime", "extra.dll");
		File.WriteAllText(extra, "extra");
		Assert.ThrowsExactly<InvalidDataException>(() => test.Prepare());
		File.Delete(extra);
		File.WriteAllText(node, "fake");
		Assert.ThrowsExactly<InvalidDataException>(() => test.Prepare());
		File.Delete(node);
		Assert.ThrowsExactly<InvalidDataException>(() => test.Prepare());
	}

	[TestMethod]
	public void ChangedPayloadGetsItsOwnCopyAndExtractionCannotEscapeTheCache()
	{
		using var test = new Fixture();
		string first = test.Prepare();
		using (var zip = ZipFile.Open(test.Zip, ZipArchiveMode.Update))
		{
			using var writer = new StreamWriter(zip.CreateEntry("runtime/added").Open());
			writer.Write("new");
		}
		string second = test.Prepare();
		Assert.AreNotEqual(first, second);
		Assert.IsFalse(File.Exists(Path.Combine(first, "runtime", "added")));
		Assert.AreEqual("new", File.ReadAllText(Path.Combine(second, "runtime", "added")));
		using (var zip = ZipFile.Open(test.Zip, ZipArchiveMode.Update))
			zip.CreateEntry("../escape");
		Assert.ThrowsExactly<IOException>(() => test.Prepare());
		Assert.AreEqual(2, Directory.GetFileSystemEntries(test.Cache).Length);
	}

	sealed class Fixture : IDisposable
	{
		readonly DirectoryInfo root = Directory.CreateTempSubdirectory("hooty-msix-");
		public string Zip => Path.Combine(root.FullName, "runtime.zip");
		public string Cache => Path.Combine(root.FullName, "LocalCache");

		public Fixture()
		{
			string runtime = root.CreateSubdirectory("runtime").FullName;
			File.WriteAllText(Path.Combine(runtime, "node.exe"), "node");
			ZipFile.CreateFromDirectory(runtime, Zip, CompressionLevel.Fastest, includeBaseDirectory: true);
		}

		public string Prepare() => InstalledRuntime.Prepare(Zip, Cache, CancellationToken.None);
		public void Dispose() => root.Delete(recursive: true);
	}
}
