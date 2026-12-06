---
name: forma-presentation
description: Create or revise a real editable PowerPoint deck in the Forma presentation workspace. Use for PPT, PPTX, slide decks, template following, source figures, editing, visual QA, and presentation comments.
---

# Forma Presentation

Work inside the supplied workspace. The required result is a real `final.pptx`, not a plan.

## Required workflow

1. Read `task.md` and `sources.json`.
2. Use the host-provided template summary. Do not read the PPTX, PDFs or images as text, and do not render or dump the template yourself.
3. If the task is template-based, call `workspace_submit_plan` once with the complete plan JSON. The tool writes `plan.json`, runs the trusted builder and validates `final.pptx`.
4. For a smaller direct edit, copy `working.pptx` to `final.pptx` and use `python-pptx`.
   When the user selected a picture and asks to retain only a chart, diagram or region,
   call `workspace_crop_picture` with normalized coordinates for that exact picture.
   It creates and validates `final.pptx` without changing the slide count or surrounding objects.
   When the user asks to enlarge or shrink that picture, call `workspace_resize_picture`
   with a scale multiplier while preserving its center and aspect ratio.
   To replace the sole picture on an existing slide from a supplied PDF alias,
   run `python scripts/pptx_native.py replace-image final.pptx <slide-number> sources.json <source-pdf-N>`.
   Do not change only a caption when the requested source figure changes.
5. Run `python scripts/pptx_native.py validate final.pptx`.
6. If a command fails, use its exact stderr and make a different fix. Run `python scripts/pptx_native.py --help` if the command syntax is unclear. Never repeat the same failing command.
7. Call `workspace_submit` only after `final.pptx` exists.

## Template fidelity

- Preserve the supplied master, theme, fonts, logo, page geometry and useful layouts.
- Treat template slides as style references. Do not mix their paper topic or facts into user content unless explicitly requested.
- Do not replace a supplied template with a generic card grid or default theme.
- Preserve unrelated slides and formatting when editing an existing version.
- Keep required tables, charts, diagrams and source images editable or intact.

## Source figures

- Reference `source-pdf-N` aliases from `sources.json` directly in `plan.json`.
- Use the original page image files. Do not redraw a chart, screenshot or diagram with CSS, SVG or shapes.
- Do not create ad-hoc `crops/` scripts. Use the host crop tool for selected pictures.
- A whole PDF page is not itself a requested figure. If the user asks for only a chart,
  crop the selected picture to that chart region instead of embedding the full page.
- For a page crop, use
  `"image":{"alias":"source-pdf-N","crop":{"x":0.1,"y":0.1,"width":0.8,"height":0.4}}`
  with normalized coordinates for the actual figure, excluding surrounding paper text.
- Put source attribution and necessary caveats in speaker notes or visible captions.

## Visual quality

- Keep a clear hierarchy: one slide title, limited body text, readable margins and deliberate whitespace.
- Prefer direct titles that name the subject. Use a factual takeaway title only when the evidence supports it.
- Avoid dense placeholder text, tiny type and shapes outside the slide canvas.
- When a template provides sizing, follow it. Otherwise use approximately 30–42pt titles and at least 15–18pt body text.
- Cut or split content before shrinking text into an unreadable block.
- Do not use empty decorative panels, badges, fake buttons, arbitrary arrows or dashboard-style card collections.
- Keep the cover minimal. Do not add commentary about creating or validating the deck to visible slides.

## Writing quality

- Use direct, concrete, professional language based only on supplied facts.
- Preserve numbers, units, dates, qualifications and source meaning.
- Do not invent results, causes, trends, citations or recommendations.
- Avoid slogan-like filler, vague abstractions, formulaic three-part lists and repetitive phrasing.
- Avoid em dashes, semicolons, vertical bars and arrow chains in slide copy.
- Do not use passive voice when the actor matters.

## Editing and comments

- A comment targets an exact slide and field. Change that field, preserve every other field, and do not merely reformat unrelated content.
- Picture comments are picture-scope operations. Crop, replace, move, resize or delete only that picture.
  Never change slide count or unrelated text to satisfy a picture comment.
- The user resolves comments manually.
- Keep slide IDs stable.

## Final gate

Before submission, confirm:

- `final.pptx` exists and has 1–30 slides;
- the custom `validate` command reports no errors;
- all user-required source images are embedded;
- no shape extends outside the slide;
- no body text is visibly crowded or unreadable;
- the deck retains the requested template and slide count.
