import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const nativeEnvCs = fileURLToPath(new URL('./native/VdiEnvironment.cs', import.meta.url));

/**
 * Pure, cross-platform evaluator for virtualization / HDX audio-bypass evidence.
 * Keeps `null` distinct from `false` because non-admin processes may be blocked
 * from inspecting Teams' loaded modules.
 */
export function assessCaptureEnvironment(evidence = {}, runtime = {}) {
  const citrixAudioDriver = evidence.citrixAudioDriver ?? null;
  const teamsCitrixModule = evidence.teamsCitrixModule ?? null;
  const citrixSession = evidence.citrixSession ?? null;

  const hasCitrix = Boolean(citrixAudioDriver || citrixSession || teamsCitrixModule);
  const vdiProvider = hasCitrix
    ? 'citrix'
    : (citrixAudioDriver === false && citrixSession === false && teamsCitrixModule === false)
      ? 'none'
      : 'unknown';

  const vdiHdxOptimized = teamsCitrixModule === true
    ? true
    : (vdiProvider === 'none' || (citrixAudioDriver === false && teamsCitrixModule === false))
      ? false
      : null;

  const sysSilentDurationMs = Number(runtime.sysSilentDurationMs) || 0;
  const sysNonSilentPackets = Number(runtime.sysNonSilentPackets) || 0;
  const micActive = Boolean(runtime.micActive);
  const bridgeHealthy = Boolean(runtime.bridgeHealthy);

  let bypassAssessment = 'unknown';
  if (vdiHdxOptimized === true && sysNonSilentPackets === 0 && sysSilentDurationMs >= 20000 && micActive && !bridgeHealthy) {
    bypassAssessment = 'corroborated';
  } else if (hasCitrix && (teamsCitrixModule === true || (citrixAudioDriver === true && sysNonSilentPackets === 0 && sysSilentDurationMs >= 20000))) {
    bypassAssessment = 'suspected';
  }

  return {
    vdiProvider,
    vdiHdxOptimized,
    hdxEvidence: { citrixAudioDriver, teamsCitrixModule, citrixSession },
    systemCaptureSource: bridgeHealthy ? 'endpoint' : 'vdi',
    bypassAssessment,
  };
}

export function shouldWarnVdiHdxBypass(assessment, runtime = {}) {
  if (!assessment || runtime.bridgeHealthy) return false;
  const sysNonSilentPackets = Number(runtime.sysNonSilentPackets) || 0;
  const sysSilentDurationMs = Number(runtime.sysSilentDurationMs) || 0;
  if (sysNonSilentPackets > 0 || sysSilentDurationMs < 20000) return false;
  if (assessment.bypassAssessment === 'corroborated') return true;
  return assessment.bypassAssessment === 'suspected' && Boolean(runtime.micActive);
}

let cachedEnv = null;
let inflightEnv = null;

/**
 * Best-effort read-only Windows environment probe via PowerShell + VdiEnvironment.cs.
 * Cached per process so ordinary PCs do not pay repeated PowerShell startup cost.
 * Never throws; returns unknown/null fields on non-Windows or timeout.
 */
export function inspectVdiEnvironment({ signal, timeoutMs = 4000, force = false } = {}) {
  if (!force && cachedEnv) return Promise.resolve(cachedEnv);
  if (process.platform !== 'win32') {
    cachedEnv = assessCaptureEnvironment({
      citrixAudioDriver: false,
      teamsCitrixModule: false,
      citrixSession: false,
    });
    return Promise.resolve(cachedEnv);
  }
  if (!force && inflightEnv) return inflightEnv;
  const ps = [
    `$ErrorActionPreference = 'Stop'`,
    `Add-Type -Path '${nativeEnvCs.replace(/'/g, "''")}'`,
    `[DshMeeting.VdiEnvironment]::InspectJson()`,
  ].join('; ');
  const p = new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      { timeout: timeoutMs, windowsHide: true, signal },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(assessCaptureEnvironment());
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim());
          cachedEnv = assessCaptureEnvironment(parsed);
          resolve(cachedEnv);
        } catch {
          resolve(assessCaptureEnvironment());
        }
      });
  }).finally(() => { inflightEnv = null; });
  inflightEnv = p;
  return p;
}
