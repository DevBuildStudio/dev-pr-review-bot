---
name: static-accessibility-review
description: Inspect changed JSX source for static accessibility issues and identify checks that need browser or assistive-technology evidence.
metadata:
  stage: accessibility
---

# Left-shift accessibility review

Run the bot-owned static JSX accessibility rules and supported parser-backed
HTML/Vue/Svelte template checks after the deterministic code checks.
The template rule set is narrower than JSX; never imply identical coverage.
Inspect image alternatives, accessible anchor content, label associations,
valid ARIA attributes and values, required role attributes, and keyboard support
for custom click handlers.

For the dedicated accessibility AI pass, use the supplied changed source to identify actionable
accessibility candidates. Explain the affected interaction and relevant WCAG
criterion where supported by evidence. Do not prescribe ARIA when native HTML
already supplies the required behavior.

Cite only the profile IDs actually supplied for this stage. Do not report
non-accessibility correctness findings in the accessibility pass.

Only report findings on added lines. Static source analysis cannot establish
screen-reader speech, runtime focus behavior, computed contrast, responsive
reflow, or WCAG conformance. Identify those as not verified rather than passed.
Do not launch a browser, execute scripts, or modify files.
