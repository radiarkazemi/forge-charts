"""Profile CAS tests: isolated synthetic accounts and a temporary SQLite DB.
Mongo integration uses mongomock and a barrier to force both writers to read
the same preimage, never a user database.
"""
import asyncio
import copy
import hashlib
import http.client
import json
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch
from http.server import ThreadingHTTPServer

import forge_dev_access as dev

FIXED = 1790000000000
USER = "synthetic-cas@example.invalid"
KEY = hashlib.sha256(USER.encode()).hexdigest()
SYNC = "a" * 64
OTHER = "b" * 64


def profile(*names):
    return {"version":1,"keys":{"fixtures":list(names)}}


class DevProfileCas(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.original = dev.DB_PATH
        dev.DB_PATH = str(Path(self.tmp.name) / "access.sqlite")
        self.clock = patch.object(dev,"now_ms",return_value=FIXED)
        self.clock.start()
        dev.init_db()
        with dev.db() as conn:
            conn.execute("INSERT INTO accounts(username,role,created_at) VALUES(?,?,?)",(USER,"admin",0))
            conn.execute("INSERT INTO accounts(username,role,created_at) VALUES(?,?,?)",("other@example.invalid","admin",0))
            self.token = dev.new_session(conn, USER)
            self.other_token = dev.new_session(conn, "other@example.invalid")
        self.server = ThreadingHTTPServer(("127.0.0.1",0),dev.Handler)
        self.thread = threading.Thread(target=self.server.serve_forever,daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown(); self.server.server_close(); self.thread.join()
        dev.DB_PATH = self.original
        self.clock.stop(); self.tmp.cleanup()

    def call(self, method, data=None, token=None, key=SYNC):
        conn=http.client.HTTPConnection("127.0.0.1",self.server.server_port,timeout=5)
        url="/v1/profile" + ("?accountKey="+KEY if method=="GET" else "")
        headers={"Authorization":"Bearer "+key,"X-Forge-Access": token or self.token,"Content-Type":"application/json"}
        conn.request(method,url,json.dumps(data) if data is not None else None,headers)
        res=conn.getresponse(); result=res.status,json.loads(res.read());conn.close();return result

    def put(self, expected, payload, **kw):
        return self.call("PUT",{"accountKey":KEY,"updatedAt":expected,"expectedUpdatedAt":expected,"payload":payload,**kw})

    def test_strict_create_concurrent_merge_and_legacy_gate(self):
        self.assertEqual(self.call("GET")[1],{"updatedAt":0,"payload":None,"casVersion":1})
        status, first = self.put(0,profile("base"))
        self.assertEqual(status,200); self.assertEqual(first["updatedAt"],FIXED)
        rev=first["updatedAt"]
        with ThreadPoolExecutor(max_workers=2) as pool:
            result=list(pool.map(lambda label: self.put(rev,profile("base",label)),["desktop","mobile"]))
        self.assertEqual(sorted(status for status,_ in result),[200,409])
        loser_index=next(i for i,(status,_) in enumerate(result) if status==409)
        conflict=result[loser_index][1]
        self.assertEqual(conflict["updatedAt"],FIXED+1)
        self.assertEqual(conflict["casVersion"],1)
        labels=set(conflict["payload"]["keys"]["fixtures"])|{["desktop","mobile"][loser_index]}
        status, last=self.put(conflict["updatedAt"],profile(*sorted(labels)))
        self.assertEqual((status,last["updatedAt"]),(200,FIXED+2))
        got=self.call("GET")[1]
        self.assertEqual(set(got["payload"]["keys"]["fixtures"]),{"base","desktop","mobile"})
        self.assertTrue(got["payload"]["_forgeCasRequired"])
        # Legacy client has no expected revision, even a future clock cannot
        # bypass strict mode after the first successful CAS.
        status,response=self.call("PUT",{"accountKey":KEY,"updatedAt":FIXED+99999,"payload":profile("stale")})
        self.assertEqual((status,response["error"]),(428,"reload_required"))
        self.assertEqual(self.call("GET")[1],got)
        self.assertEqual(self.call("GET",token=self.other_token)[0],403)
        self.assertEqual(self.call("GET",key=OTHER)[0],403)

    def test_legacy_compatibility_and_marker_cannot_be_forged(self):
        status, result=self.call("PUT",{"accountKey":KEY,"updatedAt":FIXED+9999,"payload":{**profile("old"),"_forgeCasRequired":True}})
        self.assertEqual((status,result["updatedAt"]),(200,FIXED))
        self.assertNotIn("_forgeCasRequired",self.call("GET")[1]["payload"])
        status, result=self.call("PUT",{"accountKey":KEY,"updatedAt":FIXED,"payload":profile("old","added")})
        self.assertEqual((status,result["updatedAt"]),(200,FIXED+1))
        status,_=self.call("PUT",{"accountKey":KEY,"updatedAt":FIXED,"payload":profile("stale")})
        self.assertEqual(status,409)
        self.assertEqual(self.put(0,profile("wrong-create"))[0],409)

    def test_invalid_expected_revisions_do_not_create(self):
        for expected in [None,True,"0",-1,3.5,2**53]:
            self.assertEqual(self.put(expected,profile("bad"))[0],400,expected)
        self.assertEqual(self.call("GET")[1]["updatedAt"],0)
        self.assertEqual(self.call("PUT",{"accountKey":KEY,"expectedUpdatedAt":0,"payload":profile("x")},token=self.other_token)[0],403)


try:
    import mongomock
    import forge_profile_sync as product
except ModuleNotFoundError:
    mongomock = None
    product = None

@unittest.skipIf(mongomock is None, "optional isolated Mongo test dependencies missing")
class MongoProfileCas(unittest.TestCase):
    def setUp(self):
        self.mock = mongomock.MongoClient().forge.profiles
        self.original = product.coll
        product.coll = lambda: self.mock
        self.burst = patch.object(product,"_ip_burst_ok",return_value=True)
        self.clock = patch.object(product.time,"time",return_value=FIXED/1000)
        self.burst.start(); self.clock.start()

    def tearDown(self):
        product.coll = self.original; self.burst.stop(); self.clock.stop()

    def call(self, expected, payload, sync=SYNC, legacy=False):
        data={"accountKey":KEY,"updatedAt":expected,"payload":payload}
        if not legacy: data["expectedUpdatedAt"]=expected
        class Request:
            headers={"Authorization":"Bearer "+sync}
            remote="127.0.0.1"
            async def read(self): return json.dumps(data).encode()
        response=asyncio.run(product.put_profile(Request()))
        return response.status,json.loads(response.body)

    def force_same_preimage(self, fns):
        barrier=threading.Barrier(2)
        original=self.mock.find_one
        local=threading.local()
        def find_one(*args,**kwargs):
            result=original(*args,**kwargs)
            if not getattr(local,"read",False):
                local.read=True
                barrier.wait(timeout=5)
            return result
        with patch.object(self.mock,"find_one",side_effect=find_one):
            with ThreadPoolExecutor(max_workers=2) as pool:
                results=[pool.submit(fn) for fn in fns]
                return [f.result(timeout=10) for f in results]

    def test_concurrent_initial_create_and_revision_merge(self):
        race=self.force_same_preimage([lambda:self.call(0,profile("desktop")),lambda:self.call(0,profile("mobile"))])
        self.assertEqual(sorted(status for status,_ in race),[200,409])
        loser=next(i for i,(status,_) in enumerate(race) if status==409)
        conflict=race[loser][1]
        both=set(conflict["payload"]["keys"]["fixtures"])|{["desktop","mobile"][loser]}
        self.assertEqual(self.call(conflict["updatedAt"],profile(*sorted(both)))[0],200)
        doc=self.mock.find_one({"_id":KEY})
        self.assertEqual(doc["updatedAt"],FIXED+1)
        race=self.force_same_preimage([
            lambda:self.call(FIXED+1,profile(*sorted(both|{"A"}))),
            lambda:self.call(FIXED+1,profile(*sorted(both|{"B"})))])
        self.assertEqual(sorted(status for status,_ in race),[200,409])
        loser=next(i for i,(status,_) in enumerate(race) if status==409)
        conflict=race[loser][1]
        self.assertEqual(conflict["updatedAt"],FIXED+2)
        final=set(conflict["payload"]["keys"]["fixtures"])|{["A","B"][loser]}
        self.assertEqual(self.call(FIXED+2,profile(*sorted(final)))[0],200)
        self.assertEqual(set(self.mock.find_one({"_id":KEY})["payload"]["keys"]["fixtures"]),{"desktop","mobile","A","B"})
        self.assertEqual(self.call(FIXED+999,profile("stale"),legacy=True)[0],428)
        self.assertEqual(self.call(FIXED+3,profile("bad"),sync=OTHER)[0],403)

    def test_product_legacy_and_invalid(self):
        self.assertEqual(self.call(None,profile("bad"))[0],400)
        status,result=self.call(FIXED+9999,{**profile("legacy"),"_forgeCasRequired":True},legacy=True)
        self.assertEqual((status,result["updatedAt"]),(200,FIXED))
        self.assertNotIn("_forgeCasRequired",self.mock.find_one({"_id":KEY})["payload"])
        self.assertEqual(self.call(FIXED,profile("legacy2"),legacy=True)[0],200)
        self.assertEqual(self.call(FIXED,profile("stale"),legacy=True)[0],409)

if __name__=="__main__": unittest.main()
