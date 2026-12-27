# FIT Editor — Development Session Documentation

**Date:** 2024-12-26
**Project:** fit-editor — A web app for viewing and editing swimming activity data from Garmin `.fit` files

---

## Table of Contents

1. [Repository Overview](#1-repository-overview)
2. [Initial Analysis of FIT File Parsing](#2-initial-analysis-of-fit-file-parsing)
3. [Semi-Automatic Lap Fix Feature](#3-semi-automatic-lap-fix-feature)
4. [Binary Patcher Implementation](#4-binary-patcher-implementation)
5. [Field Mapping Reference](#5-field-mapping-reference)
6. [UI/UX Features](#6-uiux-features)
7. [Known Issues & Limitations](#7-known-issues--limitations)

---

## 1. Repository Overview

### Architecture

```
fit-editor/
├── backend/          # Node.js + Express + TypeScript
│   ├── src/
│   │   ├── index.ts              # Main server, /api/validate endpoint
│   │   ├── routes/
│   │   │   ├── exportFit.ts      # /api/export-fit, /api/analyze-fix
│   │   │   └── upload.ts         # (unused legacy route)
│   │   └── helpers/
│   │       ├── semiAutomaticFix.ts   # Fix detection & analysis
│   │       ├── fitBinaryParser.ts    # FIT binary file parser
│   │       └── fitBinaryPatcher.ts   # Binary-level file modification
│   └── package.json
├── frontend/         # React 19 + Vite + TypeScript
│   ├── src/
│   │   ├── App.tsx               # Main application component
│   │   └── components/
│   │       ├── FileUpload.tsx
│   │       ├── Header.tsx
│   │       ├── Footer.tsx
│   │       └── DownloadJSON.tsx
│   └── package.json
├── docs/
│   └── semi-automatic-lap-fix.md # Design document
└── start.sh          # One-command startup script
```

### Technology Stack

| Layer | Technologies |
|-------|-------------|
| Backend | Express 5, TypeScript, multer, @garmin/fitsdk, fit-file-parser |
| Frontend | React 19, Vite (rolldown), TypeScript |
| FIT Parsing | @garmin/fitsdk (backend), fit-file-parser (both) |

### FIT File Structure

Swimming FIT files contain three levels of data:

```
session (global 18)     — Overall activity info (pool length, total distance, etc.)
  └── lap (global 19)   — Larger intervals (e.g., "300m freestyle")
        └── length (global 101) — Individual pool lengths (25m each)
              └── record (global 20) — Time-series data points (HR, speed, etc.)
```

**Key relationships:**
- Laps link to lengths via `firstLengthIndex` + `numLengths`
- Length messages have `lengthType`: `"active"` (swimming) or `"idle"` (rest)
- Idle lengths are NOT owned by any lap (pause laps have `numLengths: 0`)
- Length distance is **implied** by session's `poolLength` (25m), not stored explicitly

---

## 2. Initial Analysis of FIT File Parsing

### Backend `/api/validate` endpoint

Parses uploaded FIT files using `fit-file-parser` and returns interval data:

- Detects swim vs. pause laps via `num_active_lengths > 0`
- Calculates pace per 100m, SWOLF score (time + strokes)
- Returns structured interval data for frontend display

### Sample File Analysis

Analyzed two sample files:

**File 1** (`7fa281c1...ACTIVITY.fit`):
- 16 laps, 48 lengths (40 active + 8 idle)
- 1000m total, 25m pool
- No errors — baseline for testing

**File 2** (`87875ec9..._fd.fit`):
- 35 laps, 83 lengths (65 active + 18 idle)
- 1625m total, 25m pool
- Contains a false-split error in lap 19: lengths `[31.0, 22.6, 13.2, 28.2, 30.6]`
  - The 13.2s length is physically implausible (0.47× median)
  - Should be merged with 22.6s → 35.8s

---

## 3. Semi-Automatic Lap Fix Feature

### Problem Statement

Swim watches make three types of errors:

| Error | Description | Fix |
|-------|-------------|-----|
| **False-merge** | Two lengths merged into one (double time) | Split into two |
| **False-split** | One length split into two too-short ones (false turn detection) | Merge into one |
| **Wrong stroke** | Individual lengths with incorrect stroke type | Majority vote |

### Algorithm

For each swim lap, analyze its active, non-drill lengths:

**Split detection:**
- Calculate average duration of lengths in the lap
- Length > **1.5 × average** → flag for split
- Split into two copies, each with half the time

**Merge detection (two passes):**

*Pass A — Very-short:*
- Length < **0.5 × median** (physically implausible)
- Try merging with left and right neighbors
- Valid if sum ∈ [0.8, 1.5] × median
- Pick neighbor whose sum is closest to median

*Pass B — Consecutive short pair:*
- Both lengths < **0.7 × median**
- Sum ∈ [0.8, 1.5] × median
- Merge into one

**Stroke correction:**
- Count `swimStroke` values across non-drill lengths
- Apply majority stroke to all active lengths in the lap
- Drill lengths are excluded from analysis

### Parameters

| Parameter | Value | Purpose |
|-----------|-------|---------|
| Split threshold | 1.5 × average | Detect false-merges |
| Short threshold | 0.7 × median | Detect consecutive short pairs |
| Very-short threshold | 0.5 × median | Detect implausibly short lengths |
| Merge sum range | [0.8, 1.5] × median | Validate merged result |

### Field Updates After Fix

When lengths are split or merged, the following fields must be updated:

| Record | Field | Update Logic |
|--------|-------|-------------|
| Length | `totalTimerTime` | Halved (split) or summed (merge) |
| Length | `swimStroke` | Majority vote |
| Lap | `numLengths` | Recount after splits/merges |
| Lap | `numActiveLengths` | Same as `numLengths` |
| Lap | `firstLengthIndex` | Shifted by cumulative splits/merges |
| Lap | `totalDistance` | Proportional: `(newCount/oldCount) × oldDistance` |
| Session | `numLengths` | Count of active lengths |
| Session | `numActiveLengths` | Same as `numLengths` |
| Session | `totalDistance` | Sum of all lap distances |

---

## 4. Binary Patcher Implementation

### Why Binary Patching?

The Garmin FIT SDK's `Encoder` produces files that:
- Pass SDK integrity checks
- Contain all message types
- Have correct header versions

**BUT Garmin Connect rejects them** with "problem while uploading data".

Root cause: The SDK encoder generates definer messages and field encodings that are incompatible with Garmin's parser, despite being readable by the SDK's own decoder.

**Solution:** Binary patching — modify the original file at the byte level, preserving 100% of original encoding.

### Architecture

```
fitBinaryParser.ts    — Parses FIT file into records with byte offsets
fitBinaryPatcher.ts   — Applies fixes by modifying original bytes
semiAutomaticFix.ts   — Detects errors and generates change list
```

### FIT Binary Format

```
Header (14 bytes):
  [0]    Header size (14)
  [1]    Protocol version (16 = 0x10)
  [2-3]  Profile version (uint16 LE)
  [4-7]  Data size (uint32 LE)
  [8-11] ".FIT" (ASCII)
  [12-13] Header CRC (uint16 LE)

Data section:
  Definer message:  [header][reserved][arch][globalMesgNum][numFields][fieldDefs...]
  Data message:     [header][fieldValues...]

CRC (2 bytes): File CRC over entire file except last 2 bytes
```

**Record header byte:**
- Bit 7 (0x80): Compressed timestamp header
- Bit 6 (0x40): Message type (1 = definer, 0 = data)
- Bit 5 (0x20): Developer data flag
- Bits 3-0: Local message type (0-15)

### Field Definition Numbers

Key fields for modification (from FIT Profile):

| Message | Field | DefNum | Type | Scale |
|---------|-------|--------|------|-------|
| Length (101) | `totalTimerTime` | 4 | uint32 | 1000 (ms) |
| Length (101) | `swimStroke` | 7 | enum | 1 |
| Length (101) | `messageIndex` | 254 | uint16 | 1 |
| Lap (19) | `totalDistance` | 9 | uint32 | 100 (cm) |
| Lap (19) | `numLengths` | 32 | uint16 | 1 |
| Lap (19) | `firstLengthIndex` | 35 | uint16 | 1 |
| Lap (19) | `swimStroke` | 38 | enum | 1 |
| Lap (19) | `numActiveLengths` | 40 | uint16 | 1 |
| Session (18) | `totalDistance` | 9 | uint32 | 100 (cm) |
| Session (18) | `numLengths` | 33 | uint16 | 1 |
| Session (18) | `numActiveLengths` | 47 | uint16 | 1 |

### Stroke Enum Values

| Stroke | Value |
|--------|-------|
| generic | 0 |
| freestyle | 1 |
| backstroke | 2 |
| breaststroke | 3 |
| butterfly | 4 |
| drill | 5 |

### Patching Operations

**Split:**
1. Read original `totalTimerTime` from length record
2. Write halved value to original record
3. Duplicate the record bytes (with halved time)
4. Insert duplicate after original

**Merge:**
1. Read `totalTimerTime` from both length records
2. Write summed value to first record
3. Mark second record for removal

**Stroke fix:**
1. Write new stroke enum value to length record

**Lap/Session updates:**
1. Use SDK-fixed lap/session data from `applySemiAutomaticFix`
2. Write updated field values to corresponding binary records

### File Rebuilding

1. Iterate all original records in order
2. Skip removed records
3. Write modified record bytes
4. Insert duplicate records after split originals
5. Update header data size
6. Recalculate header CRC (bytes 0-11 → bytes 12-13)
7. Recalculate file CRC (entire file → last 2 bytes)

---

## 5. Field Mapping Reference

### How Field Numbers Were Determined

Field definition numbers were mapped by:
1. Decoding a sample file with the Garmin FIT SDK
2. Parsing the same file's binary structure
3. Matching SDK semantic values to binary field values

Example for LENGTH message:
```
SDK: totalTimerTime = 31.562
Binary: defNum=4 → 31562 (raw value, scale 1000)
→ defNum 4 = totalTimerTime ✓
```

### Profile Object

The `@garmin/fitsdk` Profile object contains field definitions:
```javascript
Profile.messages['101'].fields['4']
// → { num: 4, name: 'totalTimerTime', type: 'uint32', scale: 1000, ... }
```

---

## 6. UI/UX Features

### Startup

```bash
./start.sh
```

Starts both backend (port 8000) and frontend (port 5173), opens browser.

### Workflow

1. **Upload** `.fit` file via file picker
2. **Check** "Suggest semi-automatic fixes" (default: on)
3. **Click** "Validate / View File"
   - Backend parses file and returns interval data
   - Backend also runs fix analysis (if checkbox checked)
   - Suggestion panel appears above the interval table
4. **Review** suggested fixes in the yellow panel
5. **Check** "Semi-automatic lap fix" near export controls
6. **Optional:** Click "Preview Fixes" for detailed breakdown
7. **Click** "Export .FIT File"
   - Backend binary-patches the original file
   - Downloads as `{original_name}_fixed_{timestamp}.fit`

### Components

| Component | Purpose |
|-----------|---------|
| `FileUpload` | File picker for `.fit` files |
| Interval table | Displays parsed lap data |
| Suggestion panel | Shows detected issues (yellow warning box) |
| Edit mode | Allows manual editing of lap type, length, stroke |
| Preview button | Shows detailed fix preview |
| Export button | Downloads patched `.fit` file |

---

## 7. Known Issues & Limitations

### Current Limitations

1. **Compressed timestamp headers** — Not supported by the binary parser. Swimming files from watches don't use them, but other FIT files might.

2. **Developer fields** — The binary parser handles developer data flags but doesn't modify developer fields.

3. **Lap-level splitting** — The tool splits/merges at the *length* level, not the *lap* level. Splitting a lap into two separate laps is not implemented.

4. **Manual length selection** — The user mentioned wanting to manually select specific corrupt lengths for combined fixing. This is not implemented — only semi-automatic detection.

5. **Configurable thresholds** — Split/merge thresholds are hardcoded. Making them user-configurable would be useful.

### Future Improvements

- Configurable drift thresholds via UI
- Manual selection of individual corrupt lengths
- Lap-level split/merge (different from length-level)
- Batch processing of multiple FIT files
- Export to other formats (TCX, GPX, etc.)
