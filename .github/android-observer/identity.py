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


def reserve():
    # The reservation reply carries no test credential or project data.
    deadline=time.monotonic()+360
    while time.monotonic()<deadline:
        try:
            if request('reserve')=={'ok':True}:
                return
        except Exception:
            pass
        time.sleep(8)
    raise SystemExit('Test reservation unavailable')


if __name__=='__main__':
    reserve()
