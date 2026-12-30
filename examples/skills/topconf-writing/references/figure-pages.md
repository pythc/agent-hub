# Figures in a compiled manuscript

Use the project's build when a typeset deliverable is requested. Use an existing compiled PDF for review if it corresponds to the current sources. Preserve the original. For a prose-only edit, stay within the requested text.

Match the figure ID, file version, column width, units and data revision to the author's handoff. If a design file is available, compare the meaning of colors and symbols across the main text and appendix. A message naming a file does not transfer it to a separate workspace. Request the actual artifact through the project's existing handoff if needed.

For a compiled PDF, W denotes this skill directory. Use an available interpreter with pdfplumber, Pillow and either pdftoppm or pypdfium2. Otherwise open the PDF directly. This is a local check.

~~~bash
python3 "$W/scripts/page_proof.py" manuscript.pdf --page 2 --page 4 \
  --expect "Figure 1" --expect "Figure 2" --out proof-v2
~~~

Page numbers are physical, starting at one. Omit --page to inspect all pages. The output directory must be new. Open the full color and gray page previews. Match the PDF hash in pages.json to the final build. Search strings apply to the combined selection, can match prose, and may miss split or outlined text. Font counts cover the whole page. A prefix is only a caption candidate. No text match can establish a correct graphic or prove it has a caption.

- Read the comparison without the caption first. Then look for the exception. Does it qualify the abstract or conclusion? Verify both against the source data.
- Inspect the real placement next to the surrounding prose. Check duplicate titles, unexpected font substitutions, unreadable ticks, clipped marks, overly faint guides, orphaned captions, missing references and awkward page breaks. Distinguish a large on-screen view from the intended print width.
- Keep units, scales and identities visible at the point of use. Let the caption define intervals, samples, grouping, direction and conditions. Give the interpretation and its limits in the text. Follow the venue or author's required style.
- For a revision, return the page and figure number, visible issue, impact, and what should be kept. After a change, rebuild and revisit affected and displaced pages. If only the standalone figure was seen, say so outside the paper. Do not claim venue compliance from a preview.

Inspired by [SNL-UCSB's compiled-page checks](https://github.com/SNL-UCSB/data-visualization-skill/blob/a867e9582ef3b735b47fd66f0697cef141373907/reference/figure_presentation_gate.md#L285-L346). The script is independently implemented.
