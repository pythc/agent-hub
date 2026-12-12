"""Run with python3 -m unittest -v from tools/memory-lab."""
import itertools
import unittest
from collections import Counter
from unittest.mock import patch

import numpy as np
from scipy.stats import hypergeom

from corpora import assemble, Block, Question, signature
from evaluate import evaluate, metrics
from retrievers import (TextIndex, VectorIndex, TurnIndex, best, path_smooth, rank_cdf,
                        turn_vectors, tail_order, SPARSE, VECTOR, TURN)
from summarize import interval
from spans import distinct
from audit import layout
from volume import correlation, volume_order, deferred_order
from pairs import trial
from score_reader import judge, records


class Separation(unittest.TestCase):
    def test_text_is_independent_and_never_pads_with_irrelevant_notes(self):
        for method in SPARSE:
            s = TextIndex(['青石学校', '绣球项目', 'park IN-77'], method)
            self.assertEqual(s.search('绣球'), [1])
            self.assertEqual(s.search('absent'), [])
            self.assertEqual(s.search('park', excluded=2), [])
        self.assertEqual(TextIndex(['a','b','c'],'recent').search('a', 2),[2,1])
        self.assertRaises(ValueError, TextIndex, ['a'], 'cosine')
        self.assertRaises(ValueError, VectorIndex, np.eye(2), [1,1], 'bm25')

    def test_no_fusion_or_golden_features(self):
        a = Block('x', ['pine', 'oak'], [Question('0','oak','type1',{1:1})])
        b = Block('x', ['pine', 'oak'], [Question('answer:oak','oak','type2',{0:2})])
        self.assertEqual(signature([a]), signature([b]))
        cache = dict(signature=signature([a]), docs=np.eye(2),
                     queries=np.array([[1.,0.]]), lengths=np.array([1,1]))
        for method in SPARSE + VECTOR + TURN:
            other = 'evaluate.TextIndex' if method in VECTOR + TURN else 'evaluate.VectorIndex'
            with patch(other, side_effect=RuntimeError('unexpected index')):
                first = next(evaluate('fixture',[a],method,cache))
                second = next(evaluate('fixture',[b],method,cache))
                self.assertEqual(first['order'],second['order'])
                self.assertEqual(first['order'][0],1 if method in SPARSE else 0)

    def test_ids_and_invalid_references(self):
        c = Counter()
        docs = [('answer_one','text'),('one','other')]
        b = assemble('set',docs,[('x','query','q',{'answer_one':1},None),
                                 ('y','q','q',{'unresolved':1},None),
                                 ('z','q','q',{'one':1},'refusal')],c)
        self.assertEqual(c, dict(total=3,scored=1,unresolved=1,refusal=1))
        self.assertEqual(b.docs,['text','other'])
        self.assertEqual(b.queries[0].gold,{0:1})
        self.assertRaises(ValueError, assemble, 'x', docs+docs, [], Counter())

    def test_masked_self_match_and_duplicate_chunks(self):
        x = np.array([[1.,0.],[1.,0.],[0.,1.],[-1.,0.]])
        for method in VECTOR:
            idx = VectorIndex(x,[2,1,1],method)
            q = np.array([1.,0.])
            self.assertEqual(set(idx.search(q)),{0,1,2})
            old = idx.search(q, excluded=0)
            self.assertEqual(old, [1,2])
            self.assertEqual(old, idx.search(q, excluded=0))
            np.testing.assert_array_equal(q,[1.,0.])

    def test_mask_must_precede_context_construction(self):
        idx = TurnIndex(np.eye(2),[1,1],(0,),'carry')
        with self.assertRaises(ValueError):
            idx.search(np.array([1.,0.]),excluded=1)


class Geometry(unittest.TestCase):
    def test_cdf_matches_exact_enumeration_and_scipy(self):
        for n in (3,7):
            for m in range(1,n+1):
                for j in range(1,min(3,m)+1):
                    thresholds = np.arange(n+1)
                    orders = [s[j-1] for s in itertools.combinations(range(1,n+1),m)]
                    expected = np.mean(np.array(orders)[:,None] <= thresholds, axis=0)
                    table = rank_cdf(n,m,j)
                    np.testing.assert_allclose(table,expected,atol=1e-12)
                    np.testing.assert_allclose(table,hypergeom.sf(j-1,n,m,thresholds),atol=1e-12)

    def test_single_chunk_reduces_to_plain_cosine(self):
        v = np.array([.4,.1,.9,.3,.2,.8],dtype=float)
        for depth in (1,3):
            self.assertEqual(tail_order(v,np.arange(6),np.ones(6,dtype=int),depth,5),
                             best(v,5))
        self.assertEqual(best(np.array([1.,1.,1.,1.]),2),[0,1])

    def test_tail_statistic_matches_brute_force(self):
        scores = np.array([.9,.82,.77,.75,.84,.81,.77,.68,.88])
        sizes = np.array([2,4,1,2])
        ids = np.repeat(np.arange(4),sizes)
        for depth in (1,3):
            value = []
            for i,m in enumerate(sizes):
                trials = min(m,depth)
                hits = sorted(scores[ids==i],reverse=True)[:trials]
                probs = [hypergeom.sf(j,len(scores),m,(scores>=s).sum()) for j,s in enumerate(hits)]
                value.append(min(probs)*trials)
            expected = np.argsort(value,kind='stable')
            np.testing.assert_array_equal(tail_order(scores,ids,sizes,depth,4),expected)

    def test_no_cross_session_contamination(self):
        for method in TURN:
            x = np.eye(8,dtype=np.float32)
            a = turn_vectors(x,np.ones(8,int),(0,4),method)
            x[:4] = -x[:4]
            b = turn_vectors(x,np.ones(8,int),(0,4),method)
            np.testing.assert_allclose(a[4:],b[4:])
            np.testing.assert_allclose(np.linalg.norm(a,axis=1),1.,atol=1e-6)

    def test_causal_inputs_cannot_see_later_turns(self):
        for method in ('turn','pair','fixed','carry','placebo'):
            data = np.eye(6,dtype=np.float32)
            before = turn_vectors(data,[1]*6,(0,),method)
            data[-1] = data[1]
            after = turn_vectors(data,[1]*6,(0,),method)
            np.testing.assert_allclose(before[:-1],after[:-1])

    def test_normalized_path_solver(self):
        x = np.eye(7)
        rng = np.random.default_rng(0)
        diff = np.diff(x,axis=0)
        expected = np.linalg.solve(x+diff.T@diff,x)
        expected /= np.linalg.norm(expected,axis=1,keepdims=True)
        for method in ('smooth','bridge'):
            np.testing.assert_allclose(path_smooth(x,method,rng),expected,atol=1e-6)
            np.testing.assert_array_equal(path_smooth(x[:1],method,rng),x[:1])


    def test_covariance_columns_and_pivots(self):
        for n in (1,2,3,7,21):
            x = np.eye(n)
            d = np.diff(x,axis=0)
            g = np.linalg.inv(x+d.T@d)
            g /= np.linalg.norm(g,axis=1,keepdims=True)
            np.testing.assert_allclose(np.stack([correlation(n,i) for i in range(n)]),g@g.T,
                                       rtol=1e-10,atol=1e-12)

    def test_conditional_volume_matches_full_determinant(self):
        x = np.eye(9)
        q = np.random.default_rng(41).normal(size=9)
        h = turn_vectors(x,[1]*9,(0,2,3),'smooth')
        z = h @ q
        w = np.exp((z-z.mean())/(2*z.std()))
        kernel = np.outer(w,w)*(h@h.T)
        chosen = []
        for _ in range(len(q)):
            def score(i):
                rows = chosen+[i]
                return np.linalg.slogdet(kernel[np.ix_(rows,rows)])[1]
            chosen.append(max(set(range(9))-set(chosen),key=score))
        self.assertEqual(volume_order(h,q,(0,2,3),12),chosen)
        self.assertEqual(volume_order(x,q,tuple(range(9)),4),best(q,4))
        self.assertEqual(len(set(volume_order(x,np.ones(9),(0,),20))),9)


class Measurement(unittest.TestCase):
    def test_pair_assignments_and_repeated_scenes(self):
        sessions, labels = trial()
        flat = [x for s in sessions for x in s]
        import re
        for i, row in enumerate(labels):
            first, second = row['sources']
            self.assertEqual(second==first+1, i%2==0)
            self.assertTrue(re.search(row['expected'],flat[first]+' '+flat[second]))
            self.assertFalse(re.search(row['expected'],flat[first]))
        self.assertEqual(len({x['text'] for x in labels}),24)

    def test_simple_gap_and_semantic_kernel(self):
        q = np.array([1.,0.])
        h = np.array([[1.,0.],[1.,0.],[1.,0.],[.99,.1]])
        self.assertEqual(deferred_order(h,q,(0,2),4),[0,2,1,3])
        self.assertEqual(volume_order(h,q,(0,2),4,'stationary')[:2],[0,2])
        self.assertEqual(volume_order(h,q,(0,2),4,'semantic')[:2],[0,3])
        self.assertEqual(volume_order(h,q,(0,2),4,'volume')[:2],[0,2])

    def test_run_credit_preserves_gaps_and_boundaries(self):
        self.assertEqual(layout({1,2},(0,2)),'separated')
        self.assertEqual(layout({1,2},(0,)),'adjacent')
        self.assertEqual(layout(set(range(6)),(0,)),'over_budget')
        self.assertEqual(distinct([0,1,2],{0,1,2},(0,2))['run_count'],2)
        r = distinct([0,1,2,4,5,6],{0,1,6},(0,))
        self.assertAlmostEqual(r['run_ndcg10'],(1+1/np.log2(7))/(1+1/np.log2(3)))
        self.assertEqual((r['run_count'],r['run_recall5'],r['run_all5']),(2,.5,0))

    def test_abstention_and_value_scoring(self):
        self.assertTrue(judge(None,'不知道。'))
        self.assertFalse(judge(None,'不知道，也许是 A'))
        self.assertTrue(judge('abc|def','ABC'))
        self.assertFalse(judge('abc|def','不知道'))

    def test_model_failures_remain_in_denominator(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        import json
        with TemporaryDirectory() as d:
            folder = Path(d)
            sample = dict(name='demo',docs=['x'],queries=['q'],selections={'literal':[[0]]})
            log = 'pending 2\nincomplete demo/0/agent\n{ completed: 1, failed: 1 }\n'
            r = dict(runId='r',modelId='mock',key='demo/0/literal',output='不知道',
                     ids=[0],calls=1,probes=[],bytes=1,retries=0,ms=1)
            (folder/'inputs.json').write_text(json.dumps([sample]))
            (folder/'labels.json').write_text(json.dumps({'demo':[dict(kind='negative',text='q',expected=None)]}))
            (folder/'responses.jsonl').write_text(json.dumps(r))
            (folder/'reader.log').write_text(log)
            with self.assertRaises(ValueError):
                list(records(folder))
            a,b = list(records(folder,True))
            self.assertTrue(a['correct'])
            self.assertTrue(b['failed'])
            self.assertFalse(b['correct'])
            (folder/'reader.log').write_text(log.replace('failed: 1','failed: 0'))
            with self.assertRaises(ValueError):
                list(records(folder,True))

    def test_partial_multisource(self):
        r = metrics([2,1],{1:1,0:1})
        self.assertEqual((r['recall5'],r['all5'],r['hit5'],r['mrr10']),(.5,0,1,.5))
        self.assertEqual(metrics([1,2],{1:2,2:1})['ndcg10'],1)
        self.assertRaises(ValueError,metrics,[1,1],{1:1})

    def test_interval_samples_whole_groups(self):
        n,lo,hi = interval(np.array([.4,-.4,.3,-.3]), ['a','a','b','b'])
        self.assertEqual((n,lo,hi),(2,0.,0.))
        with self.assertRaises(ValueError):
            interval([.1,.2],['a','a'])


if __name__ == '__main__':
    unittest.main()
