using System;
using System.Diagnostics;
using System.ServiceProcess;
using Microsoft.Win32;

namespace DshMeeting {
    public static class VdiEnvironment {
        public static bool? HasCitrixAudioDriver() {
            try {
                using (var key = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\ctxad", false)) {
                    if (key != null) return true;
                }
                foreach (var svc in ServiceController.GetServices()) {
                    if (string.Equals(svc.ServiceName, "CtxAudioSrv", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(svc.ServiceName, "CtxTeamsSvc", StringComparison.OrdinalIgnoreCase)) {
                        return true;
                    }
                }
                return false;
            } catch {
                return null;
            }
        }

        public static bool? HasCitrixSession() {
            try {
                foreach (var svc in ServiceController.GetServices()) {
                    if (string.Equals(svc.ServiceName, "CitrixRDR", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(svc.ServiceName, "CtxHdxWebSocketService", StringComparison.OrdinalIgnoreCase)) {
                        if (svc.Status == ServiceControllerStatus.Running) return true;
                    }
                }
                string session = Environment.GetEnvironmentVariable("SESSIONNAME") ?? "";
                if (session.IndexOf("ICA", StringComparison.OrdinalIgnoreCase) >= 0) return true;
                return false;
            } catch {
                return null;
            }
        }

        public static bool? HasTeamsCitrixModule() {
            bool sawTeams = false;
            bool blocked = false;
            string[] names = new[] { "ms-teams", "Teams" };
            foreach (var name in names) {
                Process[] procs;
                try {
                    procs = Process.GetProcessesByName(name);
                } catch {
                    blocked = true;
                    continue;
                }
                foreach (var proc in procs) {
                    sawTeams = true;
                    try {
                        foreach (ProcessModule mod in proc.Modules) {
                            string modName = mod.ModuleName ?? "";
                            if (modName.IndexOf("CtxWsApi", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                modName.IndexOf("MsTeamsPluginCitrix", StringComparison.OrdinalIgnoreCase) >= 0) {
                                return true;
                            }
                        }
                    } catch {
                        blocked = true;
                    } finally {
                        proc.Dispose();
                    }
                }
            }
            if (!sawTeams || blocked) return null;
            return false;
        }

        private static string BoolJson(bool? v) {
            return v.HasValue ? (v.Value ? "true" : "false") : "null";
        }

        public static string InspectJson() {
            return "{\"citrixAudioDriver\":" + BoolJson(HasCitrixAudioDriver()) +
                ",\"teamsCitrixModule\":" + BoolJson(HasTeamsCitrixModule()) +
                ",\"citrixSession\":" + BoolJson(HasCitrixSession()) + "}";
        }
    }
}
