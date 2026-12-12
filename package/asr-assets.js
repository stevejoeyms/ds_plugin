// Trusted release records, not remote runtime configuration. Update only after
// reviewing the official API digest and independently verifying archive bytes.
const hfRepo = 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17';
// HF commit: model SHA is the Git LFS oid; tokens SHA is over the verified Git blob payload.
const hfPinned = `${hfRepo}/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07`;
export const DEFAULT_MODELSCOPE_BASE =
  'https://modelscope.cn/models/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/master';
const model = Object.freeze({
  url: `${hfPinned}/model.int8.onnx`, size: 239233841,
  sha256: 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51',
});
const tokens = Object.freeze({
  url: `${hfPinned}/tokens.txt`, size: 315894,
  sha256: 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc',
});
const releaseBase = 'https://github.com/k2-fsa/sherpa-onnx';
// Plugin-owned prerelease hosting the same three assets as direct downloads (no 197 MB archive).
export const DEFAULT_RELEASE_BASE = 'https://github.com/stevejoeyms/dsh_package/releases/download/asr-sensevoice-int8-v1';
// An empty exeUrl marks a version with no direct CLI link; it is only obtainable through its archive.
function release(tag, githubAsset, archiveSize, archiveHash, exeSize, exeHash, exeUrl = '') {
  const stem = `sherpa-onnx-${tag}-win-x64-static`;
  const name = `${stem}.tar.bz2`;
  return Object.freeze({
    tag, model, tokens,
    archive: Object.freeze({
      name, url: `${releaseBase}/releases/download/${tag}/${name}`,
      provenance: `https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/assets/${githubAsset}`,
      size: archiveSize, sha256: archiveHash, member: `${stem}/bin/sherpa-onnx-offline.exe`,
    }),
    // SHA-256 computed on this member after verifying the official archive.
    exe: Object.freeze({ size: exeSize, sha256: exeHash, url: exeUrl }),
  });
}
export const TRUSTED_ASR_ASSETS = Object.freeze([
  release('v1.12.23', 340922037, 197526119, 'e9d3d9b097495b7a79ec8cbbc8c089a60069e318602fc11b276b6cb622227408',
    16198656, '9802051bf5d83ec7867105e105252989d06d08ed9666a8825bc829440fa7eb96', `${DEFAULT_RELEASE_BASE}/sherpa-onnx-offline.exe`),
  release('v1.12.21', 339455181, 197520320, '9b612520430ab8af243a0d9e4e633c157db74a72d08c8abb6af85209abba35ec',
    16198144, 'af804f8a272dca1af3ec48f9213ab77d46f8fc82ec0c0e198d13ee0812f18b40'),
]);
