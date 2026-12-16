# Per-item points and cap of "לכל פריט" comments, editable in the comments table

## Why

In the grades tab's comments-table dialog, a per-unit ("לכל פריט") comment showed a fixed label, e.g. "4 לכל פריט (עד 16)". The table refused to change its points, and so did the hand edits (`editedComments` dropped the change with a warning). Most AI comments are per-unit: in Ex1 the missing entity, missing relationship, cardinality, 3NF and others; in Ex2, every comment of Q1, which has parts. So the grader could not retune them for every group, as they can any other comment.

## What

- In the comments table, a per-unit comment has two fields: its points per item and its cap ("עד"). A change applies to every group: each group's deduction is `pointsFor(edited comment, its item count)`. This covers the automatic flags, the accepted AI suggestions and the −N a pending suggestion shows.
- Points the grader typed for one group still win over the table's.
- The edit is kept in `grade-edits.json` as `comments.<no>: { points, max }`. `max` applies to per-unit comments only; on any other comment it is ignored, with a warning.

## The item count

Changing the points per item needs each flag's count of items. Before this change, `Grader.flag` passed `times` to `pointsFor` and then dropped it.

- `Flag.times` records the count. `Grader.flag` and `Grader.suggest` write it for per-unit comments, and an accepted suggestion with rejected items counts the items kept.
- Results from before it was recorded work the count out (`itemsOf` in `grader/comments.ts`): the suggestion's places, else the points divided by the code's points per item. That is exact unless the flag hit its cap; then it is the fewest items that reach the cap. A re-grade (with the cached AI answers) records the exact counts.

## Approaches

- **Record the count, and work it out for older results (chosen).** It is exact from the next grade run on.
- **Always work it out from the points.** Rejected: a flag that hit its cap would always get too few items.

## Not changed

- The Excel import still ignores a per-unit comment's points. The export shows the new label.
- No points field on a pending suggestion: points are changed per group once it is accepted, as before.
- Red text written on a page stores the group's own points, so it doesn't follow a later table change.
- The code's comments tables (`comments/vN.ts`) are untouched.
