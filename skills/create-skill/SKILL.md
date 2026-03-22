---
name: create-skill
description: >-
  Create skills (SKILL.md files) for the PI coding agent following the
  Agent Skills Standard. Covers the file format, frontmatter fields,
  writing effective descriptions and instructions, bundling scripts,
  and placement. Use when creating new SKILL.md skill files.
---

# Create PI Skill

Skills are self-contained capability packages the agent loads on-demand. They follow the [Agent Skills Standard](https://agentskills.io/specification) — compatible with Claude Code, Cursor, Copilot, Gemini CLI, and 30+ other agents.

## Directory Structure

```
skill-name/             # MUST match frontmatter name
├── SKILL.md            # Required
├── scripts/            # Optional helper scripts
├── references/         # Optional detailed docs
└── assets/             # Optional templates/config
```

## Placement

| Scope | Path |
|-------|------|
| Project (PI) | `.pi/skills/<name>/SKILL.md` |
| Project (cross-client) | `.agents/skills/<name>/SKILL.md` |
| Global (PI) | `~/.pi/agent/skills/<name>/SKILL.md` |
| Global (cross-client) | `~/.agents/skills/<name>/SKILL.md` |

Also discoverable via `settings.json` `skills` array, `--skill <path>` CLI flag, or extension `resources_discover` event.

## SKILL.md Format

```markdown
---
name: my-skill
description: What this does and when to use it. Be specific.
---

# My Skill

Instructions here...
```

### Frontmatter Fields

| Field | Required | Constraints |
|-------|----------|-------------|
| `name` | **Yes** | 1-64 chars. Lowercase `a-z`, `0-9`, hyphens. No leading/trailing/consecutive hyphens. Must match directory name. |
| `description` | **Yes** | 1-1024 chars. Determines when agent activates the skill. |
| `license` | No | License name or file reference. |
| `compatibility` | No | Max 500 chars. Environment requirements. |
| `metadata` | No | Key-value map (author, version, etc.). |
| `allowed-tools` | No | Space-delimited tool names (experimental). |
| `disable-model-invocation` | No | `true` hides from system prompt. User must use `/skill:name`. |

**Name rules:**
- Valid: `pdf-processing`, `brave-search`, `code-review`
- Invalid: `PDF-Processing` (uppercase), `-pdf` (leading hyphen), `pdf--tools` (consecutive)

### Validation

- Missing `description` → skill NOT loaded
- Most other issues → warning but still loads
- First skill found wins on name collision

## Writing Descriptions

The description is the **most important field** — it's always in the system prompt and determines whether the agent auto-activates the skill.

**Good** — specific about what AND when:
```yaml
description: >-
  Extract text and tables from PDF files. Fill forms and merge PDFs.
  Use when working with PDF documents. Do NOT trigger for images or text files.
```

**Bad** — too vague:
```yaml
description: Helps with PDFs.
```

Be "slightly pushy" — explicitly list contexts where it should trigger. Include anti-triggers (`Do NOT trigger when...`) to prevent false activation.

## Writing Instructions

Keep SKILL.md under **500 lines / 5,000 tokens**. Move details to reference files.

### Use imperative voice
```markdown
1. Read the PDF using pdfplumber
2. Extract text from each page
3. Return concatenated text
```

### Show code, don't just describe
```markdown
## Merge PDFs
\```python
from pypdf import PdfMerger
merger = PdfMerger()
for f in files: merger.append(f)
merger.write(output_path)
\```
```

### Add a Gotchas section
```markdown
## Gotchas
- Scanned PDFs have no extractable text — use OCR fallback
- Excel dates are serial numbers — convert with xldate_as_datetime()
```

### Use right/wrong examples
```markdown
Wrong: ws["C1"] = 150
Right: ws["C1"] = "=SUM(A1:B1)"

Why: Hardcoded values break when source data changes.
```

### Use checklists for multi-step workflows
```markdown
## Verification
- [ ] All formulas use named ranges
- [ ] Number formats applied
- [ ] Header row frozen
```

### Use validation loops
```markdown
1. Generate the output
2. Run `python scripts/validate.py output.xlsx`
3. Fix reported issues
4. Re-run until clean
```

### Progressive disclosure — point to reference files
```markdown
For complete API reference, read [references/api-reference.md](references/api-reference.md).
If errors occur, consult [references/error-codes.md](references/error-codes.md).
```

Tell the agent **when** to read each file, not just that it exists.

## Referencing Files

Use relative paths from skill directory:
```markdown
Run: `python scripts/extract.py input.pdf`
See: [reference guide](references/REFERENCE.md)
```

PI tells the agent: "References are relative to /path/to/skill/directory."

Some PI skills also use `{baseDir}` token (replaced with install path at runtime):
```markdown
{baseDir}/search.js "query"
```

## Script Requirements

Scripts bundled with skills MUST be:

1. **Non-interactive** — no TTY prompts (agents can't respond)
2. **Documented** — support `--help`
3. **Structured output** — prefer JSON/CSV over free-form text
4. **Bounded output** — agent harnesses truncate at ~10-30K chars
5. **Idempotent** — support `--dry-run` for destructive ops
6. **Separate streams** — data on stdout, diagnostics on stderr

```bash
# Good error message
echo "Error: File '$1' not found" >&2
echo "Expected: A valid PDF file path" >&2
echo "Try: ./extract.sh path/to/document.pdf" >&2
exit 1
```

## How Skills Work at Runtime

1. At startup, PI scans skill locations, extracts names + descriptions
2. System prompt includes skill catalog as XML (name + description only)
3. When task matches, agent uses `read` tool to load full SKILL.md
4. Agent follows instructions, resolving relative paths against skill directory

**Invocation:**
- Automatic: agent detects matching task from description
- Manual: `/skill:name args` — arguments appended as `User: <args>`

## Example: Minimal Skill (~30 lines)

```markdown
---
name: youtube-transcript
description: Fetch transcripts from YouTube videos for summarization and analysis.
---

# YouTube Transcript

## Setup
\```bash
cd {baseDir} && npm install
\```

## Usage
\```bash
{baseDir}/transcript.js "https://youtube.com/watch?v=ID"
\```

Returns JSON with timestamped transcript segments. Works with public videos only.
```

## Example: Medium Skill (~80 lines)

```markdown
---
name: brave-search
description: >-
  Web search and content extraction via Brave Search API. Use when
  user asks to search the web, look up docs, or retrieve URL content.
---

# Brave Search

## Setup
\```bash
cd {baseDir} && npm install
\```
Requires `BRAVE_API_KEY` environment variable.

## Search
\```bash
{baseDir}/search.js "query"              # basic
{baseDir}/search.js "query" --count 20   # more results
{baseDir}/search.js "query" --content    # include page content
\```

## Extract Page Content
\```bash
{baseDir}/content.js https://example.com
\```

## When to Use
- User asks to search the web
- Need current info not in training data
- Researching documentation or APIs
```

## Skill Directory Patterns

Complex skills use subdirectories for progressive disclosure:

```
my-skill/
├── SKILL.md              # Core instructions (<500 lines)
├── references/           # Detailed docs (agent reads on demand)
│   ├── api-reference.md
│   └── error-codes.md
└── scripts/              # Helper scripts (agent executes)
    └── validate.py
```

Point to reference files **conditionally** — tell the agent WHEN to read each one:
```markdown
For the full API reference, read [references/api-reference.md](references/api-reference.md).
If errors occur, consult [references/error-codes.md](references/error-codes.md).
```

## Testing Your Skill

1. **Load test:** Run `pi` in the project directory. Check that your skill appears in startup header.
2. **Manual invoke:** Type `/skill:my-skill` — verify it loads and instructions are clear.
3. **Auto-trigger test:** Give the agent a task matching your description. Does it load the skill?
4. **Argument test:** Try `/skill:my-skill some argument` — verify args are passed correctly.
5. **Fix description** if auto-trigger fails — make it more specific and "pushy."
6. **Validate structure:** Directory name must match `name` field. Description must be non-empty.

## Guidelines

1. **Description is the trigger mechanism.** If the agent doesn't auto-activate your skill, the description isn't specific enough. Be "slightly pushy."
2. **SKILL.md is for the agent, not humans.** Write in imperative voice with code examples. Don't explain concepts the agent already knows.
3. **Keep SKILL.md under 500 lines.** Move detailed references to `references/` subdirectory.
4. **Include a Gotchas section.** List concrete mistakes the agent WILL make and how to avoid them.
5. **Include a Guidelines section.** Tell the agent HOW to use the skill, not just what it contains.
6. **Use checklists** for multi-step workflows — agents track progress better with explicit steps.
7. **Use right/wrong examples** for critical patterns — agents pattern-match against these.
8. **Scripts must be non-interactive.** No TTY prompts. Accept input via arguments/stdin.
9. **Cross-reference other skills** when relevant: `see /skill:other-skill` helps agents find related capabilities.
10. **Test in both modes:** manual (`/skill:name`) and auto-trigger (describe a matching task).

## Checklist

1. [ ] Directory name matches frontmatter `name`
2. [ ] `description` is specific about what AND when (with anti-triggers if needed)
3. [ ] Instructions use imperative voice with code examples
4. [ ] Gotchas section for common agent mistakes
5. [ ] Guidelines section explaining how to use the skill
6. [ ] Under 500 lines — details in `references/` subdirectory
7. [ ] Scripts are non-interactive with `--help` support
8. [ ] Cross-references to related skills where relevant
9. [ ] Test: `/skill:name` works correctly
10. [ ] Test: agent auto-activates from description
