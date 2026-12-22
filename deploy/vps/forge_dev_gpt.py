"""Isolated dev-only, read-only FOREXCOM XAUUSD chart adapter."""
import datetime
import json
import math
import os
import threading
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = "https://forgechart.ir/market-api/ohlc/"
PREFIX = "/dev/api/forge-gpt"
INTERVALS = {"1":"1m","5":"5m","15":"15m","30":"30m","60":"1h","240":"4h","1D":"1d"}
ALIASES = {v:k for k,v in INTERVALS.items()}
CACHE = {}
LOCK = threading.Lock()
FETCH = threading.BoundedSemaphore(2)

def iso(ts):
    return datetime.datetime.fromtimestamp(ts, datetime.timezone.utc).isoformat().replace("+00:00","Z")

def normalize(raw):
    if raw in INTERVALS: return raw
    if raw in ALIASES: return ALIASES[raw]
    raise ValueError("Unsupported interval. Use 1, 5, 15, 30, 60, 240 or 1D.")

def validate(p, interval):
    if not isinstance(p,dict) or p.get("source") != "tv-forexcom" or p.get("symbol") != "XAUUSD" or p.get("interval") != INTERVALS[interval] or p.get("detail"):
        raise ValueError("Exact FOREXCOM source unavailable")
    bars = {}
    for row in p.get("bars", []):
        try:
            t,o,h,l,c = map(float,row[:5])
            v = float(row[5]) if len(row)>5 else 0.0
            if t >= 1e12: t /= 1000
            if not all(map(math.isfinite,(t,o,h,l,c,v))) or not 0<t<=time.time()+60 or min(o,h,l,c)<=0 or h<max(o,c) or l>min(o,c) or h<l: continue
            t=int(t)
            bars[t]={"time":iso(t),"unix":t,"open":o,"high":h,"low":l,"close":c,"volume":v}
        except (ValueError,TypeError,IndexError,OverflowError,OSError): continue
    if not bars: raise ValueError("No valid candles from FOREXCOM")
    return [bars[t] for t in sorted(bars)]

def load(interval,limit):
    with LOCK:
        hit=CACHE.get(interval)
        if hit and time.monotonic()-hit[0]<10 and len(hit[1])>=limit: return hit[1][-limit:]
    if not FETCH.acquire(timeout=2): raise RuntimeError("Busy")
    try:
        # Fixed origin, exact venue; no user-controlled network destination.
        url=BASE+"?"+urllib.parse.urlencode({"symbol":"XAUUSD","interval":interval,"limit":max(100,limit),"exchange":"FOREXCOM","compat":"forge"})
        req=urllib.request.Request(url,headers={"Accept":"application/json","User-Agent":"Forge-dev-readonly/1.0"})
        with urllib.request.urlopen(req,timeout=12) as res:
            data=res.read(2_000_001)
        if len(data)>2_000_000: raise ValueError("Response too large")
        bars=validate(json.loads(data),interval)
        with LOCK: CACHE[interval]=(time.monotonic(),bars)
        return bars[-limit:]
    finally: FETCH.release()

def result(bars,interval,now=None):
    now=time.time() if now is None else now
    last=bars[-1]; age=round(now-last["unix"])
    seconds=86400 if interval=="1D" else int(interval)*60
    high=max(b["high"] for b in bars); low=min(b["low"] for b in bars)
    change=last["close"]-bars[0]["open"]
    up=sum(b["close"]>=b["open"] for b in bars)
    return {"symbol":"FOREXCOM:XAUUSD","interval":interval,"count":len(bars),"bars":bars,
            "source":"forge-market-api:tv-forexcom","lastBarTime":last["time"],"dataAgeSeconds":age,
            "isStale":not -60<=age<=max(180,2*seconds),
            "brief":{"last":last,"windowHigh":high,"windowLow":low,"changePoints":round(change,6),
                     "changePercent":round(100*change/bars[0]["open"],4),
                     "closePosition":round((last["close"]-low)/(high-low),4) if high>low else 0.5,
                     "upCloses":up,"downCloses":len(bars)-up,
                     "note":"Candle opening timestamp, not last-tick timestamp. Not a trade instruction."}}

def schema():
    return {"openapi":"3.1.0","info":{"title":"Forge Dev read-only gold candles","version":"1.0.0",
             "description":"Exact FOREXCOM XAUUSD only. Candle age refers to open time; never infer execution prices."},
            "servers":[{"url":"https://forgechart.ir"}],"paths":{PREFIX+"/chart":{"get":{
            "operationId":"getForgeDevChart","parameters":[
            {"name":"symbol","in":"query","required":True,"schema":{"type":"string","enum":["FOREXCOM:XAUUSD","XAUUSD"]}},
            {"name":"interval","in":"query","schema":{"type":"string","default":"5","enum":list(INTERVALS)}},
            {"name":"limit","in":"query","schema":{"type":"integer","minimum":1,"maximum":300,"default":80}}],
            "responses":{"200":{"description":"Exact venue candles and freshness","content":{"application/json":{"schema":{"type":"object","required":["symbol","interval","count","bars","source","lastBarTime","dataAgeSeconds","isStale"],"properties":{
            "symbol":{"type":"string"},"interval":{"type":"string"},"count":{"type":"integer"},"source":{"type":"string"},
            "lastBarTime":{"type":"string"},"dataAgeSeconds":{"type":"integer"},"isStale":{"type":"boolean"},
            "bars":{"type":"array","items":{"type":"object","properties":{"time":{"type":"string"},"unix":{"type":"integer"},"open":{"type":"number"},"high":{"type":"number"},"low":{"type":"number"},"close":{"type":"number"},"volume":{"type":"number"}}}},
            "brief":{"type":"object"}}}}}},"400":{"description":"Invalid input"},"503":{"description":"Exact source unavailable"}}}}}}

class Handler(BaseHTTPRequestHandler):
    def send_json(self,status,payload):
        data=json.dumps(payload,allow_nan=False,separators=(",",":")).encode()
        self.send_response(status); self.send_header("Content-Type","application/json")
        self.send_header("Cache-Control","no-store"); self.send_header("Content-Length",str(len(data)))
        self.end_headers(); self.wfile.write(data)
    def do_GET(self):
        try:
            u=urllib.parse.urlsplit(self.path)
            if u.path==PREFIX+"/openapi.json": return self.send_json(200,schema())
            if u.path==PREFIX+"/health": return self.send_json(200,{"ok":True,"service":"forge-dev-gpt"})
            if u.path!=PREFIX+"/chart": return self.send_json(404,{"detail":"Not found"})
            q=urllib.parse.parse_qs(u.query,max_num_fields=8)
            symptom=q.get("symbol",[""])[0].strip().upper()
            if symptom not in ("XAUUSD","FOREXCOM:XAUUSD"): raise ValueError("Only FOREXCOM:XAUUSD is supported")
            interval=normalize(q.get("interval",["5"])[0])
            limit=int(q.get("limit",["80"])[0])
            if not 1<=limit<=300: raise ValueError("Limit must be 1-300")
        except ValueError as exc: return self.send_json(400,{"detail":str(exc)})
        try:
            bars=load(interval,limit)
            return self.send_json(200,result(bars,interval))
        except Exception as exc:
            self.log_error("Exact source unavailable: %s",type(exc).__name__)
            return self.send_json(503,{"detail":"Exact FOREXCOM candles temporarily unavailable","source":"unavailable"})
    def do_POST(self): self.send_json(405,{"detail":"Read-only"})
    do_PUT=do_PATCH=do_DELETE=do_POST

if __name__=="__main__":
    ThreadingHTTPServer(("127.0.0.1",int(os.environ.get("FORGE_DEV_GPT_PORT","8793"))),Handler).serve_forever()

