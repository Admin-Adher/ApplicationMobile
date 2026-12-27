import unittest
import v3_evidence as proof

EXAMPLE = b"""
BT_V3_start_open
BT_V3_sync_90_510_1890000000090_1890000000500_0
BT_V3_open_120_400_1890000000150_1890000000350_104
BT_V3_used_open
BT_TEST_CLOCK_draw_1890000000422
BT_TEST_CLOCK_decoded_1890000000430
BT_TEST_CLOCK_elements_1890000000440
BT_V3_start_compare
BT_V3_compare_560_980_1890000000580_1890000000930_69
BT_V3_used_compare
BT_TEST_CLOCK_second_1890000000980
BT_TEST_CLOCK_panel_1890000000990
BT_TEST_CLOCK_summary_1890000001000
BT_TEST_CLOCK_panel_1890000001010
BT_V3_sync_795_1620_1890000000800_1890000001600_0
"""
ROW = dict(direct=True,returned=True,ui_complete=True,ui_valid=True,timings_within_budget=True,
           result='common',open_partial=False,compare_partial=False,capture_checks=1,both_nonblank_ms=1200,
           open_total_ms=4999.9,compare_ms=2000)

class Evidence(unittest.TestCase):
    def test_same_response_stages_and_legacy_absence(self):
        old = proof.inspect(EXAMPLE)
        self.assertNotIn('auth_ms',old['open'])
        extended = EXAMPLE.replace(b'350_104',b'350_104_15_81').replace(b'930_69',b'930_69_120_80')
        info = proof.inspect(extended)
        self.assertTrue(proof.certify(ROW,info))
        for mode,values in [('open',(15,104,81,200,280)),('compare',(120,69,80,350,420))]:
            self.assertEqual(tuple(info[mode][k] for k in ('auth_ms','cf_ms','sign_ms','relay_ms','fetch_ms')),values)
            self.assertEqual(info[mode]['overlap_ms'],old[mode]['overlap_ms'])
    def test_untrusted_or_impossible_stages_are_never_valid(self):
        for suffix in [b'_42',b'_100_100',b'_0_private',b'_1_2_3',b'_-1_0',b'_1_12345678']:
            info=proof.inspect(EXAMPLE.replace(b'350_104',b'350_104'+suffix))
            self.assertFalse(proof.certify(ROW,info))
            self.assertNotIn('auth_ms',info['open'])
        self.assertFalse(proof.certify(ROW,proof.inspect(EXAMPLE.replace(b'500_0',b'500_0_1_1'))))
    def test_device_and_relay_overlap_even_if_sync_returns_last(self):
        info = proof.inspect(EXAMPLE)
        self.assertTrue(proof.certify(ROW,info))
        self.assertEqual(info['open']['overlap_ms'],200)
        self.assertEqual(info['compare']['overlap_ms'],130)
    def test_no_pass_on_flags_or_incomplete_views(self):
        for key,value in [('open_total_ms',5000),('compare_ms',5000),('compare_ms',float('nan')),
            ('error','read_failed'),('ui_valid',False),('returned',False),('open_partial',True),
            ('compare_partial',True),('capture_checks',0),('result','empty'),('both_nonblank_ms',-1)]:
            self.assertFalse(proof.certify(dict(ROW,**{key:value}),proof.inspect(EXAMPLE)))
    def test_rejects_missing_marker_and_duplicate_reads(self):
        for line in EXAMPLE.strip().splitlines():
            self.assertFalse(proof.certify(ROW,proof.inspect(EXAMPLE.replace(line,b''))),line)
            if line.startswith(b'BT_V3_') and b'_sync_' not in line:
                self.assertFalse(proof.certify(ROW,proof.inspect(EXAMPLE+line)),line)
    def test_invalid_span_or_nonconcurrent(self):
        for token,bad in [(b'795_1620',b'980_1880'),(b'1890000000800',b'1890000000930'),
                          (b'120_400',b'400_400'),(b'1890000000150',b'0'),
                          (b'350_104',b'350_-1'),(b'350_104',b'350_201'),
                          (b'580_189',b'250_189'),(b'69\n',b'-1\n')]:
            changed=EXAMPLE.replace(token,bad)
            self.assertNotEqual(EXAMPLE,changed)
            self.assertFalse(proof.certify(ROW,proof.inspect(changed)),token)
    def test_no_trust_in_nonmatching_or_private_text(self):
        for extra in (b'BT_V3_invalid',b'BT_V3_private=abc',b'BT_V3_sync_{url}'):
            info=proof.inspect(EXAMPLE+extra)
            self.assertFalse(proof.certify(ROW,info))
            self.assertNotIn('private',str(info))
        self.assertFalse(proof.certify(ROW,proof.inspect(b'')))
    def test_all_pairs_exactly_once(self):
        order=list(range(35,0,-1))
        self.assertTrue(proof.full_coverage(order,order[::-1]))
        for x in (order[:-1],order+[1],order[:-1]+[2],list(range(35))):
            self.assertFalse(proof.full_coverage(order,x))
            self.assertFalse(proof.full_coverage(x,order))
    def test_driver_requires_every_process_and_cold_build(self):
        import os
        from unittest.mock import patch
        import test_poll
        for cold,missing,count,expected in [('1',None,35,0),('0',None,35,6),('1',24,35,6),('1',None,34,6)]:
            with self.subTest(cold=cold,missing=missing,count=count),patch.dict(os.environ,QA_COLD_BUILD_CHECKED=cold):
                d=test_poll.Delayed(1.0)
                d.trace=lambda i: b'' if i==missing else EXAMPLE
                rc,rows=test_poll.Poll().exercise(d,count)
                self.assertEqual(rc,expected)
                self.assertEqual(sum(r['verified_v3'] for r in rows),count-int(missing is not None) if cold=='1' else 0)
