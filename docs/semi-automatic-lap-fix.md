# FIT File Semi-Automatic Lap Fix — Design Document

## Problem Statement

Swim watches make two types of errors when recording pool lengths:

### Error Type A: False-Merge
Two consecutive pool lengths get merged into one `length` message — normal distance (implied 25m) but double the time. Consequently, the last length of a lap may be missing, causing the lap distance to be short (e.g., 275m instead of 300m).

### Error Type B: False-Split
The watch incorrectly detects a "turn" (e.g., swimmer bumped into lane rope), splitting one pool length into two very short lengths (e.g., 12s + 18s instead of one ~30s length).

### Error Type C: Wrong Stroke Type
Individual lengths may have incorrect stroke type (e.g., butterfly mixed with breaststroke).

## FIT File Structure

### Message Types

- **`lapMesgs`**: Larger intervals (e.g., "300m freestyle"). Contains explicit `totalDistance`.
- **`lengthMesgs`**: Individual pool lengths (25m each). Distance is **implied** by session's `poolLength` — not stored explicitly. Has `lengthType`: `"active"` (swimming) or `"idle"` (rest).
- **`sessionMesgs`**: Overall activity info. Contains `poolLength`, `numLengths` (active count), `numLaps`.

### Lap ↔ Length Relationship

```
Lap message:
  messageIndex:      0
  firstLengthIndex:  0     ← index of first length in this lap
  numLengths:        8     ← count of ACTIVE lengths in this lap

Length messages (sequential by messageIndex):
  messageIndex: 0, lengthType: "active", totalTimerTime: 27.062, swimStroke: "freestyle"
  messageIndex: 1, lengthType: "active", totalTimerTime: 28.437, swimStroke: "freestyle"
  ...
  messageIndex: 8, lengthType: "idle",   totalTimerTime: 32.5                              ← rest, not owned by any lap
```

- **Idle lengths** are NOT owned by any lap (pause laps have `numLengths: 0`)
- To get a swim lap's lengths: `lengths[firstLengthIndex ... firstLengthIndex + numLengths - 1]`
- These will all be `lengthType: "active"`

### Key Fields

| Field | Lap | Length | Notes |
|-------|-----|--------|-------|
| `totalDistance` | ✓ explicit | ✗ implied | Length distance = session `poolLength` (25m) |
| `totalTimerTime` | ✓ | ✓ | Duration in seconds |
| `swimStroke` | ✓ | ✓ | Stroke type string (absent on idle) |
| `lengthType` | — | ✓ | `"active"` or `"idle"` |
| `messageIndex` | ✓ | ✓ | Sequential within message type |
| `firstLengthIndex` | ✓ | — | Links lap to its first active length |
| `numLengths` | ✓ | — | Count of active lengths in this lap |

## Semi-Automatic Fix Algorithm

For each swim lap (`laps` with `numLengths > 0`), analyze its active, non-drill lengths:

### 1. False-Merge Detection & Split

- Calculate **average** `totalTimerTime` of analyzable lengths (active, non-drill)
- A length with duration > **1.5 × average** is flagged as false-merge
- Split into two copies, each with `totalTimerTime / 2`

### 2. False-Split Detection & Merge

Two passes:

**Pass A — Very-short length detection:**
- Find lengths < **0.5 × median** (physically implausible for 25m)
- For each, try merging with **left and right neighbors**
- A merge is valid if the sum is within **[0.8 × median, 1.5 × median]**
- If both neighbors work, pick the one whose sum is closer to median

**Pass B — Consecutive short pair detection:**
- Find consecutive pairs where **both** are < **0.7 × median**
- Their sum must be within **[0.8 × median, 1.5 × median]**
- Merge into one

Both passes only consider active, non-drill lengths that weren't just split.

### 3. Stroke Type Correction (Majority Vote)

- Count `swimStroke` values across all analyzable lengths in the lap
- If one stroke type has majority → apply it to all analyzable lengths
- Drill lengths are excluded from voting and not modified

### 4. Index Reconciliation

After splits or merges, rebuild the lengths array and recompute:
- Each lap's `firstLengthIndex` and `numLengths`
- Session's `numLengths` (active count only)

## Parameters

| Parameter | Value | Purpose |
|-----------|-------|---------|
| Split threshold | 1.5 × average | Detect false-merges (double time) |
| Short threshold | 0.7 × median | Detect consecutive short pairs (Pass B) |
| Very-short threshold | 0.5 × median | Detect implausibly short lengths (Pass A) |
| Merge sum range | [0.8, 1.5] × median | Validate merged result is normal |

## Example Walkthroughs

### False-Merge (Split)

```
Input:  [25s, 52s, 26s]  avg=34.3s, threshold=51.5s
        52s > 51.5s → SPLIT

Output: [25s, 26s, 26s, 26s]
```

### False-Split (Merge)

**Pass A — Very-short with neighbor:**

```
Input:  [31.0, 22.6, 13.2, 28.2, 30.6]
        median=28.2s, very_short=14.1s
        13.2s < 14.1s → VERY SHORT
        Try left: 22.6 + 13.2 = 35.8s ✓ (in [22.6, 42.3])
        Try right: 13.2 + 28.2 = 41.4s ✓ (in [22.6, 42.3])
        35.8s closer to median → merge with LEFT

Output: [31.0, 35.8, 28.2, 30.6]
```

**Pass B — Consecutive short pair:**

```
Input:  [28s, 12s, 17s, 30s, 29s]
        median=28s, short=19.6s
        12s < 19.6s ✓, 17s < 19.6s ✓
        sum=29s, range=[22.4, 42] ✓
        → MERGE

Output: [28s, 29s, 30s, 29s]
```

## Implementation Notes

- Processing order per lap: **split first**, then **merge**, then **stroke fix**
- Splits and merges are applied to a working copy; original array is rebuilt at the end
- Idle lengths are never modified — they pass through unchanged
- After all modifications, indices are fully recomputed from scratch
