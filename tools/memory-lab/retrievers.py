"""Single-channel methods. Inputs are visible text or vectors, never relevance labels."""
import math
import re
from collections import Counter, defaultdict
from functools import lru_cache

import numpy as np
from volume import volume_order, deferred_order
from scipy.special import gammaln


SPARSE = ('literal', 'bm25')
VECTOR = ('cosine', 'tail1', 'tail3', 'erase', 'shared')
ALL = ('recent',) + SPARSE + VECTOR
WORD = re.compile(r'[a-z0-9]+|[\u3400-\u9fff]+|[^\W\d_]+', re.I)
HAN = re.compile(r'[\u3400-\u9fff]')


def tokenize(text):
    # Fixed, no external dictionary. Preserve numbers and stop words.
    for part in WORD.findall(text.lower()):
        if HAN.match(part):
            if len(part) == 1:
                yield part
            else:
                for j in range(len(part) - 1):
                    yield part[j:j+2]
        else:
            yield part


def best(scores, k):
    """Deterministic cutoff, including ties. -inf marks ineligible rows."""
    finite = np.flatnonzero(np.isfinite(scores))
    if len(finite) > k:
        boundary = np.partition(scores[finite], -k)[-k]
        finite = finite[scores[finite] >= boundary]
    return finite[np.argsort(-scores[finite], kind='stable')[:k]].tolist()


class TextIndex:
    def __init__(self, docs, method):
        if method not in SPARSE + ('recent',):
            raise ValueError(method)
        self.n = len(docs)
        self.method = method
        self.postings = {}
        if method == 'recent':
            return
        inv = defaultdict(list)
        lengths = []
        for i, text in enumerate(docs):
            tokens = Counter(tokenize(text))
            lengths.append(sum(tokens.values()))
            for term, tf in tokens.items():
                inv[term].append((i, tf))
        lengths = np.array(lengths)
        k1, b = 1.2, .75
        normalizer = k1 * (1 - b + b * lengths / max(1., lengths.mean()))
        for term, entries in inv.items():
            ids, tf = np.asarray(entries, dtype=np.int32).T
            if method == 'literal':
                weights = 1.
            else:
                idf = math.log((self.n + 1.) / (len(ids) + .5))
                weights = idf * (k1 + 1.) * tf / (tf + normalizer[ids])
            self.postings[term] = ids, weights

    def search(self, text, k=10, excluded=-1):
        if self.method == 'recent':
            return [i for i in reversed(range(self.n)) if i != excluded][:k]
        scores = np.zeros(self.n)
        for term in dict.fromkeys(tokenize(text)):
            if term in self.postings:
                ids, weight = self.postings[term]
                scores[ids] += weight
        # Do not fill remaining slots with zero-overlap material.
        scores[scores == 0] = -np.inf
        if excluded >= 0:
            scores[excluded] = -np.inf
        return best(scores, k)


def _log_choose(n, k):
    return gammaln(n + 1.) - gammaln(k + 1.) - gammaln(n - k + 1.)


@lru_cache(maxsize=384)
def rank_cdf(n, m, j):
    """CDF of rank of j-th success for a uniformly random m-subset of 1..n."""
    if not 1 <= j <= m <= n:
        raise ValueError('invalid order statistic')
    ranks = np.arange(j, n - m + j + 1, dtype=float)
    log_mass = _log_choose(ranks - 1, j - 1) + _log_choose(n - ranks, m - j)
    mass = np.exp(log_mass - log_mass.max())
    cdf = np.ones(n + 1)
    cdf[:j] = 0.
    cdf[j:j + len(mass)] = np.cumsum(mass) / mass.sum()
    return np.minimum(1., cdf)


def tail_order(scores, owners, lengths, depth, k):
    """Only order statistics of cosine ranks. No IDF, lexical weights or candidates."""
    n = len(scores)
    # rank = number >= score, so identical observations cannot win by input order.
    ranks = np.searchsorted(np.sort(scores), scores, side='left')
    ranks = n - ranks
    # Sort chunk rows by owner, then by rank.
    ordered = ranks[np.lexsort((ranks, owners))]
    starts = lengths.cumsum() - lengths
    trials = np.minimum(lengths, depth)
    p = np.ones(len(lengths))
    for length in np.unique(lengths):
        ids = np.flatnonzero(lengths == length)
        if length == 1:
            p[ids] = ordered[starts[ids]] / n
            continue
        for j in range(1, min(depth, length) + 1):
            table = rank_cdf(n, int(length), j)
            p[ids] = np.minimum(p[ids], table[ordered[starts[ids] + j - 1]])
    # Unclipped multiplicity-adjusted rank statistic, not a calibrated probability.
    return best(-p * trials, k)


class VectorIndex:
    def __init__(self, docs, lengths, method):
        if method not in VECTOR:
            raise ValueError(method)
        self.method = method
        self.docs = docs
        self.lengths = np.asarray(lengths, dtype=np.int64)
        self.owners = np.repeat(np.arange(len(lengths)), lengths)
        if len(docs) != len(self.owners) or np.any(self.lengths < 1):
            raise ValueError('invalid document segments')
        self.starts = self.lengths.cumsum() - self.lengths

    def search(self, query, k=10, excluded=-1):
        matrix, owners = self.docs, self.owners
        scores = matrix @ query
        if self.method == 'cosine':
            values = np.maximum.reduceat(scores, self.starts)
            if excluded >= 0:
                values[excluded] = -np.inf
            return best(values, k)
        if self.method in ('tail1', 'tail3'):
            if excluded < 0:
                return tail_order(scores, owners, self.lengths, int(self.method[-1]), k)
            legal = owners != excluded
            remap = np.delete(np.arange(len(self.lengths)), excluded)
            order = tail_order(scores[legal], owners[legal], self.lengths[remap],
                               int(self.method[-1]), k)
            return remap[order].tolist()
        # Both pursuit variants search the entire remaining vector space anew.
        # A document, including its other chunks, may only occupy one slot.
        keep = owners != excluded
        remaining = len(self.lengths) - int(excluded >= 0)
        result = []
        residual = query.copy()
        for _ in range(min(k, remaining)):
            scores[~keep] = -np.inf
            first = int(np.argmax(scores))
            selected = int(owners[first])
            result.append(selected)
            keep[self.starts[selected]:self.starts[selected] + self.lengths[selected]] = False
            if len(result) == min(k, remaining):
                break
            winner = matrix[first]
            if self.method == 'shared':
                similarities = matrix @ winner
                similarities[~keep] = -np.inf
                sibling = int(np.argmax(similarities))
                scale = np.clip(similarities[sibling], 0., 1.)
                direction = winner + matrix[sibling]
                residual -= scale * (residual @ direction) / max(direction @ direction, 1e-9) * direction
            else:
                residual -= (residual @ winner) * winner
            scores = matrix @ residual
        return result


# Causal turn representation experiments. A turn has only one indexed vector.
KERNELS = ('volume', 'stationary', 'semantic')
SNAPSHOT = ('scrambled', 'smooth', 'bridge', 'defer') + KERNELS
TURN = ('turn', 'pair', 'fixed', 'placebo', 'carry') + SNAPSHOT


def unit(x):
    return x / max(float(np.linalg.norm(x)), 1e-9)


def turn_vectors(chunks, lengths, starts, method):
    """Reset on raw session boundaries. Snapshot methods need all visible turns."""
    if method not in TURN:
        raise ValueError(method)
    if (not starts or starts[0] != 0 or list(starts) != sorted(set(starts))
            or starts[-1] >= len(lengths) or sum(lengths) != len(chunks)):
        raise ValueError('invalid turns')
    sums = np.add.reduceat(chunks, np.cumsum(lengths)-lengths, axis=0)
    raw = sums / np.maximum(np.linalg.norm(sums, axis=1, keepdims=True), 1e-9)
    if method == 'turn':
        return raw
    output = np.empty_like(raw)
    rng = np.random.default_rng(7191)
    if method in SNAPSHOT:
        for a, b in zip(starts, (*starts[1:], len(raw))):
            output[a:b] = path_smooth(raw[a:b], method, rng)
        return output
    boundaries = set(starts)
    for i, x in enumerate(raw):
        if i in boundaries:
            begin = i
            state = x
        elif method == 'pair':
            state = x + raw[i-1]
        else:
            if method == 'fixed':
                a = .5
            elif method == 'placebo':
                a = rng.random()
            else:
                similarities = raw[begin:i] @ x
                previous, controls = similarities[-1], similarities[:-1]
                a = (1. + (controls < previous).sum() + .5 * (controls == previous).sum()) / (
                    2. + len(controls))
            state = x + a * state
        output[i] = unit(state)
    return output


def path_smooth(x, method, rng):
    """Solve once per visible session. No query, gold, text features or second index."""
    from scipy.linalg import solveh_banded

    n = len(x)
    if n < 2:
        return x.copy()
    if method == 'scrambled':
        order = rng.permutation(n)
        x = x[order]
    fidelity = np.ones(n)
    if method == 'bridge' and n > 3:
        # The center is excluded from its own local agreement. Compare with the
        # other flanking similarities, treating equality as half a win.
        agreement = np.einsum('ij,ij->i', x[:-2], x[2:])
        values = np.sort(agreement)
        left = np.searchsorted(values, agreement, side='left')
        right = np.searchsorted(values, agreement, side='right')
        percentile = (left + right - 1) / (2 * (n - 3))
        fidelity[1:-1] = np.exp(1. - 2 * percentile)
    # Symmetric positive definite tridiagonal system, O(n * dimension).
    diagonal = fidelity + 2.
    diagonal[[0, -1]] -= 1.
    band = np.stack((diagonal, -np.ones(n)))
    out = solveh_banded(band, fidelity[:, None] * x, lower=True)
    out /= np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)
    if method == 'scrambled':
        out = out[np.argsort(order)]
    return out.astype(x.dtype)


class TurnIndex:
    def __init__(self, chunks, lengths, starts, method):
        self.method = method
        self.starts = tuple(starts)
        self.matrix = turn_vectors(chunks, lengths, starts, method)

    def search(self, query, k=10, excluded=-1):
        if excluded >= 0:
            raise ValueError('prepare only the permitted session first')
        if self.method == 'defer':
            return deferred_order(self.matrix, query, self.starts, k)
        if self.method in KERNELS:
            return volume_order(self.matrix, query, self.starts, k, self.method)
        return best(self.matrix @ query, k)
