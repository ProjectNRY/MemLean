"""Optional independent check. Run at the repo root after npm run build, with SciPy available."""

from fractions import Fraction
import json
import subprocess

import numpy as np
from scipy.optimize import linprog


def normalized_bounds(ranges, edges):
    """Use total mass exactly one, solving separately for each extremum."""
    n = len(ranges)
    worlds = np.arange(2**n)
    atoms = ((worlds[None, :] >> np.arange(n)[:, None]) & 1).astype(float)
    matrix, rhs = [], []
    for atom, (lo, hi) in zip(atoms, ranges):
        matrix.extend([atom, -atom])
        rhs.extend([hi, -lo])
    for i, rate in enumerate(edges):
        row = atoms[i] * (atoms[(i + 1) % n] - rate)
        matrix.extend([row, -row])
        rhs.extend([0, 0])
    target = np.prod(atoms, axis=0)
    results = [
        linprog(sign * target, A_ub=matrix, b_ub=rhs,
                A_eq=[np.ones(len(worlds))], b_eq=[1], bounds=(0, None), method="highs")
        for sign in (1, -1)
    ]
    if all(result.status == 2 for result in results):
        return None
    assert all(result.success for result in results), results
    return [results[0].fun, -results[1].fun]


# Give Lean marginal priors and a ring of conditional rules. Each marginal is
# a structural premise, so there is no need to prove any of them by a cycle.
driver = """
import { and, apply, entity, relation, assess, implies } from '@nyirusu/memlean'
import { readFileSync } from 'node:fs'
for (const [ranges,edges] of JSON.parse(readFileSync(0))) {
  const atoms=edges.map((_,i)=>apply(relation('状态'),[entity('物体'),entity(String(i))]))
  const rules=edges.map((r,i)=>implies(atoms[i],atoms[(i+1)%atoms.length],r))
  const priors=ranges.map(x=>x.map(String)).concat(rules.map(()=>undefined))
  const result=assess([...atoms,...rules],atoms.reduce((x,y)=>and(x,y)),priors)
  console.log(JSON.stringify(result.positive.distribution))
}
"""

if __name__ == "__main__":
    random = np.random.default_rng(40)
    cases = []
    for index in range(120):
        n = index % 3 + 3
        ranges = [[0.5, 0.5] if index % 2 == 0 else [0.2, 0.8] for _ in range(n)]
        edges = random.choice([0, 0.2, 0.5, 0.6, 0.8, 1], size=n).tolist()
        cases.append((ranges, edges))
    output = subprocess.run(["node", "--input-type=module", "-e", driver], check=True,
                            input=json.dumps(cases), text=True, stdout=subprocess.PIPE)
    actual = [json.loads(line) for line in output.stdout.splitlines()]
    assert len(actual) == len(cases)
    infeasible = 0
    for index, (case, result) in enumerate(zip(cases, actual)):
        expected = normalized_bounds(*case)
        if expected is None:
            infeasible += 1
            assert result["status"] == "infeasible", (index, result)
        else:
            assert result["status"] == "optimal", (index, result)
            bounds = [float(Fraction(x)) for x in result["exact"]]
            np.testing.assert_allclose(bounds, expected, rtol=0, atol=1e-9, err_msg=str(index))
    print(f"{len(cases)} matched, {infeasible} infeasible, {len(cases)-infeasible} with both extrema checked")
