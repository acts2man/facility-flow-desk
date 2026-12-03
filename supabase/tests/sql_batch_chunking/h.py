"""Tiny harness: one call = one fresh connection = one simple-protocol Query message = one implicit transaction (what a connector call is assumed to be)."""
import psycopg2, time, os
SOCK = os.environ.get("PGSOCK", "/tmp/pgs"); PORT = int(os.environ.get("PGPORT", "55600"))
def conn(db="t", user="sbadmin"):
    c = psycopg2.connect(host=SOCK, port=PORT, dbname=db, user=user); c.autocommit = True; return c
def call(sql, db="t", user="sbadmin", c=None):
    """returns dict(ok, rows, msg, code, secs, errbytes). Never raises."""
    own = c is None
    c = c or conn(db, user); t = time.time()
    try:
        cur = c.cursor(); cur.execute(sql)
        rows = cur.fetchall() if cur.description else []
        return dict(ok=True, rows=rows, msg=None, code=None, secs=time.time() - t, errbytes=0)
    except psycopg2.Error as e:
        pe = e.pgerror or str(e)
        return dict(ok=False, rows=[], msg=(e.diag.message_primary or str(e)), code=e.pgcode, secs=time.time() - t, errbytes=len(pe.encode()), full=pe)
    finally:
        if own: c.close()
def q(sql, **k):
    r = call(sql, **k)
    if not r["ok"]: raise RuntimeError(r["msg"])
    return r["rows"]
