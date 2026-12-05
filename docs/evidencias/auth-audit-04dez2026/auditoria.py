import json, sys, urllib.request
from pathlib import Path
import psycopg
repo=Path('/home/openbot/OpenBot/Agents/agent-57ea88b9-582a-4b91-8b46-b0a9676ad7d7/robo-swing-trade-sinais-piloto')
sys.path.insert(0,str(repo/'fiscal'/'scripts'))
import supabase_env as env
envfile=repo/'fiscal'/'.env.local'
seg=env.db_url(envfile,repo)
params=env.parametros(seg,'nvdijjpgbuzacnnjqxbo')
url=env.ler_variavel(envfile,'SUPABASE_URL').rstrip('/')
anon=env.ler_variavel(envfile,'SUPABASE_ANON_KEY')
print('== auth settings (somente campos selecionados) ==')
if not url or not anon:
    print('settings: indisponivel (URL ou chave publica ausente)')
else:
    req=urllib.request.Request(url+'/auth/v1/settings', headers={'apikey':anon,'Accept':'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            data=json.load(r)
        print('http:', r.status)
        for k in ('disable_signup','mailer_autoconfirm','external_email_enabled','external_phone_enabled','external_anonymous_users_enabled'):
            if k in data:
                print(k+':', data[k])
        ext=data.get('external') or {}
        print('external.email:', ext.get('email'))
        print('external.phone:', ext.get('phone'))
        print('external.anonymous:', ext.get('anonymous'))
        print('external_keys:', sorted(ext.keys()))
    except Exception as e:
        print('settings_erro:', type(e).__name__)

print('== usuarios Auth (somente colunas seguras) ==')
with psycopg.connect(**params) as c:
    with c.cursor() as cur:
        cur.execute("""
          select id, email, email_confirmed_at, confirmed_at, created_at,
                 last_sign_in_at, banned_until, deleted_at, is_anonymous,
                 is_sso_user
          from auth.users order by created_at
        """)
        rows=cur.fetchall()
        print('total:', len(rows))
        for r in rows:
            uid,email,ec,cf,created,last,banned,deleted,anon_user,sso=r
            if email:
                local,_,domain=email.partition('@')
                masked=(local[:2]+'***@'+domain) if domain else '***'
            else:
                masked='(sem email)'
            print({
              'id_final': str(uid)[-8:],
              'email': masked,
              'email_confirmed_at': bool(ec),
              'confirmed_at': bool(cf),
              'created_at': created.isoformat() if created else None,
              'last_sign_in_at': last.isoformat() if last else None,
              'banned': banned is not None,
              'deleted': deleted is not None,
              'anonymous': bool(anon_user),
              'sso': bool(sso),
            })
        cur.execute("select count(*) from auth.identities")
        print('identities_total:', cur.fetchone()[0])
        cur.execute("""
          select provider, count(*) from auth.identities group by provider order by provider
        """)
        print('providers:', cur.fetchall())
