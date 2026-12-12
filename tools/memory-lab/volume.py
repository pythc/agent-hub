"""Implicit context covariance. A standalone full-pool greedy DPP ordering."""
from bisect import bisect_right
from functools import lru_cache

import numpy as np
from scipy.linalg import solveh_banded


@lru_cache(maxsize=256)
def system(n):
    """Tridiagonal I+L and row norms of its inverse in O(n) space and time."""
    if n <= 0:
        raise ValueError('empty session')
    diag = np.full(n, 3.)
    diag[0] -= 1
    diag[-1] -= 1
    # Eliminate left to right. For i < j, G[i,j] = G[i+1,j]/pivot[i].
    pivots = diag.copy()
    left = np.ones(n)
    for i in range(1, n):
        pivots[i] -= 1. / pivots[i-1]
        left[i] += left[i-1] / pivots[i-1]**2
    diagonal = 1. / pivots
    for i in range(n-2, -1, -1):
        diagonal[i] += diagonal[i+1] / pivots[i]**2
    norms = diagonal * np.sqrt(left + left[::-1] - 1.)
    return np.stack((diag, -np.ones(n))), norms


def correlation(n, j):
    """One column of row_normalize(G) row_normalize(G)^T. Never materialize G."""
    if n == 1 and j == 0:
        return np.ones(1)
    band, norms = system(n)
    basis = np.zeros(n)
    basis[j] = 1.
    g = solveh_banded(band, basis, lower=True)
    return solveh_banded(band, g, lower=True) / (norms[j] * norms)


def volume_order(matrix, query, starts, k):
    similarity = (matrix @ query).astype(float)
    z = (similarity - similarity.mean()) / max(similarity.std(), 1e-12)
    pivots = np.ones(len(z))
    columns, result = [], []
    # Greedy log det of diag(exp(z/2)) C diag(exp(z/2)).
    # Each step considers all unselected rows. No input ordering or shortlist.
    for _ in range(min(k, len(z))):
        j = int(np.argmax(z + np.log(pivots)))
        result.append(j)
        z[j] = -np.inf
        sid = bisect_right(starts, j) - 1
        a = starts[sid]
        b = starts[sid+1] if sid+1 < len(starts) else len(z)
        v = correlation(b-a, j-a)
        for previous in columns:
            if previous[0] == a:
                t = previous[1]
                v -= t[j-a] * t
        v /= np.sqrt(pivots[j])
        columns.append((a, v))
        pivots[a:b] = np.maximum(pivots[a:b] - v*v, 1e-14)
    return result
