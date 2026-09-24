# DocNest Stitch Reference Runtime

This package turns the owner-approved Stitch HTML export into a local, text-only implementation reference.

## Authority

The Stitch HTML is **visual/composition reference only**.

Behavior/text authority remains:

1. UI Structure
2. UI Specification
3. User Flow

Shared production design authority remains:

- `design/DESIGN.md`

The generated HTML must not define backend/API/IPC contracts.

## Recommended repository layout

```text
agents/frontend/
└── tools/
    └── stitch_reference.rb

views/stitch-approved/
├── raw/
│   └── stitch-all-screens.html
├── screens/
│   ├── UI-01-Dashboard.html
│   ├── UI-02-Project-Details.html
│   └── ...
├── reference-manifest.yaml
├── component-inventory.yaml
└── integration-inventory.yaml
```

## Install

Copy:

```text
tools/stitch_reference.rb
```

to:

```text
agents/frontend/tools/stitch_reference.rb
```

Copy the owner-approved raw Stitch export to:

```text
views/stitch-approved/raw/stitch-all-screens.html
```

The tool automatically uses:

```text
agents/frontend/ux-source-map.yaml
```

as the canonical UI inventory.

## Commands

Validate the raw bundle:

```bash
ruby agents/frontend/tools/stitch_reference.rb validate
```

Split into normalized per-surface HTML files:

```bash
ruby agents/frontend/tools/stitch_reference.rb split
```

Generate normalized screens + inventories:

```bash
ruby agents/frontend/tools/stitch_reference.rb analyze
```

Or run split + analysis together:

```bash
ruby agents/frontend/tools/stitch_reference.rb all
```

Get compact implementation context for one surface:

```bash
ruby agents/frontend/tools/stitch_reference.rb context UI-04
```

## Implementation rule

Normal implementation should use:

```text
implementation UX context
+ DESIGN.md
+ stitch_reference.rb context UI-N
+ only relevant existing renderer files/tests
```

Do not give Codex the complete 4,000+ line Stitch bundle for each task.

## Image policy

The analyzed DocNest export contains no image references.

Normal implementation should prohibit:

- Stitch MCP
- Stitch website
- screenshots
- UI image inspection
- Computer Use/browser automation for visual reference

If a later HTML export contains image references, the validator records them. They remain blocked by default until the owner explicitly authorizes image use.

## Generated inventories

`reference-manifest.yaml`
- maps raw documents to canonical UI IDs
- records source line ranges
- hashes each reference
- reports marker/title mismatches
- reports image references
- flags internal/prototype terminology

`component-inventory.yaml`
- candidate reuse hints only
- not mandatory production component names

`integration-inventory.yaml`
- extracts visible controls and form shapes
- does **not** define backend contracts
- actual service/IPC requirements must come from approved UX sources and Integration-owned contracts

## Production conversion rules

Safe to reuse conceptually:

- layout hierarchy
- component composition
- spacing intent
- typography roles
- control placement
- dialog structure
- visual states
- approved dimensions where useful

Do not copy blindly:

- CDN imports
- duplicated Tailwind configs
- hardcoded mock values
- prototype JavaScript
- fake backend behavior
- internal implementation vocabulary
- simulated native OS behavior without checking Electron architecture
- inferred API/IPC contracts
