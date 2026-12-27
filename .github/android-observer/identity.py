"""One job only. Keep the ephemeral challenge, answers and private roster in memory."""
import os, json, time, urllib.parse, urllib.request, urllib.error


def request(action):
    if action not in ('reserve','ready') or os.environ.get('GITHUB_ACTIONS') != 'true':
        raise ValueError('invalid stage')
    url=os.environ['PROJECT'].rstrip('/')+'/functions/v1/'+os.environ['QA_CHECK']
    audience='urn:buildtrack:device:'+os.environ['GITHUB_RUN_ID']
    gh=urllib.request.Request(os.environ['ACTIONS_ID_TOKEN_REQUEST_URL']+'&audience='+urllib.parse.quote(audience,safe=''),headers={'Authorization':'bearer '+os.environ['ACTIONS_ID_TOKEN_REQUEST_TOKEN']})
    with urllib.request.urlopen(gh,timeout=12) as res:
        token=json.load(res)['value']
    body=json.dumps({'oidc':token,'op':action}).encode()
    anon=os.environ['PUBLIC_KEY']
    headers={'Content-Type':'application/json','Authorization':'Bearer '+anon,'apikey':anon}
    req=urllib.request.Request(url,data=body,headers=headers)
    with urllib.request.urlopen(req,timeout=45) as res:
        return json.load(res)


def save_scope(answer):
    # No credential or private roster in the build. Only the exact public
    # org gate is needed in the disposable bundle. Never write it to Git.
    from instrument_d1 import ORG
    if not isinstance(answer,dict) or set(answer) != {'ok','org'} or answer['ok'] is not True:
        raise ValueError('Wrong reservation')
    org=answer['org']
    if not isinstance(org,str) or not ORG.fullmatch(org):
        raise ValueError('Wrong scope')
    path=os.path.join(os.environ['RUNNER_TEMP'],'qa_d1_org')
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
    with os.fdopen(fd,'w') as stream:
        stream.write(org+'\n')


def reserve():
    # The reservation reply carries no test credential or private roster.
    deadline=time.monotonic()+360
    while time.monotonic()<deadline:
        try:
            answer=request('reserve')
            if os.environ.get('QA_D1_SCOPE')=='1':
                save_scope(answer)
                return
            if answer=={'ok':True}:
                return
        except Exception:
            pass
        time.sleep(8)
    raise SystemExit('Test reservation unavailable')


if __name__=='__main__':
    reserve()
