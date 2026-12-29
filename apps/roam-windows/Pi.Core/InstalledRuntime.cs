using System.IO.Compression;
using System.Security.Cryptography;

namespace Pi.Core;

/// <summary>从已签名的 MSIX 读取运行包。只有默认实例会展开它，用户数据留在原来的实例目录。</summary>
public static class InstalledRuntime
{
	public static string Prepare(string archive, string cache, CancellationToken cancellation)
	{
		cancellation.ThrowIfCancellationRequested();
		using var source = File.OpenRead(archive);
		string key = Convert.ToHexString(SHA256.HashData(source))[..24];
		source.Position = 0;
		using var zip = new ZipArchive(source, ZipArchiveMode.Read);
		string target = Path.Combine(cache, $"hooty-{key}");
		Directory.CreateDirectory(cache);
		RejectLink(cache);
		if (!Directory.Exists(target))
		{
			// 同卷临时目录。并发启动的窗口只能看到完整副本，先完成的窗口负责发布。
			string staging = Path.Combine(cache, $"staging-{Guid.NewGuid():N}");
			try
			{
				zip.ExtractToDirectory(staging);
				cancellation.ThrowIfCancellationRequested();
				try
				{
					Directory.Move(staging, target);
					return target;
				}
				catch (IOException) when (Directory.Exists(target))
				{
					// 另一个窗口已发布，和正常复用一样校验它。
				}
			}
			finally
			{
				if (Directory.Exists(staging)) Directory.Delete(staging, recursive: true);
			}
		}

		// 缓存由当前用户可写，不能只靠目录名信任其中的可执行文件、脚本或新增的 DLL。
		RejectLink(target);
		int count = 0;
		foreach (string path in Directory.EnumerateFileSystemEntries(target, "*", SearchOption.AllDirectories))
		{
			cancellation.ThrowIfCancellationRequested();
			RejectLink(path);
			if (Directory.Exists(path)) continue;
			string name = Path.GetRelativePath(target, path).Replace(Path.DirectorySeparatorChar, '/');
			var entry = zip.GetEntry(name) ?? throw new InvalidDataException($"Unexpected file: {name}");
			using var file = File.OpenRead(path);
			using var original = entry.Open();
			if (file.Length != entry.Length || !SHA256.HashData(file).AsSpan().SequenceEqual(SHA256.HashData(original)))
				throw new InvalidDataException($"Changed runtime file: {name}");
			count++;
		}
		if (count != zip.Entries.Count(entry => entry.Name.Length > 0))
			throw new InvalidDataException("Missing runtime files");
		return target;
	}

	static void RejectLink(string path)
	{
		if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
			throw new UnauthorizedAccessException($"Redirected runtime path: {path}");
	}
}
