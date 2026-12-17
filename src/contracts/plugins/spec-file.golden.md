---
code60_spec_format: 1
id: "3f9a2c4e-8b1d-4e6f-9a0b-1c2d3e4f5a6b"
revision: 7
status: approved
approved_at: "2026-12-17T09:30:00.000Z"
approved_by: "Relay"
---

# Metered billing

> Written by Code60 from spec 3f9a2c4e-8b1d-4e6f-9a0b-1c2d3e4f5a6b, revision 7.
> Code60 never reads this file, so edits here are lost: change the spec in Code60.

## Intent

Bill each workspace for what it uses,
not a flat fee.

## Requirements

### Usage

#### REQ-1: Record usage

- State: Active

When a run ends, the app shall record its tokens against the workspace.

#### REQ-3: Usage export

- State: Open question

Where a person asks, the app shall export usage as CSV.

### Billing

#### REQ-2: Monthly invoice

- State: Active
- Depends on: REQ-1

When a month closes, the app shall send one invoice per workspace.

#### REQ-4: Flat plans

- State: Retired

The app shall keep flat plans.

## Design

Usage is written once per run and summed at month end.

### Usage table

- Requirements: REQ-1, REQ-3

One row per run:

```sql
CREATE TABLE usage (run TEXT, tokens INTEGER);
```

### Open points

## Plan

### Stage 1: Record

#### T1: Usage table

- Lane: Lane A
- Requirements: REQ-1

Add the table and write a row when a run ends.

### Stage 2: Bill

#### T2: Invoices

- Lane: Lane A
- Requirements: REQ-2
- Needs: T1

## Context

The text of notes and files stays in Code60.

- Note: Pricing call
- File: `docs/pricing.md`
- Link: Billing \[draft\] <https://example.com/billing?plan=metered>
