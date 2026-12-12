# Windows PowerShell; file-only. Never calls WindowsRecorder.Run or opens audio devices.
$ErrorActionPreference = 'Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'WindowsRecorder.cs')
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;

public static class CheckpointTest {
    private static void Require(bool value, string message) {
        if (!value) throw new Exception(message);
    }
    private static void Publish(MethodInfo method, string path, string value, Action duringRetry = null) {
        method.Invoke(null, new object[] {path, Encoding.UTF8.GetBytes(value), duringRetry});
    }
    public static void Run(Type recorder) {
        MethodInfo publish = recorder.GetMethod("PublishCheckpoint", BindingFlags.Static | BindingFlags.NonPublic);
        string dir = Path.Combine(Path.GetTempPath(), "checkpoint-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        string path = Path.Combine(dir, "recorder-checkpoint.json");
        string legacyTemp = path + ".tmp";
        try {
            File.WriteAllText(legacyTemp, "legacy");
            Publish(publish, path, "old");
            Require(File.ReadAllText(path) == "old", "initial publication failed");
            using (var held = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                bool originalFailed = false;
                try { File.Replace(legacyTemp, path, null); }
                catch (IOException) { originalFailed = true; }
                catch (UnauthorizedAccessException) { originalFailed = true; }
                Require(originalFailed && File.ReadAllText(legacyTemp) == "legacy" && File.ReadAllText(path) == "old",
                    "original File.Replace did not reproduce the stale checkpoint and leftover temp");
                Exception releaseFailure = null;
                var release = new Thread(() => {
                    try {
                        var clock = Stopwatch.StartNew();
                        while (Directory.GetFiles(dir, "recorder-checkpoint.json.*.tmp").Length == 0 &&
                            clock.ElapsedMilliseconds < 2500) Thread.Sleep(5);
                        Thread.Sleep(120); // Force at least one failed rename before releasing.
                        Require(File.ReadAllText(path) == "old", "published checkpoint changed while locked");
                    } catch (Exception ex) { releaseFailure = ex; }
                    finally { held.Dispose(); }
                });
                release.Start();
                int polls = 0;
                try { Publish(publish, path, "new", () => { polls++; }); }
                finally { release.Join(); }
                if (releaseFailure != null) throw releaseFailure;
                Require(polls > 1, "retry did not keep polling the capture callback");
            }
            Require(File.ReadAllText(path) == "new", "retry did not publish the new checkpoint");
            Require(Directory.GetFiles(dir, "recorder-checkpoint.json.*.tmp").Length == 0, "success left a temporary file");
            using (File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                var clock = Stopwatch.StartNew();
                bool blocked = false;
                try { Publish(publish, path, "uncommitted"); }
                catch (TargetInvocationException ex) {
                    blocked = ex.InnerException is IOException && ex.InnerException.Message.Contains("Windows error");
                }
                Require(blocked && clock.ElapsedMilliseconds >= 850 && clock.ElapsedMilliseconds < 4000,
                    "persistent collision was not reported within the retry budget");
                Require(File.ReadAllText(path) == "new", "failed publication changed the committed checkpoint");
                Require(Directory.GetFiles(dir, "recorder-checkpoint.json.*.tmp").Length == 0, "failure left a temporary file");
            }
            Require(File.ReadAllText(legacyTemp) == "legacy", "publisher modified another writer's temp file");
        } finally { Directory.Delete(dir, true); }
    }
}
'@
[CheckpointTest]::Run([MeetingWorkspace.WindowsRecorder])
Write-Output 'File-only checkpoint tests passed (initial publication, transient and persistent Windows sharing collisions)'
