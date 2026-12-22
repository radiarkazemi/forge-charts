import unittest,time
from forge_dev_gpt import *
class Tests(unittest.TestCase):
    def setUp(self):
        self.t=int(time.time())-10
        self.p={"source":"tv-forexcom","symbol":"XAUUSD","interval":"5m","bars":[[self.t,3600,3601,3599,3600.5,0]]}
    def test_exact(self): self.assertEqual(validate(self.p,"5")[0]["close"],3600.5)
    def test_wrong_source(self):
        self.p["source"]="iran-forexcom"
        with self.assertRaises(ValueError): validate(self.p,"5")
    def test_wrong_interval(self):
        with self.assertRaises(ValueError): validate(self.p,"60")
    def test_invalid_ohlc(self):
        self.p["bars"][0][2]=3590
        with self.assertRaises(ValueError): validate(self.p,"5")
    def test_stale(self):
        bars=validate(self.p,"5")
        self.assertTrue(result(bars,"5",self.t+601)["isStale"])
        self.assertFalse(result(bars,"5",self.t+10)["isStale"])
    def test_month(self):
        with self.assertRaises(ValueError): normalize("1M")
    def test_schema(self): self.assertIn(PREFIX+"/chart",schema()["paths"])
if __name__=="__main__": unittest.main()

