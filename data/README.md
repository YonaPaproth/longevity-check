# MikroScore Knowledge Graph

Structured data for ingredients, mechanisms, symptoms, biomarkers and their relations.

**Architecture:** one file per entity, with relation indexes (token-efficient for agents).

> Historical architecture documentation, originally generated on 2026-05-31 (schema v1.0).
> Counts and examples below are historical, not live metrics or verified clinical claims.
> For current authoring and regeneration, follow [AGENTS.md](../AGENTS.md) and
> [the source schema](sources/schema.md). The older MDX migration workflow is not
> the current editing workflow.

## Structure

```text
data/
├── entities/                    # All entities (168 in original snapshot)
│   ├── ingredients/             # Ingredients (110)
│   │   ├── nmn.json
│   │   ├── magnesium.json
│   │   └── ...
│   ├── mechanisms/              # Mechanisms of action (19)
│   │   ├── nad-biosynthese.json
│   │   ├── atp-synthese.json
│   │   └── ...
│   ├── symptoms/                # Symptoms/use cases (23)
│   │   ├── schlaf.json
│   │   ├── energie.json
│   │   └── ...
│   ├── biomarkers/              # Biomarkers (14)
│   │   ├── serum-magnesium.json
│   │   ├── nad-spiegel.json
│   │   └── ...
│   └── regulatory/              # Regulatory statuses (2)
│       ├── efsa-zugelassen.json
│       └── efsa-nicht-zugelassen.json
│
├── relations/                   # All relations (1429 in original snapshot)
│   ├── by-entity/               # Index by entity (166 files)
│   │   ├── magnesium.json       # All relations to/from magnesium
│   │   ├── sleep.json           # All relations to/from sleep
│   │   └── ...
│   └── by-type/                 # Index by relation type (8 files)
│       ├── wird_eingesetzt_fuer.json     (512 relations)
│       ├── wirkt_ueber.json              (126 relations)
│       ├── hat_interaktion_mit.json      (58 relations)
│       ├── kontraindiziert_bei.json      (61 relations)
│       ├── hat_nebenwirkung.json         (39 relations)
│       ├── benoetigt_biomarker_check.json (139 relations)
│       ├── hat_regulatorischen_status.json (110 relations)
│       └── basiert_auf_studie.json       (384 relations)
│
├── index.json                   # Compact index (2 KB)
├── schema/                      # JSON schemas
│   ├── entity.schema.json
│   └── relation.schema.json
├── scripts/                     # Build scripts
│   ├── migrate-ingredients.ts   # Parse MDX → entities and relations (legacy)
│   ├── build-index.ts           # Generate index and by-type files
│   └── validate.ts              # Validate against schemas
└── README.md
```

## Entity format

**`entities/ingredients/magnesium.json`** (historical example; original data values preserved):

```json
{
  "id": "magnesium",
  "type": "ingredient",
  "name": "Magnesium",
  "aliases": ["Magnesiumglycinat", "Magnesiumcitrat"],
  "category": "metabolic",
  "evidenceLevel": 1,
  "safety": "safe",
  "efsa_approved": true,
  "typical_dose_mg": 300,
  "summary": "Essentielles Mineral, 300+ enzymatische Reaktionen."
}
```

**Types in the original snapshot:**
- `ingredient` — ingredient/supplement (110)
- `mechanism` — mechanism of action (19)
- `symptom` — symptom/health goal (23)
- `biomarker` — biomarker/laboratory value (14)
- `regulatory` — regulatory status (2)

## Relation format

**`relations/by-entity/magnesium.json`** (historical example, not a validated scientific finding):

```json
{
  "entity": "magnesium",
  "relations": [
    {
      "relation": "wird_eingesetzt_fuer",
      "target": "sleep",
      "direction": "outgoing",
      "confidence": 0.9,
      "evidence_strength": "hoch",
      "source": "pmid:23853635",
      "note": "500 mg/Tag verbessert Schlafqualität..."
    },
    {
      "relation": "hat_interaktion_mit",
      "target": "zinc",
      "direction": "outgoing",
      "confidence": 0.7,
      "note": "Konkurrenz um Absorption bei hohen Dosen"
    }
  ]
}
```

**Relation types (original counts):**
- `wird_eingesetzt_fuer` — ingredient → symptom (512)
- `wirkt_ueber` — ingredient → mechanism (126)
- `hat_interaktion_mit` — ingredient ↔ ingredient (58)
- `kontraindiziert_bei` — ingredient → contraindication (61)
- `abgeraten_bei` — ingredient → condition for which an official body advises against it
- `hat_nebenwirkung` — ingredient → side effect (39)
- `benoetigt_biomarker_check` — ingredient → biomarker (139)
- `hat_regulatorischen_status` — ingredient → regulatory status (110)
- `basiert_auf_studie` — ingredient → study (384)

**Direction:**
- `outgoing` — relation starts from this entity.
- `incoming` — relation points to this entity (reverse queries).

## Index format

**`index.json`** (compact, 2 KB in the original snapshot):

```json
{
  "ingredients": ["nmn", "magnesium", "creatine", ...],
  "mechanisms": ["nad-biosynthese", "atp-synthese", ...],
  "biomarkers": ["serum-magnesium", "nad-spiegel", ...],
  "symptoms": ["schlaf", "energie", "kognition", ...],
  "regulatory": ["efsa-zugelassen", "efsa-nicht-zugelassen"],
  "stats": {
    "entities": 168,
    "relations": 1429,
    "relationTypes": 8,
    "lastUpdated": "2026-05-31"
  }
}
```

## Usage in Astro (historical example)

Consult the current graph library under `src/lib/graph/` before using this older API example.

```ts
import { getKG } from '@/utils/knowledge-graph';

const kg = getKG();

// Load an entity
const magnesium = kg.entity('magnesium');

// Query relations
const sleepCases = kg.usesFor('magnesium');
const mechanisms = kg.mechanisms('magnesium');
const interactions = kg.interactions('magnesium');
const biomarkers = kg.biomarkers('magnesium');

// Reverse queries
const ingredientsForSleep = kg.ingredientsForSymptom('sleep');

// All data
const allIngredients = kg.allIngredients();
const allSymptoms = kg.allSymptoms();

// Relations by type
const allUses = kg.relationsByType('wird_eingesetzt_fuer');
```

## Updating data

Use the current YAML single-source-of-truth workflow documented in
[AGENTS.md](../AGENTS.md). Do not manually edit generated ingredient/product MDX
or generated graph relations.

### Historical MDX migration (reference only; not a current work instruction)

The original workflow created `src/content/ingredients/<slug>.mdx` and ran:

```bash
npx tsx data/scripts/migrate-ingredients.ts
npx tsx data/scripts/build-index.ts
```

It also described manually editing JSON files under `data/relations/by-entity/`
and running `npx tsx data/scripts/build-index.ts` to regenerate the by-type files.
These procedures are superseded for generated ingredient and product content
by YAML authoring and scoped regeneration.

## For agents

**Token efficiency (historical estimates):**
- Read one entity: ~500 tokens (small JSON).
- Query all ingredients for sleep: ~2,000 tokens (by-type/wird_eingesetzt_fuer.json).
- Full graph rebuild: ~80,000 tokens (rebuild scripts).

**MCP server (historical concept):**

```text
Agent: "Which supplements help with sleep?"
→ MCP query: query('symptom=sleep', 'relation=wird_eingesetzt_fuer')
→ Result: [magnesium, melatonin, l-theanin, ...]
```

The example illustrates query mechanics, not an evidence-based recommendation.

## Historical migration statistics

- 110 ingredients migrated from existing content.
- 2,264 relations extracted automatically from frontmatter and body text.
- 58 automatically created entities (mechanisms, symptoms, biomarkers).
- No manual edits required for the initial setup.

These migration totals are preserved from the original document and need not
match its earlier index snapshot.

## Historical next steps (not the active roadmap)

1. Astro pages — generate relation pages, e.g. `/supplements/sleep` listing ingredients.
2. Interaction checker — identify interactions within a combination.
3. Agent MCP server — expose the graph as a tool for external agents.
4. Continuous integration — validate each change and automatically rebuild.

See current GitHub issues and MikroscoreDevOps for active priorities.

---

Original document: 2026-05-31 | Schema v1.0
