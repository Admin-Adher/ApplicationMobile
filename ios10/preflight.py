"""Public runner diagnostics. Never forward the identity or log claim values."""
import runpy, os, json, base64, sys, time
from pathlib import Path
assert not os.getenv('BT_RELAY')
api=runpy.run_path(str(Path(__file__).with_name('loopback.py')))
env=os.environ
def matches():
    run=env['GITHUB_RUN_ID']
    ref='refs/heads/ci/plan-webkit-checks'
    repo='Admin-Adher/ApplicationMobile'
    assert env['GITHUB_REF']==ref and env['GITHUB_REPOSITORY']==repo
    try:
        url=api['github_url'](run)
        raw=json.loads(api['raw'](url,None,env['ACTIONS_ID_TOKEN_REQUEST_TOKEN'],cap=32000))['value']
        assert isinstance(raw,str) and 0<len(raw)<12000
        a,b,c=raw.split('.')
        def read(s):
            return json.loads(base64.urlsafe_b64decode(s+'='*(-len(s)%4)))
        h=read(a)
        claims=read(b)
        exp=dict(aud='urn:buildtrack:webkit:'+run,iss='https://token.actions.githubusercontent.com',
                 ref=ref,repository=repo,event_name='push',run_id=run,run_attempt='1',
                 repository_visibility='public',sub='repo:'+repo+':ref:'+ref,sha=env['GITHUB_SHA'],
                 runner_environment='github-hosted', workflow_ref=repo+'/.github/workflows/webkit-network-check.yml@'+ref,
                 workflow_sha=env['GITHUB_SHA'])
        missing=[key for key,v in exp.items() if claims.get(key)!=v]
        if h.get('alg')!='RS256' or not h.get('kid'): missing.append('header')
        if not (claims['exp']>time.time() and time.time()-240<claims['iat']<time.time()+30):missing.append('clock')
        if missing:
            print('Different claim names',*missing)
            return False
        print('Identity envelope OK')
        return True
    except Exception as exc:
        print('Identity check failed',api['reason'](exc))
        return False

if not matches(): sys.exit(1)
