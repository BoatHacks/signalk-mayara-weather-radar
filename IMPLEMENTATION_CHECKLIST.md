# Implementation Checklist - Quick Reference

Work through this in order for each work package in `docs/plans/`.

## Phase 1: Explore
- [ ] Read the plan in `docs/plans/` fully
- [ ] Read the SPEC.md sections it links
- [ ] Read the ARCHITECTURE.md sections it links
- [ ] Look at the existing code it touches before writing anything

## Phase 2: Plan
- [ ] If the plan is missing something, fix the plan first (small edit, same commit)
- [ ] List test scenarios up front, including failure paths

## Phase 3: Tests
- [ ] Write or update the tests alongside the code, from the SPEC and plan
- [ ] Synthetic spoke generator for geometry and mask tests (known answers)
- [ ] Do not run the whole suite after every small fix. Run the tests for the file you are working on if needed; the full suite runs when about to cut a release or when asked

## Phase 4: Implement
- [ ] Write the code to satisfy the plan
- [ ] If a test looks wrong, fix the test on purpose and say why. Do not loosen it to get green
- [ ] Writes to the radar or circuit stay inside `weather/controller.ts` and nowhere else

## Phase 5: Verify
- [ ] Edge cases, not just the happy path (stale heading, radar dropped, malformed spoke)
- [ ] Matches SPEC.md
- [ ] Follows ARCHITECTURE.md

## Phase 6: Document and commit
- [ ] Update SPEC.md and ARCHITECTURE.md if the change altered what they describe
- [ ] Comments read correctly a year from now (no "new", "recently added")
- [ ] Commit message explains why
- [ ] Ask before each push

## Releases
- [ ] Version bumps and releases are separate, explicit steps, never part of a feature commit
- [ ] No GitHub release per commit. Release only when asked or when publishing to npm
- [ ] First npm publication waits for the decision on making the repo public

---

## Common Mistakes to Avoid

**Don't:**
- Code before reading the plan, SPEC and ARCHITECTURE
- Add a write path to the radar outside the weather controller
- Present echo intensity as rain rate or dBZ anywhere (metadata, docs, UI)
- Treat missing or masked data as clear air
- Leave SPEC.md and ARCHITECTURE.md stale after a contradicting change

**Do:**
- Keep pure logic (geometry, masks, decoding) separate from I/O so it tests without a server
- Keep decisions and their reasons in SPEC section 12
