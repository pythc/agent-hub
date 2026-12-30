# Measured two-pass writing on local Muse

Use only from outside Roppo with explicit user selection of Muse on 4393. This mode suits new Markdown conference papers in English or Chinese. It creates a single new chat per input. The local service sends its prompts to its configured model provider. Never invoke it from a Roppo chat or for work restricted to another host. For a user-supplied manuscript, critique, single edit, custom format, local-only confidentiality constraint or absent authorization, use the in-session procedure. Never claim the 4393 route ran if it did not.

1. Assemble the authorized brief, evidence, allowed citation keys and formatting constraints in a UTF-8 input file in the working area. Include the actual records. The model cannot inspect paths from this file. Keep secrets and unrelated data out. Specify a Markdown title, abstract, introduction, substantive body and a clearly marked conclusion in the user's language.
2. Use the installed [runner](../scripts/muse_paper.py) by absolute path, a new output directory, an authorized Roppo token-file path, and the requested bounds. Use Python 3.10 or later. Prefer the existing ROPPO_TOKEN_FILE environment variable or a known authorized local installation's state/access-token path. Never paste the token value into a prompt, argument or artifact. If command use is restricted, respect that restriction.
3. Set the same counting convention in the brief and the options. Omit missing bounds. Use `words` for whitespace-separated words or `han` for U+4E00 through U+9FFF. The counter includes raw Markdown headings. Do not use these units as a proxy for venue page limits. The script targets a full Markdown paper with an explicit conclusion. It does not render TeX or verify references.

Example for a user-selected 4393 run, with the local token path provided through the environment:

```sh
python3 -B "<skill-root>/scripts/muse_paper.py" brief.txt new-paper --unit words --min 1000 --max 1350 --repairs 3
```

4. Run once and wait for completion. The script captures the draft, measures sections, sends the measured brief for a dedicated revision in the same chat, and checks the result again. It accepts the **first** post-review text meeting the numeric criterion. A maximum of three additional edits is allowed. It never crops the manuscript. Each candidate has its own Markdown file and JSON report. Existing directories are refused. A local chat link is recorded in session.txt. If stopped, do not restart without the user's direction. For a timeout or failed request, check that conversation before taking any further action. A stalled request may still finish at the service.
5. Exit 0 means a post-review candidate met the configured count or no bounds were supplied. Exit 1 leaves only candidates because the range was missed. Exit 2 indicates a failed request, input or format check. Inspect the actual manuscript for omissions, bad attribution, broken section dependencies and unwanted commentary. A machine count is not a quality grade. Verify any subsequent edits on the final text. Return the requested manuscript, keeping working copies and logs separate.

The service may remember the model and effort used by a new direct conversation. Use the current supported effort unless one was requested. The script never changes global permissions, approves operations or deletes conversations. This mode requires the Roppo direct chat interface, local topconf-writing and muse-ember-1.1.
