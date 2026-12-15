-- Table 1, starting with the root triple at depth zero.
-- UNION ALL preserves the two occurrences of the shared child.
WITH RECURSIVE
  limits(depth) AS (VALUES (0), (1), (2)),
  tree(depth, level, id) AS (
    SELECT depth, 0, 4 FROM limits
    UNION ALL
    SELECT t.depth, t.level + 1, p.subject_prop
    FROM tree t JOIN propositions p ON p.id = t.id
    WHERE t.level < t.depth AND p.subject_prop IS NOT NULL
    UNION ALL
    SELECT t.depth, t.level + 1, p.object_prop
    FROM tree t JOIN propositions p ON p.id = t.id
    WHERE t.level < t.depth AND p.object_prop IS NOT NULL
  ),
  counts AS (
    SELECT t.depth,
           count(p.subject_entity) + count(p.object_entity) AS E,
           sum(CASE WHEN t.level = t.depth THEN
               (p.subject_prop IS NOT NULL) + (p.object_prop IS NOT NULL) ELSE 0 END) AS P,
           count(*) AS R
    FROM tree t JOIN propositions p ON p.id = t.id
    GROUP BY t.depth
  )
SELECT depth, E, P, R, E + P - R AS invariant FROM counts ORDER BY depth;
