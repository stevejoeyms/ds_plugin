"""Legacy right-sidebar HTTP probe. Current acceptance: ui-workspace-e2e.mjs."""
import argparse, http.cookiejar, json, re, urllib.request, urllib.error
from pathlib import Path
from urllib.parse import urlsplit

parser = argparse.ArgumentParser()
parser.add_argument('host_log', type=Path)
parser.add_argument('--transcript', type=Path)
parser.add_argument('--wav', type=Path)
parser.add_argument('--prepare', action='store_true')
parser.add_argument('--status', action='store_true')
parser.add_argument('--transcribe', action='store_true')
parser.add_argument('--result', type=Path)
parser.add_argument('--timeout', type=int, default=135, choices=range(1, 901), metavar='SECONDS')
args = parser.parse_args()
if sum(bool(x) for x in (args.transcript, args.prepare, args.status)) > 1:
    parser.error('--transcript, --prepare and --status are mutually exclusive')
if args.transcribe and not args.wav:
    parser.error('--transcribe needs --wav')
if args.transcribe and args.transcript:
    parser.error('--transcribe cannot be combined with --transcript')
match = re.search(r'^dsh web: (http://127\.0\.0\.1:\d+/\?\S+)$', args.host_log.read_text(encoding='utf-8'), re.M)
if not match:
    raise SystemExit('No official isolated host launch URL in log')
url = match[1]
origin = 'http://' + urlsplit(url).netloc
path = '/api/meeting-workspace/process'
agent = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

def request(opener, target, body=None):
    headers = {'Origin': origin, 'Referer': origin + '/'}
    if body is not None:
        headers['Content-Type'] = 'application/json'
    try:
        with opener.open(urllib.request.Request(target, body, headers), timeout=args.timeout) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()

status, _ = request(agent, url)
print('official_bootstrap_status:', status)
assert status == 200
payload = json.dumps(dict(type='client-request', method='meeting-workspace/process', rpcId='local-smoke', payload=dict(kind='text', data=''))).encode()
unauthorized, _ = request(urllib.request.build_opener(), origin + path, payload)
status, body = request(agent, origin + path, payload)
print('unauthenticated_rpc_status:', unauthorized)
print('authenticated_rpc_status:', status)
assert unauthorized == 401
assert status == 200, 'Installed plugin route did not answer'
reply = json.loads(body)
assert reply['rpcId'] == 'local-smoke' and reply['result']['ok'] is False
print('plugin_validation_code:', reply['result']['error']['code'])
def rpc(method, payload, rid):
    body = json.dumps(dict(type='client-request', method=method, rpcId=rid, payload=payload)).encode()
    code, raw = request(agent, origin + '/api/' + method, body)
    assert code == 200, f'Unexpected {method} status: {code}'
    return json.loads(raw)['result']

if args.status:
    state = rpc('meeting-workspace/status', {}, 'local-status')
    print('speech_status:', json.dumps(state.get('value') or state.get('error'), ensure_ascii=False))

if args.prepare:
    method = 'meeting-workspace/prepare'
    payload = json.dumps(dict(type='client-request', method=method, rpcId='local-prepare', payload={})).encode()
    status, body = request(agent, origin + '/api/' + method, payload)
    assert status == 200, f'Unexpected prepare status: {status}'
    result = json.loads(body)['result']
    print('speech_preparation:', result['value']['phase'] if result['ok'] else result['error']['message'])
    if not result['ok']:
        raise SystemExit(2)
if args.transcribe:
    if not args.wav:
        raise SystemExit('--transcribe needs --wav')
    import base64
    method = 'meeting-workspace/transcribe'
    result = rpc(method, dict(kind='audio', filename=args.wav.name,
                              data=base64.b64encode(args.wav.read_bytes()).decode('ascii')), 'local-transcribe')
    if not result['ok']:
        print('transcribe_error:', result['error']['message'])
        raise SystemExit(2)
    text = result['value']['transcript']
    if args.result:
        with args.result.open('x', encoding='utf-8') as output:
            output.write(text + '\n')
    print('transcribe_ok_chars:', len(text))
    print(text[:500])
    raise SystemExit(0)
if args.transcript or args.wav:
    import base64
    fixture = args.transcript or args.wav
    data = fixture.read_text(encoding='utf-8') if args.transcript else base64.b64encode(fixture.read_bytes()).decode('ascii')
    mode = 'text' if args.transcript else 'audio'
    payload = json.dumps(dict(type='client-request', method='meeting-workspace/process', rpcId='local-operation', payload=dict(kind=mode, data=data, filename=fixture.name))).encode()
    status, body = request(agent, origin + path, payload)
    assert status == 200, f'Unexpected operation status: {status}'
    result = json.loads(body)['result']
    if not result['ok']:
        print('operation_error:', result['error']['message'])
        raise SystemExit(2)
    if args.result:
        with args.result.open('x', encoding='utf-8') as output:
            json.dump(result['value'], output, ensure_ascii=False, indent=2)
    print('operation_ok:', mode)
